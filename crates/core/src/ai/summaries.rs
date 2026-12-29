//! Cached summaries, per conversation (and so per account: thread IDs are
//! surrogate IDs, and rows carry the thread's account).

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::AiProvider;
use crate::db::now_millis;
use crate::error::Result;
use crate::model::{MessageId, ThreadId};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SummaryKind {
    /// One line, in the conversation list.
    Line,
    /// A few points, above the opened conversation.
    Full,
}

impl SummaryKind {
    fn as_str(self) -> &'static str {
        match self {
            SummaryKind::Line => "line",
            SummaryKind::Full => "full",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub thread_id: ThreadId,
    pub text: String,
    pub provider: AiProvider,
    pub created_at: i64,
}

/// The conversation's newest message that isn't a draft or an emoji reaction:
/// a summary made before it arrived is out of date. A reaction says nothing
/// to summarize, and must not have the conversation sent to a model again.
pub fn newest_message(conn: &Connection, thread: ThreadId) -> Result<Option<MessageId>> {
    Ok(conn
        .query_row(
            "SELECT m.id FROM messages m WHERE m.thread_id = ?1 AND m.reaction IS NULL
               AND NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                               WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT')
             ORDER BY m.internal_date DESC, m.id DESC LIMIT 1",
            [thread],
            |r| r.get(0),
        )
        .optional()?)
}

/// Whether `message` is one of the conversation's emails (not a draft).
fn is_email_of(conn: &Connection, thread: ThreadId, message: MessageId) -> Result<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM messages m WHERE m.id = ?2 AND m.thread_id = ?1
               AND NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                               WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT')",
            params![thread, message],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// The line shown for a conversation that is a sign-in code (`tasks::summarize`).
pub const SIGN_IN_LINE: &str = "Sign-in code";

/// The cached summary, if it still covers the newest message. A fixed
/// sign-in line is not kept for a conversation that has since moved to Spam
/// or Trash, where a code is bait.
pub fn current(conn: &Connection, thread: ThreadId, kind: SummaryKind) -> Result<Option<Summary>> {
    let Some(newest) = newest_message(conn, thread)? else {
        return Ok(None);
    };
    let cached = conn
        .query_row(
            "SELECT text, provider, created_at FROM ai_summaries
             WHERE thread_id = ?1 AND kind = ?2 AND newest_message_id = ?3",
            params![thread, kind.as_str(), newest],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()?
        .and_then(|(text, provider, created_at)| {
            Some(Summary {
                thread_id: thread,
                text,
                provider: AiProvider::parse(&provider)?,
                created_at,
            })
        });
    match cached {
        Some(s) if kind == SummaryKind::Line && s.text == SIGN_IN_LINE => {
            Ok((!in_spam_or_trash(conn, thread)?).then_some(s))
        }
        other => Ok(other),
    }
}

/// Current one-line summaries for these conversations (those without one
/// are left out).
pub fn current_lines(conn: &Connection, threads: &[ThreadId]) -> Result<Vec<Summary>> {
    let mut out = Vec::new();
    for &t in threads {
        if let Some(s) = current(conn, t, SummaryKind::Line)? {
            out.push(s);
        }
    }
    Ok(out)
}

pub fn store(
    conn: &Connection,
    thread: ThreadId,
    kind: SummaryKind,
    provider: AiProvider,
    newest: MessageId,
    text: &str,
) -> Result<Summary> {
    let now = now_millis();
    conn.execute(
        "INSERT INTO ai_summaries (account_id, thread_id, kind, provider, newest_message_id, text, created_at)
         SELECT account_id, id, ?2, ?3, ?4, ?5, ?6 FROM threads WHERE id = ?1
         ON CONFLICT (account_id, thread_id, kind) DO UPDATE SET
           provider = excluded.provider, newest_message_id = excluded.newest_message_id,
           text = excluded.text, created_at = excluded.created_at",
        params![thread, kind.as_str(), provider.as_str(), newest, text, now],
    )?;
    Ok(Summary {
        thread_id: thread,
        text: text.to_string(),
        provider,
        created_at: now,
    })
}

/// Whether a conversation is in Spam or Trash: never summarized on its
/// own (spam is where emails written to steer a model live).
pub fn in_spam_or_trash(conn: &Connection, thread: ThreadId) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
                        WHERE tl.thread_id = ?1 AND l.gmail_label_id IN ('SPAM', 'TRASH'))",
        [thread],
        |r| r.get(0),
    )?)
}

/// Forgets every summary, suggestion and translation when the person chose not to keep them
/// (Settings → AI → Saved summaries). Called at launch, for what an exit that
/// never ran left, and at quit. Returns whether it cleared.
pub fn forget_unless_kept(conn: &Connection) -> Result<bool> {
    if crate::settings::load(conn)?.ai.keep_summaries {
        return Ok(false);
    }
    clear(conn)?;
    Ok(true)
}

/// Removes every cached summary and suggestion, and the saved translations
/// (Settings → AI → Clear).
pub fn clear(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM ai_summaries", [])?;
    conn.execute("DELETE FROM ai_reply_ideas", [])?;
    super::translations::clear(conn)?;
    Ok(())
}

/// The writing assistant's saved chips for a conversation, if they were
/// written from it up to `answered` (the email replied to; `None`: its
/// newest message). One set is kept per conversation, so chips for an email
/// in the middle replace those for the newest, and the other way round.
pub fn current_ideas(
    conn: &Connection,
    thread: ThreadId,
    forward: bool,
    answered: Option<MessageId>,
) -> Result<Option<Vec<String>>> {
    // An email no longer in the conversation (deleted while chips for it
    // were written) is read as none, as `ThreadText::up_to` reads it, so
    // chips saved for it aren't offered.
    let answered = match answered {
        Some(m) if is_email_of(conn, thread, m)? => Some(m),
        _ => None,
    };
    let newest = match answered {
        Some(m) => m,
        None => match newest_message(conn, thread)? {
            Some(m) => m,
            None => return Ok(None),
        },
    };
    let json: Option<String> = conn
        .query_row(
            "SELECT ideas FROM ai_reply_ideas
             WHERE thread_id = ?1 AND forward = ?2 AND newest_message_id = ?3",
            params![thread, forward, newest],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json.and_then(|j| serde_json::from_str(&j).ok()))
}

/// Saves chips written from the conversation up to `covers` (the last
/// email they read).
pub fn store_ideas(
    conn: &Connection,
    thread: ThreadId,
    forward: bool,
    covers: MessageId,
    ideas: &[String],
) -> Result<()> {
    let newest = covers;
    conn.execute(
        "INSERT INTO ai_reply_ideas (account_id, thread_id, forward, newest_message_id, ideas, created_at)
         SELECT account_id, id, ?2, ?3, ?4, ?5 FROM threads WHERE id = ?1
         ON CONFLICT (account_id, thread_id, forward) DO UPDATE SET
           newest_message_id = excluded.newest_message_id, ideas = excluded.ideas,
           created_at = excluded.created_at",
        params![thread, forward, newest, serde_json::to_string(ideas)?, now_millis()],
    )?;
    Ok(())
}
