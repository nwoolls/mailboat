//! A conversation as plain text for a model: who wrote what, newest
//! messages kept whole, quoted history cut (every reply repeats the ones
//! before it), all within a size the provider can read.
//!
//! Read from the cache only; `missing_bodies` says which messages need
//! their body fetched first (the caller does that with the owning
//! account's Gmail client, then reads again).

use rusqlite::{params, Connection};

use crate::db::store::PARTS_VERSION;
use crate::error::Result;
use crate::gmail::parse::html_to_text;
use crate::model::{Address, MessageId, ThreadId};

use super::AiProvider;

/// How many characters of email a provider gets. Apple's on-device model
/// reads about 4,000 tokens in all (instructions and answer included), so
/// it gets roughly 1,700 tokens' worth; the others read far more.
pub fn budget(provider: AiProvider) -> usize {
    match provider {
        AiProvider::Apple => 7_000,
        AiProvider::Claude | AiProvider::ChatGpt => 80_000,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ContextMessage {
    pub id: MessageId,
    pub from: Address,
    pub to: Vec<Address>,
    pub date: i64,
    /// Written by the account's owner (any of their addresses).
    pub mine: bool,
    /// The new part of the message: quoted history and signatures' "--"
    /// tails removed.
    pub text: String,
    /// The emoji reactions to it, oldest first.
    pub reactions: Vec<ContextReaction>,
}

/// Someone's emoji on an email. Gmail sends one as an email of its own.
#[derive(Debug, Clone, PartialEq)]
pub struct ContextReaction {
    /// The email that carried it.
    pub id: MessageId,
    pub from: Address,
    pub mine: bool,
    pub emoji: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ThreadText {
    pub subject: String,
    /// Oldest first; drafts left out. Emoji reactions are on the email they
    /// answer and never emails here, as for `summaries::newest_message`.
    pub messages: Vec<ContextMessage>,
    /// Messages whose body isn't cached (their snippet stands in).
    pub missing_bodies: Vec<MessageId>,
}

impl ThreadText {
    pub fn newest(&self) -> Option<MessageId> {
        self.messages.last().map(|m| m.id)
    }

    /// The conversation as it stood at `message`: it and the emails before
    /// it. Unchanged when `message` isn't one of its emails (a draft, or one
    /// deleted since).
    pub fn up_to(mut self, message: MessageId) -> ThreadText {
        let Some(i) = self.messages.iter().position(|m| m.id == message) else {
            return self;
        };
        let later: Vec<MessageId> = self.messages.drain(i + 1..).map(|m| m.id).collect();
        self.missing_bodies.retain(|m| !later.contains(m));
        self
    }

    /// Characters of email text in the conversation (to decide whether
    /// it's long enough to be worth summarizing).
    pub fn length(&self) -> usize {
        self.messages.iter().map(|m| m.text.len()).sum()
    }
}

/// The conversation's messages from the cache.
/// Refused for an account that's off: none of its mail goes to a model.
pub fn thread_text(conn: &Connection, thread: ThreadId) -> Result<ThreadText> {
    let (account, subject): (i64, String) = conn.query_row(
        "SELECT account_id, subject FROM threads WHERE id = ?1",
        [thread],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    crate::db::accounts::check_active(conn, crate::model::AccountId(account))?;
    let mut mine: Vec<String> = conn
        .prepare("SELECT lower(email) FROM send_as WHERE account_id = ?1")?
        .query_map([account], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    mine.push(conn.query_row(
        "SELECT lower(email) FROM accounts WHERE id = ?1",
        [account],
        |r| r.get(0),
    )?);
    let mut stmt = conn.prepare(
        "SELECT m.id, m.from_name, m.from_email, m.to_json, m.internal_date, m.snippet,
                b.text, b.html, b.message_id IS NOT NULL AND b.parts_version >= ?2,
                m.reaction, m.rfc822_message_id, m.in_reply_to
         FROM messages m
         LEFT JOIN message_bodies b ON b.message_id = m.id
         WHERE m.thread_id = ?1
           AND NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                           WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT')
         ORDER BY m.internal_date, m.id",
    )?;
    let rows = stmt.query_map(params![thread, PARTS_VERSION], |r| {
        Ok((
            r.get::<_, MessageId>(0)?,
            Address {
                name: r.get(1)?,
                email: r.get(2)?,
            },
            r.get::<_, String>(3)?,
            r.get::<_, i64>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, Option<String>>(7)?,
            r.get::<_, bool>(8)?,
            r.get::<_, Option<String>>(9)?,
            r.get::<_, Option<String>>(10)?,
            r.get::<_, Option<String>>(11)?,
        ))
    })?;
    let mut messages: Vec<ContextMessage> = Vec::new();
    let mut missing_bodies = Vec::new();
    // Each email's Message-ID, and each reaction with the one it answers.
    let mut named: Vec<Option<String>> = Vec::new();
    let mut reactions = Vec::new();
    for row in rows {
        let (id, from, to_json, date, snippet, text, html, has_body, emoji, name, answers) = row?;
        let is_mine = mine.contains(&from.email.to_lowercase());
        if let Some(emoji) = emoji {
            let reaction = ContextReaction {
                id,
                from,
                mine: is_mine,
                emoji,
            };
            reactions.push((answers, reaction));
            continue;
        }
        named.push(name);
        let body = match (has_body, text, html) {
            (true, Some(t), _) if !t.trim().is_empty() => t,
            (true, _, Some(h)) => html_to_text(&h),
            _ => {
                missing_bodies.push(id);
                snippet
            }
        };
        messages.push(ContextMessage {
            id,
            mine: is_mine,
            from,
            to: serde_json::from_str(&to_json).unwrap_or_default(),
            date,
            text: new_part(&body),
            reactions: vec![],
        });
    }
    for (answers, reaction) in reactions {
        let answered = |name: &Option<String>| match (&answers, name) {
            (Some(answers), Some(name)) => crate::mail::reaction::answers(answers, name),
            _ => false,
        };
        // One whose email isn't here says nothing on its own.
        if let Some(on) = named.iter().position(answered) {
            messages[on].reactions.push(reaction);
        }
    }
    Ok(ThreadText {
        subject,
        messages,
        missing_bodies,
    })
}

/// The part of a message its writer added: stops at the quoted history
/// ("On … wrote:", Outlook's "From: … Sent:" block, "-----Original
/// Message-----", "> " lines) and at a signature's "-- " line.
pub fn new_part(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut out: Vec<&str> = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let t = line.trim();
        let next = lines.get(i + 1).map(|l| l.trim()).unwrap_or_default();
        let quote_header = (t.starts_with("On ")
            && (t.ends_with("wrote:") || next.ends_with("wrote:")))
            || t.starts_with("-----Original Message-----")
            || t.starts_with("---------- Forwarded message")
            || (t.starts_with("From:")
                && lines
                    .iter()
                    .skip(i + 1)
                    .take(4)
                    .any(|l| l.trim().starts_with("Sent:")))
            || t == "--"
            || t == "-- ";
        if quote_header {
            break;
        }
        if t.starts_with('>') {
            continue;
        }
        out.push(line.trim_end());
    }
    collapse_blank_lines(&out.join("\n"))
}

fn collapse_blank_lines(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut blank = 0;
    for line in s.lines() {
        if line.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(line);
        out.push('\n');
    }
    out.trim().to_string()
}

fn person(a: &Address, mine: bool) -> String {
    let who = match &a.name {
        Some(n) if !n.trim().is_empty() => format!("{} <{}>", n.trim(), a.email),
        _ => a.email.clone(),
    };
    if mine {
        format!("{who} (me)")
    } else {
        who
    }
}

/// Formats a date as UTC "2026-10-20 14:05" (models don't need the zone).
fn when(millis: i64) -> String {
    jiff::Timestamp::from_millisecond(millis)
        .map(|d| d.strftime("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_default()
}

/// What marks the newest message of a conversation, after its date.
/// In the date line, not on a line of its own and not in words the
/// instructions quote: Apple's small on-device model copied a label that
/// stood alone into its answer as a bullet.
pub const LATEST_MARK: &str = " (latest message)";

/// The conversation's own words: its subject, the names of the people in
/// it, and each message's text, without the date lines, addresses and notes
/// `render` adds. A list line is checked against it (`prompts::clean_line`),
/// so a number the model took from a message's send time, rather than from
/// what the email says, doesn't count.
pub fn source_text(thread: &ThreadText) -> String {
    let mut out = thread.subject.clone();
    for m in &thread.messages {
        for name in std::iter::once(&m.from)
            .chain(&m.to)
            .chain(m.reactions.iter().map(|r| &r.from))
            .filter_map(|a| a.name.as_deref())
        {
            out.push('\n');
            out.push_str(name);
        }
        out.push('\n');
        out.push_str(&m.text);
    }
    out
}

/// "Reactions: 👍 from Maya Chen <…>", as a line of its own, or nothing.
fn reactions_line(m: &ContextMessage) -> String {
    if m.reactions.is_empty() {
        return String::new();
    }
    let each = m
        .reactions
        .iter()
        .map(|r| format!("{} from {}", r.emoji, person(&r.from, r.mine)))
        .collect::<Vec<_>>();
    format!("Reactions: {}\n", each.join(", "))
}

/// The conversation as text within `budget` characters. The newest
/// message gets the most room; older ones are shortened, then left out
/// (oldest first), with a note saying how many. In a conversation, the
/// newest is marked as such: Apple's small model summarized a one-line
/// acknowledgment as if the long email before it were still where things
/// stood.
pub fn render(thread: &ThreadText, budget: usize) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut left = budget.saturating_sub(thread.subject.len() + 20);
    let mut dropped = 0;
    for (n, m) in thread.messages.iter().rev().enumerate() {
        let newest = n == 0 && thread.messages.len() > 1;
        let header = format!(
            "From: {}\nTo: {}\nDate: {}{}\n{}\n",
            person(&m.from, m.mine),
            m.to.iter()
                .map(|a| person(a, false))
                .collect::<Vec<_>>()
                .join(", "),
            when(m.date),
            if newest { LATEST_MARK } else { "" },
            reactions_line(m)
        );
        // The newest may take most of the room; each older one a share.
        let cap = if n == 0 {
            left * 7 / 10
        } else {
            left.min(3_000)
        };
        if left < header.len() + 80 {
            dropped = thread.messages.len() - n;
            break;
        }
        let room = cap.saturating_sub(header.len()).max(80);
        let body = shorten(&without_long_links(&m.text), room);
        left = left.saturating_sub(header.len() + body.len() + 8);
        parts.push(format!("{header}{body}"));
    }
    parts.reverse();
    let mut out = format!("Subject: {}\n\n", thread.subject);
    if dropped > 0 {
        out.push_str(&format!("({dropped} earlier messages left out.)\n\n"));
    }
    out.push_str(&parts.join("\n\n---\n\n"));
    out
}

/// Links longer than this many characters are tracking or sign-in links: no
/// use to a model, and a lot of text for it to read.
const LONG_LINK: usize = 100;

/// Where the web link that starts at `start` ends: at white space or a
/// bracket or quote, less the punctuation that closes a sentence.
fn link_end(text: &str, start: usize) -> usize {
    let rest = &text[start..];
    let stop = rest
        .find(|c: char| c.is_whitespace() || "<>()[]\"'".contains(c))
        .unwrap_or(rest.len());
    let link = rest[..stop].trim_end_matches(['.', ',', ';', ':', '!', '?']);
    start + link.len()
}

/// The text with each long web link replaced by "[link]". A short link, which
/// says something about where it goes, stays, and so do the words, brackets
/// and punctuation beside any link.
pub fn without_long_links(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(found) = ["http://", "https://"]
        .iter()
        .filter_map(|scheme| lower[at..].find(scheme).map(|i| at + i))
        .min()
    {
        let end = link_end(text, found);
        out.push_str(&text[at..found]);
        if text[found..end].chars().count() > LONG_LINK {
            out.push_str("[link]");
        } else {
            out.push_str(&text[found..end]);
        }
        // A scheme with nothing after it must still move the scan on.
        at = end.max(found + 1);
        if at > text.len() {
            break;
        }
    }
    out.push_str(&text[at.min(text.len())..]);
    out
}

/// At most `max` characters, cut at a word, with "…" when cut.
pub fn shorten(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let keep = max.saturating_sub(1);
    let cut: String = text.chars().take(keep).collect();
    // Ends on a whole word already when the next character is a space.
    let whole = text.chars().nth(keep).is_some_and(char::is_whitespace);
    let at = if whole {
        cut.len()
    } else {
        cut.rfind(char::is_whitespace).unwrap_or(cut.len())
    };
    format!("{}…", cut[..at].trim_end())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_long_link_becomes_a_marker_and_a_short_one_stays() {
        let long = format!("https://track.x.example/c/{}", "a1b2".repeat(40));
        let text =
            format!("Verify here ({long}) or see https://x.example/help\nthen <{long}> done");
        assert_eq!(
            without_long_links(&text),
            "Verify here ([link]) or see https://x.example/help\nthen <[link]> done"
        );
        assert_eq!(
            without_long_links("No links, just words.\n"),
            "No links, just words.\n"
        );
    }

    use super::*;

    #[test]
    fn quoted_history_and_signatures_are_cut() {
        let text = "Sounds good, see you then.\n\nSam\n\nOn Mon, Oct 19, 2026 at 9:00 AM Jordan <n@x.example> wrote:\n> Thursday?\n> Jordan";
        assert_eq!(new_part(text), "Sounds good, see you then.\n\nSam");
        let wrapped =
            "Yes.\n\nOn Mon, Oct 19, 2026 at 9:00 AM Jordan Lee\n<n@x.example> wrote:\n> old";
        assert_eq!(new_part(wrapped), "Yes.");
        let outlook =
            "Fine by me.\n\nFrom: Pat <p@x.example>\nSent: Monday\nTo: Sam\nSubject: Re: x\n\nold";
        assert_eq!(new_part(outlook), "Fine by me.");
        let sig = "Thanks!\n-- \nSam Smith\nAcme";
        assert_eq!(new_part(sig), "Thanks!");
        assert_eq!(new_part("a\n> b\nc"), "a\nc");
    }

    fn msg(id: i64, text: &str) -> ContextMessage {
        ContextMessage {
            id: MessageId(id),
            from: Address {
                name: Some("Sam".into()),
                email: "sam@x.example".into(),
            },
            to: vec![Address {
                name: None,
                email: "n@x.example".into(),
            }],
            date: 1_792_000_000_000,
            mine: id % 2 == 0,
            text: text.into(),
            reactions: vec![],
        }
    }

    #[test]
    fn renders_oldest_first_with_people_and_marks_me() {
        let t = ThreadText {
            subject: "Lunch".into(),
            messages: vec![msg(1, "Lunch Thursday?"), msg(2, "Yes, noon.")],
            missing_bodies: vec![],
        };
        let out = render(&t, 10_000);
        assert!(out.starts_with("Subject: Lunch"));
        let first = out.find("Lunch Thursday?").unwrap();
        let second = out.find("Yes, noon.").unwrap();
        assert!(first < second);
        assert!(out.contains("Sam <sam@x.example> (me)"), "{out}");
        assert!(out.contains("Date: 2026-"));
        // The newest is marked, and only it, in its date line.
        assert_eq!(out.matches(LATEST_MARK).count(), 1);
        assert!(out.find(LATEST_MARK).unwrap() > first);
        assert!(out.find(LATEST_MARK).unwrap() < second);
        assert!(
            out.lines()
                .any(|l| l.starts_with("Date: ") && l.ends_with(LATEST_MARK)),
            "{out}"
        );
        let alone = ThreadText {
            messages: vec![msg(1, "Lunch Thursday?")],
            ..t
        };
        assert!(!render(&alone, 10_000).contains(LATEST_MARK.trim()));
    }

    #[test]
    fn a_small_budget_keeps_the_newest_and_says_what_was_left_out() {
        let long = "word ".repeat(2_000);
        let t = ThreadText {
            subject: "Long".into(),
            messages: (1..=6).map(|i| msg(i, &format!("{i} {long}"))).collect(),
            missing_bodies: vec![],
        };
        let out = render(&t, 7_000);
        assert!(out.len() <= 7_400, "{}", out.len());
        assert!(out.contains("6 word"), "the newest is kept");
        assert!(out.contains("earlier messages left out"));
    }

    #[test]
    fn shorten_cuts_at_a_word() {
        assert_eq!(shorten("hello world again", 12), "hello world…");
        assert_eq!(shorten("short", 12), "short");
    }
}
