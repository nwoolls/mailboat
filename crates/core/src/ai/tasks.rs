//! The AI features end to end: read the conversation (fetching bodies
//! that aren't cached, with the owning account's Gmail client), ask the
//! provider, cache the summary, record usage.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::context::{self, thread_text, ThreadText};
use super::prompts::{self, ChatTurn, EventFields, RewriteStyle, TaskFields, WritingContext};
use super::summaries::{self, Summary, SummaryKind};
use super::usage::{self, Purpose};
use super::{ask, AiProvider, Answer, Programs, Prompt, Quality};
use crate::db::{accounts, Db};
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;
use crate::model::{AccountId, MessageId, ThreadId};
use crate::sync::fetch_body;

/// Below this many characters of email, a conversation is short enough to
/// read at a glance, so the reader doesn't summarize it by itself.
pub const AUTO_SUMMARY_MIN_CHARS: usize = 700;

/// The conversation's text, with missing bodies fetched first. A body
/// that can't be fetched leaves its snippet standing in.
pub async fn read_thread(
    db: &Db,
    gmail: Option<&GmailClient>,
    thread: ThreadId,
) -> Result<ThreadText> {
    read_thread_to(db, gmail, thread, None).await
}

/// The same, ending at `answered` (an email replied to or forwarded from
/// the middle of the conversation): later emails are left out, so the
/// model answers that one and not the newest.
pub async fn read_thread_to(
    db: &Db,
    gmail: Option<&GmailClient>,
    thread: ThreadId,
    answered: Option<MessageId>,
) -> Result<ThreadText> {
    let read = || -> Result<ThreadText> {
        let text = thread_text(&db.conn(), thread)?;
        Ok(match answered {
            Some(m) => text.up_to(m),
            None => text,
        })
    };
    let text = read()?;
    let Some(gmail) = gmail else {
        return Ok(text);
    };
    if text.missing_bodies.is_empty() {
        return Ok(text);
    }
    for &m in &text.missing_bodies {
        let _ = fetch_body(db, gmail, m).await;
    }
    read()
}

/// Asks and records the request's usage (and failure) either way.
async fn ask_recorded(
    db: &Db,
    programs: &Programs,
    provider: AiProvider,
    purpose: Purpose,
    prompt: &Prompt,
    on_text: &(dyn Fn(&str) + Send + Sync),
) -> Result<Answer> {
    let result = ask(programs, provider, prompt, on_text).await;
    let (ok, used) = match &result {
        Ok(a) => (true, a.usage.clone()),
        Err(_) => (false, Default::default()),
    };
    usage::record(&db.conn(), provider, purpose, ok, &used)?;
    result
}

pub use super::summaries::SIGN_IN_LINE;

/// Whether the newest email of the conversation holds a sign-in code: one
/// the owner didn't write, read under its own subject (the conversation's is
/// the first message's, which a later reply doesn't repeat), outside Spam and
/// Trash.
fn has_sign_in_code(db: &Db, thread: ThreadId, text: &ThreadText) -> Result<bool> {
    let Some(last) = text.messages.last() else {
        return Ok(false);
    };
    if last.mine || summaries::in_spam_or_trash(&db.conn(), thread)? {
        return Ok(false);
    }
    let subject: String = db.conn().query_row(
        "SELECT subject FROM messages WHERE id = ?1",
        [last.id],
        |r| r.get(0),
    )?;
    Ok(crate::mail::codes::find(&subject, &last.text).is_some())
}

/// What a summary request came back with.
pub enum Summarized {
    Done(Summary, Answer),
    /// Automatic, and the conversation is short (or in Spam or Trash).
    NotNeeded,
}

#[derive(Debug, Clone, Copy)]
pub struct SummaryRequest {
    pub thread: ThreadId,
    pub kind: SummaryKind,
    /// Not asked for by the owner: skips short conversations, Spam and Trash.
    pub automatic: bool,
    /// Ask again even if the cached summary is current ("Summarize again").
    pub fresh: bool,
}

/// Summarizes a conversation, or returns the cached summary if it still
/// covers the newest message.
pub async fn summarize(
    db: &Db,
    gmail: Option<&GmailClient>,
    programs: &Programs,
    provider: AiProvider,
    request: SummaryRequest,
    on_text: &(dyn Fn(&str) + Send + Sync),
) -> Result<Summarized> {
    let SummaryRequest {
        thread,
        kind,
        automatic,
        fresh,
    } = request;
    if !fresh {
        let cached = summaries::current(&db.conn(), thread, kind)?;
        if let Some(s) = cached {
            return Ok(Summarized::Done(s, Answer::default()));
        }
    }
    if automatic && summaries::in_spam_or_trash(&db.conn(), thread)? {
        return Ok(Summarized::NotNeeded);
    }
    let text = read_thread(db, gmail, thread).await?;
    // Reading can show that the newest email was only an emoji reaction: the
    // cached summary still stands.
    if !fresh {
        let cached = summaries::current(&db.conn(), thread, kind)?;
        if let Some(s) = cached {
            return Ok(Summarized::Done(s, Answer::default()));
        }
    }
    // Reading can wait on downloading bodies, and the conversation may have
    // moved to Spam or Trash meanwhile: nothing from there is sent on its own.
    if automatic && summaries::in_spam_or_trash(&db.conn(), thread)? {
        return Ok(Summarized::NotNeeded);
    }
    let Some(newest) = text.newest() else {
        return Ok(Summarized::NotNeeded);
    };
    if automatic && kind == SummaryKind::Full && text.length() < AUTO_SUMMARY_MIN_CHARS {
        return Ok(Summarized::NotNeeded);
    }
    // A conversation whose newest email hands over a sign-in code gets a fixed
    // line, not a model-written one: models read such an email as something
    // already done, and the row shows the code itself. Never in Spam or Trash,
    // where a code is bait.
    if kind == SummaryKind::Line && has_sign_in_code(db, thread, &text)? {
        let summary = summaries::store(&db.conn(), thread, kind, provider, newest, SIGN_IN_LINE)?;
        return Ok(Summarized::Done(summary, Answer::default()));
    }
    let (prompt, purpose) = match kind {
        SummaryKind::Line => (prompts::list_line(&text, provider), Purpose::ListSummary),
        SummaryKind::Full => (prompts::thread_summary(&text, provider), Purpose::Summary),
    };
    let answer = ask_recorded(db, programs, provider, purpose, &prompt, on_text).await?;
    let clean = match kind {
        SummaryKind::Line => prompts::clean_line(&answer.text, &context::source_text(&text)),
        SummaryKind::Full => answer.text.trim().to_string(),
    };
    let summary = summaries::store(&db.conn(), thread, kind, provider, newest, &clean)?;
    Ok(Summarized::Done(summary, answer))
}

/// What the writing assistant is asked, from the composer.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    /// The conversation being answered; none for a new message.
    pub thread_id: Option<ThreadId>,
    /// The email replied to or forwarded: the conversation is read up to
    /// it, so a reply from the middle answers that email, not a later one.
    pub replying_to: Option<MessageId>,
    /// "reply", "reply all", "forward" or "new message".
    pub kind: String,
    pub writer: String,
    pub to: String,
    pub subject: String,
    /// The editor's text now.
    pub draft: String,
    /// The chat so far, ending with the newest request.
    pub chat: Vec<ChatTurn>,
    /// A signature follows the text (so no name in the sign-off).
    pub has_signature: bool,
    /// The account it's written from, whose writing style the draft follows.
    pub account: AccountId,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WriteAnswer {
    /// The email as the model wrote it (Markdown), for the chat and for
    /// asking again.
    pub text: String,
    /// The same as the composer's HTML (`format::markdown_to_html`).
    pub html: String,
    /// For new mail without a subject: the one the model suggested.
    pub subject: Option<String>,
}

pub async fn write(
    db: &Db,
    gmail: Option<&GmailClient>,
    programs: &Programs,
    provider: AiProvider,
    quality: Quality,
    request: &WriteRequest,
    on_text: &(dyn Fn(&str) + Send + Sync),
) -> Result<(WriteAnswer, Answer)> {
    let style = accounts::get(&db.conn(), request.account)?.writing_style;
    let thread = match request.thread_id {
        Some(t) => Some(read_thread_to(db, gmail, t, request.replying_to).await?),
        None => None,
    };
    let new_message = thread.is_none();
    let ctx = WritingContext {
        thread,
        writer: request.writer.clone(),
        kind: request.kind.clone(),
        to: request.to.clone(),
        subject: request.subject.clone(),
        draft: request.draft.clone(),
        has_signature: request.has_signature,
        style,
    };
    let prompt = Prompt {
        quality,
        ..prompts::write(&ctx, &request.chat, provider)
    };
    // New mail may lead with "Subject:"; the chat shouldn't show it as text.
    let shown = |t: &str| {
        let body = if new_message {
            prompts::split_subject(t).1
        } else {
            t.trim().to_string()
        };
        on_text(&body)
    };
    let answer = ask_recorded(db, programs, provider, Purpose::Writing, &prompt, &shown).await?;
    let (subject, text) = if new_message && request.subject.trim().is_empty() {
        prompts::split_subject(&answer.text)
    } else {
        (None, prompts::split_subject(&answer.text).1)
    };
    let text = if request.has_signature {
        prompts::drop_name_after_closing(&text, &request.writer)
    } else {
        text
    };
    if text.is_empty() {
        return Err(CoreError::Ai(
            "The AI didn't write anything; try asking differently.".into(),
        ));
    }
    let html = super::format::markdown_to_html(&text);
    Ok((
        WriteAnswer {
            text,
            html,
            subject,
        },
        answer,
    ))
}

/// Selected text, rewritten, as plain text and as the composer's HTML.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RewriteAnswer {
    pub text: String,
    pub html: String,
}

/// Rewrites text selected in the composer (shorter, friendlier…). Only
/// the selection is sent, not the rest of the email or the conversation.
pub async fn rewrite(
    db: &Db,
    programs: &Programs,
    provider: AiProvider,
    text: &str,
    style: RewriteStyle,
    on_text: &(dyn Fn(&str) + Send + Sync),
) -> Result<(RewriteAnswer, Answer)> {
    if text.trim().is_empty() {
        return Err(CoreError::Ai("Select some text to rewrite.".into()));
    }
    if text.chars().count() > prompts::rewrite_limit(provider) {
        return Err(CoreError::Ai(format!(
            "That's too much text to rewrite at once with {}; select a paragraph or two.",
            super::display_name(provider)
        )));
    }
    let prompt = prompts::rewrite(text, style);
    let shown = |t: &str| on_text(&prompts::clean_rewrite(t));
    let answer = ask_recorded(db, programs, provider, Purpose::Rewrite, &prompt, &shown).await?;
    let text = prompts::clean_rewrite(&answer.text);
    if text.is_empty() {
        return Err(CoreError::Ai(
            "The AI didn't write anything; try again.".into(),
        ));
    }
    let html = super::format::markdown_to_html(&text);
    Ok((RewriteAnswer { text, html }, answer))
}

/// A translation, and who made it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TranslateAnswer {
    pub text: String,
    /// The same as the composer's HTML.
    pub html: String,
    /// The language it was in ("fr"), when known.
    pub source: Option<String>,
    /// Who translated it: "Apple Translation", or the writing provider's name.
    pub by: String,
}

/// The most text translated at once.
pub const TRANSLATE_LIMIT: usize = 20_000;

/// Translates text into `target` (a code such as "en-US"; `language` is
/// its name, "English (en-US)", for a model). Apple's on-device
/// translation first; when it can't (the language isn't downloaded or
/// offered), the writing provider, as the owner chose (`None`: it isn't
/// set up, so there's no one to ask). Only the text is sent.
pub async fn translate(
    db: &Db,
    programs: &Programs,
    provider: Option<AiProvider>,
    text: &str,
    target: &str,
    language: &str,
) -> Result<TranslateAnswer> {
    if text.trim().is_empty() {
        return Err(CoreError::Invalid("Select some text to translate.".into()));
    }
    if text.chars().count() > TRANSLATE_LIMIT {
        return Err(CoreError::Invalid(
            "That's too much text to translate at once; select part of it.".into(),
        ));
    }
    let answer = |text: String, source: Option<String>, by: &str| TranslateAnswer {
        html: super::format::markdown_to_html(&text),
        text,
        source,
        by: by.into(),
    };
    if let Some(helper) = &programs.apple {
        if let Some(t) = super::apple::translate(helper, text, target).await? {
            return Ok(answer(t.text, Some(t.source), "Apple Translation"));
        }
    }
    let Some(provider) = provider else {
        // Apple's translation is the Mac's own; elsewhere only a cloud
        // provider chosen for writing can translate.
        return Err(CoreError::Ai(if cfg!(target_os = "macos") {
            "Apple's translation can't do that language on this Mac. Download it in System \
Settings → General → Language & Region → Translation Languages."
                .into()
        } else {
            "To translate, choose ChatGPT or Claude under Help writing with in Settings → AI."
                .into()
        }));
    };
    if text.chars().count() > prompts::rewrite_limit(provider) {
        return Err(CoreError::Ai(format!(
            "That's too much text for {} to translate at once; select a paragraph or two.",
            super::display_name(provider)
        )));
    }
    let source = match &programs.apple {
        Some(helper) => super::apple::detect(helper, text).await,
        None => None,
    };
    let prompt = prompts::translate(text, language);
    let asked = ask_recorded(db, programs, provider, Purpose::Translate, &prompt, &|_| {}).await?;
    let translated = prompts::clean_rewrite(&asked.text);
    if translated.is_empty() {
        return Err(CoreError::Ai(
            "The AI didn't translate anything; try again.".into(),
        ));
    }
    Ok(answer(translated, source, super::display_name(provider)))
}

/// The language a conversation is written in ("fr"): its newest email
/// from someone else, read on the Mac (nothing is sent). `None` without
/// Apple's helper, or when it can't tell.
pub async fn conversation_language(
    db: &Db,
    programs: &Programs,
    thread: ThreadId,
) -> Result<Option<String>> {
    let Some(helper) = &programs.apple else {
        return Ok(None);
    };
    let text = thread_text(&db.conn(), thread)?;
    let newest = text
        .messages
        .iter()
        .rev()
        .find(|m| !m.mine && !m.text.trim().is_empty())
        .or_else(|| text.messages.last());
    Ok(match newest {
        Some(m) => super::apple::detect(helper, &super::context::shorten(&m.text, 2_000)).await,
        None => None,
    })
}

/// Suggestions for the writing assistant's chips, from the conversation
/// being answered (or forwarded), read up to the email answered (`None`:
/// the newest).
pub async fn reply_ideas(
    db: &Db,
    gmail: Option<&GmailClient>,
    programs: &Programs,
    provider: AiProvider,
    thread: ThreadId,
    answered: Option<MessageId>,
    forward: bool,
) -> Result<(Vec<String>, Answer)> {
    // Saved ones while the conversation hasn't changed: instant.
    let saved = summaries::current_ideas(&db.conn(), thread, forward, answered)?;
    if let Some(ideas) = saved {
        return Ok((ideas, Answer::default()));
    }
    let text = read_thread_to(db, gmail, thread, answered).await?;
    let prompt = prompts::reply_ideas(&text, forward, provider);
    let answer = ask_recorded(
        db,
        programs,
        provider,
        Purpose::ReplyIdeas,
        &prompt,
        &|_| {},
    )
    .await?;
    let ideas = prompts::parse_ideas(&answer.text);
    if let (false, Some(covers)) = (ideas.is_empty(), text.newest()) {
        summaries::store_ideas(&db.conn(), thread, forward, covers, &ideas)?;
    }
    Ok((ideas, answer))
}

/// The conversation up to an email that a form is being filled in from.
struct FormEmail {
    text: ThreadText,
    today: jiff::civil::Date,
    /// The day it was written.
    written: jiff::civil::Date,
}

async fn form_email(db: &Db, gmail: Option<&GmailClient>, message: MessageId) -> Result<FormEmail> {
    let today = jiff::ZonedDateTime::now().date();
    let thread: ThreadId = db.conn().query_row(
        "SELECT thread_id FROM messages WHERE id = ?1",
        [message],
        |r| r.get(0),
    )?;
    let text = read_thread_to(db, gmail, thread, Some(message)).await?;
    let written = text
        .messages
        .last()
        .and_then(|m| jiff::Timestamp::from_millisecond(m.date).ok())
        .map_or(today, |t| {
            t.to_zoned_datetime(jiff::tz::TimeZone::system()).date()
        });
    Ok(FormEmail {
        text,
        today,
        written,
    })
}

/// What the email suggests for a task made from it (Settings → AI → Tasks
/// and events).
pub async fn task_fields(
    db: &Db,
    gmail: Option<&GmailClient>,
    programs: &Programs,
    provider: AiProvider,
    message: MessageId,
) -> Result<(TaskFields, Answer)> {
    let email = form_email(db, gmail, message).await?;
    let prompt = prompts::task_fields(&email.text, email.written, provider);
    let answer = ask_recorded(db, programs, provider, Purpose::Task, &prompt, &|_| {}).await?;
    let fields = prompts::parse_task_fields(&answer.text, &email.text, email.today, email.written);
    Ok((fields, answer))
}

/// The same for an event.
pub async fn event_fields(
    db: &Db,
    gmail: Option<&GmailClient>,
    programs: &Programs,
    provider: AiProvider,
    message: MessageId,
) -> Result<(EventFields, Answer)> {
    let email = form_email(db, gmail, message).await?;
    let prompt = prompts::event_fields(&email.text, email.written, provider);
    let answer = ask_recorded(db, programs, provider, Purpose::Event, &prompt, &|_| {}).await?;
    let fields = prompts::parse_event_fields(&answer.text, &email.text, email.today, email.written);
    Ok((fields, answer))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With no one to ask (no Apple helper, no writing provider set up),
    /// the error points where this system can fix it: the Mac's own
    /// translation languages, or elsewhere Settings → AI.
    #[tokio::test]
    async fn translating_with_no_one_to_ask_says_where_to_fix_it() {
        let db = Db::open_in_memory().unwrap();
        let err = translate(
            &db,
            &Programs::default(),
            None,
            "Hola",
            "en-US",
            "English (en-US)",
        )
        .await
        .unwrap_err()
        .to_string();
        if cfg!(target_os = "macos") {
            assert!(err.contains("System Settings"), "{err}");
        } else {
            assert!(err.contains("Settings → AI"), "{err}");
            assert!(!err.contains("Mac"), "{err}");
        }
    }
}
