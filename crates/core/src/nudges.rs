//! Mail that needs a reply from the person, and mail they're waiting on:
//! the To Reply and Waiting views, and the "Needs reply" mark on a row
//! (owner, 2026-12-28).
//!
//! Gmail's own nudges are worked out on its servers and its API has nothing
//! for them, so these are the app's: plain rules over the mail in the cache,
//! worked out each time a list is read. Nothing runs on a timer, nothing
//! leaves the computer, and all that's kept is which ones were dismissed.
//!
//! A wrong nudge costs more than a missing one, so every rule has to hold:
//!
//! - The conversation's last email is the one that waits. Any later email
//!   ends it, whoever wrote it.
//! - It's between people: no mailing list, automatic sender, calendar
//!   answer or automatic reply, and only someone the person has written to.
//! - It's addressed to them directly, among few people.
//! - Its own words, without the quoted emails and the signature, ask for
//!   something (`asks`). Someone having the last word isn't enough.
//! - It has waited a few days, and not so long that it no longer matters.

use std::collections::{BTreeMap, HashSet};

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::compose::{contacts, identities};
use crate::db::{placeholders, store, store::PARTS_VERSION};
use crate::error::Result;
use crate::gmail::parse::html_to_text;
use crate::model::{AccountFilter, AccountId, Address, MessageId, ThreadId, ThreadSummary};
use crate::settings;
use crate::unsubscribe::ListHeaders;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// How many days an email waits before it counts, and how many until it no
/// longer does. Other people get longer to answer than the person does.
const REPLY_DAYS: (i64, i64) = (3, 14);
const WAITING_DAYS: (i64, i64) = (5, 21);

/// The most people a received email may be addressed to, the person included.
const MAX_ADDRESSED: usize = 4;
/// The most other people a sent email may be addressed to.
const MAX_ASKED: usize = 2;

/// How much of an email is read for a question, in bytes.
const TEXT_LIMIT: usize = 20_000;
const HTML_LIMIT: usize = 200_000;

/// How long a dismissal is kept: well past the time any email counts.
const KEEP_DISMISSED_DAYS: i64 = 60;

/// Who has to write next.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NudgeKind {
    /// The person does: the last email asks them something.
    Reply,
    /// Someone else does: the person asked, and nobody has answered.
    Waiting,
}

/// Why a conversation is in To Reply or Waiting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Nudge {
    pub kind: NudgeKind,
    /// The email that waits: what dismissing is about, so a later email
    /// can nudge again.
    pub message_id: MessageId,
    /// When it was received or sent (Unix milliseconds).
    pub at: i64,
}

/// How many conversations wait in one account, for the sidebar, which hides
/// a view with none. Accounts with none at all are left out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NudgeCount {
    pub account_id: AccountId,
    pub reply: u32,
    pub waiting: u32,
}

/// Where to look.
enum Scope<'a> {
    Accounts(&'a AccountFilter),
    Threads(&'a [ThreadId]),
}

/// A conversation's last email, from the query in `find`.
struct Candidate {
    message: MessageId,
    thread: ThreadId,
    account: AccountId,
    at: i64,
    subject: String,
    snippet: String,
    from: String,
    to: Vec<Address>,
    cc: Vec<Address>,
    /// Only on sent mail. Empty too when cached before the app kept it.
    bcc: Vec<Address>,
    list: Option<ListHeaders>,
    sent: bool,
}

/// The conversations of `kind` in these accounts, for its view.
pub fn threads(
    conn: &Connection,
    accounts: &AccountFilter,
    kind: NudgeKind,
    now: i64,
) -> Result<Vec<ThreadId>> {
    Ok(find(conn, Scope::Accounts(accounts), now)?
        .into_iter()
        .filter(|(_, _, n)| n.kind == kind)
        .map(|(thread, _, _)| thread)
        .collect())
}

/// Fills in `nudge` on the rows of a list, or on an open conversation.
pub fn mark(conn: &Connection, rows: &mut [ThreadSummary], now: i64) -> Result<()> {
    let ids: Vec<ThreadId> = rows.iter().map(|t| t.id).collect();
    let found: BTreeMap<i64, Nudge> = find(conn, Scope::Threads(&ids), now)?
        .into_iter()
        .map(|(thread, _, nudge)| (thread.0, nudge))
        .collect();
    for row in rows {
        row.nudge = found.get(&row.id.0).copied();
    }
    Ok(())
}

pub fn counts(conn: &Connection, accounts: &AccountFilter, now: i64) -> Result<Vec<NudgeCount>> {
    let mut by_account: BTreeMap<i64, NudgeCount> = BTreeMap::new();
    for (_, account_id, nudge) in find(conn, Scope::Accounts(accounts), now)? {
        let count = by_account.entry(account_id.0).or_insert(NudgeCount {
            account_id,
            reply: 0,
            waiting: 0,
        });
        match nudge.kind {
            NudgeKind::Reply => count.reply += 1,
            NudgeKind::Waiting => count.waiting += 1,
        }
    }
    Ok(by_account.into_values().collect())
}

/// "No reply needed" and "Stop waiting": this email no longer nudges, on
/// this computer. `dismissed` false is its Undo. Nothing to do for one no
/// longer in the cache.
pub fn dismiss(conn: &Connection, message: MessageId, dismissed: bool, now: i64) -> Result<()> {
    // By Gmail's ID, so it still holds after the cache is synced again.
    let found: Option<(AccountId, String)> = conn
        .query_row(
            "SELECT account_id, gmail_message_id FROM messages WHERE id = ?1",
            [message],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((account, gmail_id)) = found else {
        return Ok(());
    };
    if dismissed {
        conn.execute(
            "DELETE FROM nudges_dismissed WHERE dismissed_at < ?1",
            [now - KEEP_DISMISSED_DAYS * DAY_MS],
        )?;
        conn.execute(
            "INSERT OR REPLACE INTO nudges_dismissed (account_id, gmail_message_id, dismissed_at)
             VALUES (?1, ?2, ?3)",
            params![account, gmail_id, now],
        )?;
    } else {
        conn.execute(
            "DELETE FROM nudges_dismissed WHERE account_id = ?1 AND gmail_message_id = ?2",
            params![account, gmail_id],
        )?;
    }
    Ok(())
}

fn find(
    conn: &Connection,
    scope: Scope<'_>,
    now: i64,
) -> Result<Vec<(ThreadId, AccountId, Nudge)>> {
    let on = settings::load(conn)?.nudges;
    if !on.reply && !on.waiting {
        return Ok(vec![]);
    }
    let candidates = candidates(conn, scope, now)?;
    if candidates.is_empty() {
        return Ok(vec![]);
    }
    let identities = identities::list(conn)?;
    let everyone: HashSet<String> = identities.iter().map(|i| key(&i.email)).collect();
    let mut out = Vec::new();
    for c in candidates {
        let kind = if c.sent {
            NudgeKind::Waiting
        } else {
            NudgeKind::Reply
        };
        let (wanted, days) = match kind {
            NudgeKind::Reply => (on.reply, REPLY_DAYS),
            NudgeKind::Waiting => (on.waiting, WAITING_DAYS),
        };
        let age = now - c.at;
        if !wanted || age < days.0 * DAY_MS || age > days.1 * DAY_MS {
            continue;
        }
        let own: HashSet<String> = identities
            .iter()
            .filter(|i| i.account_id == c.account)
            .map(|i| key(&i.email))
            .collect();
        // The cheap rules first: only what's left has its text read.
        if is_automatic_subject(&c.subject)
            || c.list.as_ref().is_some_and(is_list)
            || !is_direct(&c, &own, &everyone)
        {
            continue;
        }
        let Some(text) = own_words(conn, &c)? else {
            continue;
        };
        if !asks(&text) {
            continue;
        }
        let nudge = Nudge {
            kind,
            message_id: c.message,
            at: c.at,
        };
        out.push((
            c.from.trim().to_ascii_lowercase(),
            (c.thread, c.account, nudge),
        ));
    }
    // Last, and once for all of them: it reads all the sent mail.
    let senders: HashSet<String> = out
        .iter()
        .filter(|(_, (_, _, n))| n.kind == NudgeKind::Reply)
        .map(|(from, _)| from.clone())
        .collect();
    let known = contacts::wrote_to_any(conn, &senders)?;
    Ok(out
        .into_iter()
        .filter(|(from, (_, _, n))| n.kind == NudgeKind::Waiting || known.contains(from))
        .map(|(_, found)| found)
        .collect())
}

/// The last email of each conversation in `scope`, if it has waited long
/// enough, isn't dismissed, and the conversation isn't muted. An unsent
/// draft doesn't count as an answer, and mail in Spam is never one.
fn candidates(conn: &Connection, scope: Scope<'_>, now: i64) -> Result<Vec<Candidate>> {
    let mut values = vec![
        Value::Integer(now - REPLY_DAYS.1.max(WAITING_DAYS.1) * DAY_MS),
        Value::Integer(now - REPLY_DAYS.0.min(WAITING_DAYS.0) * DAY_MS),
        Value::Text(crate::mute::LABEL.into()),
    ];
    // Accounts are always named, so the index by account and date is used.
    let place = match scope {
        Scope::Accounts(AccountFilter::All) => "m.account_id IN (SELECT id FROM accounts)".into(),
        Scope::Accounts(AccountFilter::Only(ids)) => {
            if ids.is_empty() {
                return Ok(vec![]);
            }
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
            format!("m.account_id IN ({})", placeholders(ids.len()))
        }
        Scope::Threads(ids) => {
            if ids.is_empty() {
                return Ok(vec![]);
            }
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
            format!("m.thread_id IN ({})", placeholders(ids.len()))
        }
    };
    let has = |m: &str, labels: &str| {
        format!(
            "EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                     WHERE ml.message_id = {m}.id AND l.kind = 'system'
                       AND l.gmail_label_id IN ({labels}))"
        )
    };
    let sql = format!(
        "SELECT m.id, m.thread_id, m.account_id, m.internal_date, m.subject, m.snippet,
                m.from_email, m.to_json, m.cc_json, m.list_json, {sent},
                COALESCE(m.bcc_json, '[]')
         FROM messages m
         WHERE m.internal_date >= ? AND m.internal_date <= ?
           AND NOT EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
                           WHERE tl.thread_id = m.thread_id AND l.kind = 'user' AND l.name = ?)
           AND {place}
           AND NOT {left_out}
           AND NOT EXISTS (SELECT 1 FROM messages n
                           WHERE n.thread_id = m.thread_id
                             AND (n.internal_date > m.internal_date
                                  OR (n.internal_date = m.internal_date AND n.id > m.id))
                             AND NOT {not_an_answer})
           AND NOT EXISTS (SELECT 1 FROM nudges_dismissed d
                           WHERE d.account_id = m.account_id
                             AND d.gmail_message_id = m.gmail_message_id)",
        sent = has("m", "'SENT'"),
        left_out = has("m", "'SPAM', 'TRASH', 'DRAFT'"),
        not_an_answer = has("n", "'SPAM', 'DRAFT'"),
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |r| {
        let people = |json: String| serde_json::from_str(&json).unwrap_or_default();
        Ok(Candidate {
            message: r.get(0)?,
            thread: r.get(1)?,
            account: r.get(2)?,
            at: r.get(3)?,
            subject: r.get(4)?,
            snippet: r.get(5)?,
            from: r.get(6)?,
            to: people(r.get(7)?),
            cc: people(r.get(8)?),
            list: r
                .get::<_, Option<String>>(9)?
                .and_then(|json| serde_json::from_str(&json).ok()),
            sent: r.get(10)?,
            bcc: people(r.get(11)?),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// How addresses are compared.
fn key(email: &str) -> String {
    email.trim().to_lowercase()
}

fn is_list(h: &ListHeaders) -> bool {
    h.automatic || h.list_id.is_some() || h.web.is_some() || h.mailto.is_some()
}

/// Whether the email is from one person to another, or among a few. `own`
/// is the account's addresses and `everyone` every account's, so mail
/// between the person's own accounts never counts.
fn is_direct(c: &Candidate, own: &HashSet<String>, everyone: &HashSet<String>) -> bool {
    let to: HashSet<String> = c.to.iter().map(|a| key(&a.email)).collect();
    let all: HashSet<String> = to
        .iter()
        .cloned()
        .chain(c.cc.iter().map(|a| key(&a.email)))
        .collect();
    if c.sent {
        let bcc = c.bcc.iter().map(|a| key(&a.email));
        let others: HashSet<String> = all
            .into_iter()
            .chain(bcc)
            .filter(|a| !everyone.contains(a))
            .collect();
        !others.is_empty()
            && others.len() <= MAX_ASKED
            && !others.iter().any(|a| is_automatic_address(a))
    } else {
        let from = key(&c.from);
        !from.is_empty()
            && !everyone.contains(&from)
            && !is_automatic_address(&from)
            && to.iter().any(|a| own.contains(a))
            && all.len() <= MAX_ADDRESSED
    }
}

/// An address that a program or a whole department writes from.
fn is_automatic_address(address: &str) -> bool {
    const ANYWHERE: &[&str] = &[
        "noreply",
        "no-reply",
        "no.reply",
        "no_reply",
        "notreply",
        "not-reply",
        "not.reply",
        "not_reply",
        "notif",
        "mailer",
        "bounce",
        "newsletter",
        "marketing",
        "promo",
        "receipt",
        "billing",
        "invoice",
        "automated",
        "digest",
        "unsub",
        "reply+",
    ];
    const MAILBOXES: &[&str] = &[
        "admin", "alert", "alerts", "care", "contact", "feedback", "hello", "help", "info",
        "legal", "news", "office", "order", "orders", "privacy", "sales", "security", "service",
        "support", "team", "update", "updates",
    ];
    let address = key(address);
    let mailbox = address.split('@').next().unwrap_or_default();
    ANYWHERE.iter().any(|w| address.contains(w))
        || MAILBOXES.contains(&mailbox)
        || mailbox.starts_with("customer")
}

/// A subject that calendars and automatic replies write.
fn is_automatic_subject(subject: &str) -> bool {
    const STARTS: &[&str] = &[
        "accepted:",
        "declined:",
        "tentative:",
        "tentatively accepted:",
        "invitation:",
        "updated invitation",
        "canceled:",
        "cancelled:",
        "canceled event",
        "cancelled event",
        "new time proposed",
        "automatic reply",
        "auto reply",
        "auto-reply",
        "autoreply",
        "out of office",
        "unsubscribe",
    ];
    let mut s = subject.trim().to_lowercase();
    while let Some(rest) = ["re:", "fw:", "fwd:"]
        .iter()
        .find_map(|p| s.strip_prefix(p))
        .map(|r| r.trim_start().to_string())
    {
        s = rest;
    }
    STARTS.iter().any(|p| s.starts_with(p))
}

/// The words the email's writer added, from its body, or Gmail's snippet
/// while the body isn't downloaded. None for an invitation, which has a
/// card of its own to answer with.
fn own_words(conn: &Connection, c: &Candidate) -> Result<Option<String>> {
    type Body = (Option<String>, Option<String>, bool);
    let body: Option<Body> = conn
        .query_row(
            "SELECT text, html, COALESCE(calendar, '') != ''
             FROM message_bodies WHERE message_id = ?1 AND parts_version >= ?2",
            params![c.message, PARTS_VERSION],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    // An invitation can also be only an attached file.
    if store::has_calendar_attachment(conn, c.message)? {
        return Ok(None);
    }
    let text = match body {
        Some((_, _, true)) => return Ok(None),
        Some((text, html, _)) => body_text(text, html).unwrap_or_else(|| c.snippet.clone()),
        None => c.snippet.clone(),
    };
    Ok(Some(without_quotes(start_of(&text, TEXT_LIMIT))))
}

/// A body's text. The HTML's when it marks where the earlier emails start,
/// as that doesn't depend on the language their headers are in; else the
/// plain text, which `without_quotes` has to work out.
fn body_text(text: Option<String>, html: Option<String>) -> Option<String> {
    let text = text.filter(|t| !t.trim().is_empty());
    let Some(html) = html else { return text };
    let (own, quotes) = html_lines(&html);
    if !quotes {
        return text.or(Some(own));
    }
    // Nothing above the quote: the answer is under it. Only a plain text
    // with its quotes marked tells them apart; one made from the HTML, or
    // Outlook's, would pass the quoted question off as the writer's.
    if own.trim().is_empty() {
        return Some(
            text.filter(|t| t.lines().any(|l| l.starts_with('>')))
                .unwrap_or_default(),
        );
    }
    Some(own)
}

/// The first `limit` bytes of `text`, cut between characters.
fn start_of(text: &str, limit: usize) -> &str {
    let mut end = limit.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// An HTML email as lines of text, up to where mail apps put the emails
/// before it, and whether it has a mark of theirs.
fn html_lines(html: &str) -> (String, bool) {
    const QUOTES: &[&str] = &[
        "<blockquote",
        "gmail_quote",
        "gmail_signature",
        "divrplyfwdmsg",
        "appendonsend",
        "yahoo_quoted",
        "moz-cite-prefix",
        "moz-signature",
    ];
    const BREAKS: &[&str] = &["<br", "</p>", "</div>", "</li>", "</tr>", "</h"];
    let html = start_of(html, HTML_LIMIT);
    // ASCII only, so places in it are places in `html`.
    let lower = html.to_ascii_lowercase();
    let quote = QUOTES
        .iter()
        .filter_map(|q| {
            lower.match_indices(q).find_map(|(at, _)| {
                if q.starts_with('<') {
                    return Some(at);
                }
                // Only as a class or an ID, and from where the tag starts:
                // a style sheet or a link can have the same words.
                let tag = lower[..at]
                    .rfind(['<', '>'])
                    .filter(|&i| lower[i..].starts_with('<'))?;
                let (names, value) = lower[tag..at].rsplit_once('=')?;
                let named = [" class", " id", "\nclass", "\nid"]
                    .iter()
                    .any(|n| names.trim_end().ends_with(n));
                let words = value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " \"'-_".contains(c));
                (named && words).then_some(tag)
            })
        })
        .min();
    let end = quote.unwrap_or(html.len());
    let mut marked = String::with_capacity(end);
    let mut at = 0;
    for (next, _) in lower[..end].match_indices('<') {
        if BREAKS.iter().any(|b| lower[next..end].starts_with(b)) {
            // `html_to_text` runs lines together, so each break is marked
            // with a character it keeps.
            marked.push_str(&html[at..next]);
            marked.push('\u{1}');
            at = next;
        }
    }
    marked.push_str(&html[at..end]);
    let text = html_to_text(&marked).replace('\u{1}', "\n");
    (text, quote.is_some())
}

/// The text up to the quoted emails or the signature, without quoted lines.
fn without_quotes(text: &str) -> String {
    // Mail apps put invisible characters in the text, and a curly
    // apostrophe reads as a straight one.
    let text: String = text
        .chars()
        .filter(|c| {
            !matches!(
                c,
                '\r' | '\u{200b}'..='\u{200f}' | '\u{feff}' | '\u{34f}' | '\u{ad}'
            )
        })
        .map(|c| match c {
            '\u{2019}' => '\'',
            '\u{a0}' => ' ',
            c => c,
        })
        .collect();
    let mut end = text.len();
    // "On <date>, <name> wrote:", over one line or a few.
    for (at, _) in text.match_indices("wrote:") {
        let mut from = at.saturating_sub(250);
        while !text.is_char_boundary(from) {
            from += 1;
        }
        let header = text[from..at].rfind("On ").map(|i| from + i);
        if let Some(start) = header.filter(|&i| i == 0 || text[..i].ends_with(char::is_whitespace))
        {
            end = start;
            break;
        }
    }
    for marker in ["-----Original Message", "---------- Forwarded message"] {
        if let Some(at) = text.find(marker) {
            end = end.min(at);
        }
    }
    let lines: Vec<&str> = text[..end].lines().map(str::trim).collect();
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let plain = line.replace('*', "");
        let headers = starts_with_header(&plain, FROM)
            && lines
                .iter()
                .skip(i + 1)
                .take(3)
                .any(|l| starts_with_header(&l.replace('*', ""), SENT_OR_TO));
        let rule = line.len() >= 8 && line.chars().all(|c| c == '_');
        if headers
            || rule
            || *line == "--"
            || line.starts_with("Sent from my ")
            || line.starts_with("Get Outlook for ")
        {
            break;
        }
        if !line.starts_with('>') {
            out.push(*line);
        }
    }
    out.join("\n")
}

/// The headers Outlook writes above the email being answered: From, then
/// Sent, Date or To, in the languages people most often have it in.
const FROM: &[&str] = &[
    "From",
    "Von",
    "De",
    "Da",
    "Van",
    "Från",
    "Fra",
    "Od",
    "Lähettäjä",
];
const SENT_OR_TO: &[&str] = &[
    "Sent",
    "Date",
    "To",
    "Gesendet",
    "Datum",
    "An",
    "Envoyé",
    "À",
    "Enviado",
    "Enviada",
    "Fecha",
    "Para",
    "Inviato",
    "Data",
    "A",
    "Verzonden",
    "Aan",
    "Skickat",
    "Till",
    "Sendt",
    "Til",
    "Wysłano",
    "Do",
    "Lähetetty",
];

/// Whether a line is one of these headers. French puts a space before the
/// colon.
fn starts_with_header(line: &str, names: &[&str]) -> bool {
    line.split_once(':')
        .is_some_and(|(name, _)| names.contains(&name.trim()))
}

/// Whether the text asks its reader for something: a question, or a request
/// in the English phrases people use. A question mark works in any
/// language that writes one.
fn asks(text: &str) -> bool {
    sentences(text).iter().any(|s| is_ask(s))
}

fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        // Links have question marks of their own.
        let words: Vec<&str> = line
            .split_whitespace()
            .filter(|w| !w.contains("://"))
            .collect();
        let line = words.join(" ");
        let mut current = String::new();
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            current.push(c);
            let ends = match c {
                '.' | '!' | '?' | '\u{61f}' => chars.peek().is_none_or(|n| *n == ' '),
                '\u{ff1f}' | '\u{3002}' | '\u{ff01}' => true,
                _ => false,
            };
            if ends {
                out.push(std::mem::take(&mut current).trim().to_lowercase());
            }
        }
        out.push(current.trim().to_lowercase());
    }
    out.retain(|s| !s.is_empty());
    out
}

fn is_ask(sentence: &str) -> bool {
    if is_courtesy(sentence) {
        return false;
    }
    let bare = sentence.trim_end_matches([')', '"', '\u{201d}', '\'', '*', '_', '!', ' ']);
    // One or two words ("Really?", "Make sense?") rarely need an answer.
    if bare.ends_with(['?', '\u{61f}']) && bare.split(' ').count() >= 3 {
        return true;
    }
    // Written without spaces, so counted in characters.
    if bare.ends_with('\u{ff1f}') && bare.chars().count() >= 6 {
        return true;
    }
    const REQUESTS: &[&str] = &[
        "can you",
        "could you",
        "would you",
        "will you",
        "please send",
        "please let",
        "please confirm",
        "please review",
        "please advise",
        "please provide",
        "please share",
        "please check",
        "please take",
        "please sign",
        "please reply",
        "please call",
        "please update",
        "please forward",
        "let me know if",
        "let me know when",
        "let me know what",
        "let me know which",
        "let me know whether",
        "let me know how",
        "let me know your",
        "do you have",
        "do you want",
        "do you know",
        "do you think",
        "do you need",
        "waiting on you",
        "waiting on your",
        "waiting for you",
        "waiting for your",
        "get back to me",
    ];
    REQUESTS.iter().any(|p| has_phrase(sentence, p))
}

/// Pleasantries that read as a question or a request: "How are you?",
/// "Let me know if you have any questions."
fn is_courtesy(sentence: &str) -> bool {
    const SMALL_TALK: &[&str] = &[
        "how are you",
        "how is it going",
        "how's it going",
        "how have you been",
        "make sense?",
        "right?",
        "hope you",
        "feel free",
    ];
    if SMALL_TALK.iter().any(|p| has_phrase(sentence, p)) {
        return true;
    }
    const OFFERS: &[&str] = &[
        "let me know if you",
        "let me know if there",
        "let me know if i can",
        "let me know if anything",
        "if you have any",
        "if you need any",
    ];
    const OF: &[&str] = &[
        "question", "need", "issue", "problem", "help", "else", "concern",
    ];
    OFFERS
        .iter()
        .find_map(|p| sentence.find(p).map(|at| &sentence[at + p.len()..]))
        .is_some_and(|rest| OF.iter().any(|w| rest.contains(w)))
}

/// Whether `phrase` is in `sentence` as whole words.
fn has_phrase(sentence: &str, phrase: &str) -> bool {
    sentence.match_indices(phrase).any(|(at, _)| {
        let before = sentence[..at].chars().next_back();
        let after = sentence[at + phrase.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric)
            && (phrase.ends_with('?') || !after.is_some_and(char::is_alphanumeric))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_or_a_request_asks() {
        for text in [
            "Hi Alex,\n\nDoes the week of the 16th still work for you?",
            "Could you look at the three screens before we build them",
            "Please send the signed copy when you get a chance.",
            "Let me know which one you'd like.",
            "I'm waiting on your numbers.",
            "Thanks! Can you confirm the count (it was 12 last time?)",
            "木曜日の会議は大丈夫ですか？",
            "¿Te viene bien el jueves?",
            "Could you look at the plans if you have any time today?",
        ] {
            assert!(asks(text), "{text}");
        }
    }

    #[test]
    fn news_thanks_and_courtesies_dont_ask() {
        for text in [
            "Direction B it is. I'll send the files on Monday.",
            "Thanks, that works. See you then!",
            "How are you? The files are attached.",
            "Let me know if you have any questions.",
            "Please let me know if there is anything else you need.",
            "Feel free to call me.",
            "Could you call me if you have any questions?",
            "Really?",
            "The page is at https://x.example/find?q=a b c",
            "",
        ] {
            assert!(!asks(text), "{text}");
        }
    }

    #[test]
    fn an_offer_of_help_doesnt_hide_a_question() {
        assert!(asks(
            "Which day suits you best? Let me know if you have any questions."
        ));
    }

    #[test]
    fn quoted_emails_and_signatures_arent_the_writers_words() {
        for (text, own) in [
            (
                "Yes, done.\n\nOn Mon, Dec 7, 2026 at 9:00 AM Maya Chen\n<maya@chen.example> wrote:\n> Can you send it?",
                "Yes, done.",
            ),
            (
                "Yes, done. On Mon, Dec 7, 2026 Maya Chen <maya@chen.example> wrote: Can you send it?",
                "Yes, done.",
            ),
            (
                "Done.\n\nFrom: Maya Chen\nSent: Monday\nTo: Alex\n\nCan you send it?",
                "Done.",
            ),
            (
                "Done.\n\n*From:* Maya Chen\n*Date:* Monday\n\nCan you send it?",
                "Done.",
            ),
            (
                "Danke.\n\nVon: Maya Chen\nGesendet: Montag\nAn: Alex\n\nCan you send it?",
                "Danke.",
            ),
            (
                "Merci.\n\nDe : Maya Chen\nEnvoyé : lundi\nÀ : Alex\n\nCan you send it?",
                "Merci.",
            ),
            ("Done.\n________________________________\nCan you send it?", "Done."),
            ("Done.\n-- \nNeed a hand with that?", "Done."),
            ("Done.\n\nSent from my phone\nCan you send it?", "Done."),
            ("> Can you send it?\nDone.", "Done."),
        ] {
            assert_eq!(without_quotes(text).trim(), own, "{text}");
        }
    }

    #[test]
    fn html_keeps_its_lines_and_loses_its_quote() {
        let html = "<div>Yes, done.</div><div>Is Friday still good</div><br>\
                    <div class=\"gmail_quote\">Can you send it?</div>";
        let (text, quotes) = html_lines(html);
        assert!(quotes);
        let lines: Vec<&str> = text
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .collect();
        assert_eq!(lines, ["Yes, done.", "Is Friday still good"]);
        assert_eq!(
            html_lines("Oui, à jeudi<blockquote>Can you?</blockquote>")
                .0
                .trim(),
            "Oui, à jeudi"
        );
    }

    #[test]
    fn a_style_sheet_that_names_the_quote_doesnt_end_the_email() {
        let html = "<style>.gmail_quote { margin: 0 } td > .gmail_signature { color: red }</style>\
                    <p>Is Friday still good for you?</p>";
        let (text, quotes) = html_lines(html);
        assert_eq!(text.trim(), "Is Friday still good for you?");
        assert!(!quotes);
        let link = "<a href=\"https://x.example/?class=gmail_quote\">Look</a> Is Friday good?";
        assert!(!html_lines(link).1);
        for quote in [
            "<div dir=ltr class='x gmail_quote_container'>",
            "<div\nid=\"divRplyFwdMsg\">",
        ] {
            assert!(html_lines(quote).1, "{quote}");
        }
    }

    #[test]
    fn the_html_says_where_the_quote_starts_if_it_can() {
        let html = |own: &str| {
            Some(format!(
                "<div>{own}</div><div id=\"divRplyFwdMsg\">Can you?</div>"
            ))
        };
        let text = || Some("Kiitos.\n\nKeneltä: Maya\nCan you?".to_string());
        assert_eq!(
            body_text(text(), html("Kiitos.")).unwrap().trim(),
            "Kiitos."
        );
        // An answer under the quote is read only where the plain text marks
        // what's quoted.
        assert_eq!(body_text(text(), html("")).unwrap(), "");
        let marked = || Some("> Can you?\nKiitos.".to_string());
        assert_eq!(body_text(marked(), html("")), marked());
        assert_eq!(body_text(text(), Some("<p>Kiitos.</p>".into())), text());
        assert_eq!(body_text(None, None), None);
    }

    #[test]
    fn long_text_is_cut_between_characters() {
        assert_eq!(start_of("aéb", 2), "a");
        assert_eq!(start_of("aéb", 3), "aé");
        assert_eq!(start_of("ab", 9), "ab");
        // The look back for a quote's header starts inside a character.
        without_quotes(&format!("{}wrote:", "é".repeat(200)));
        without_quotes(&format!("a{}wrote:", "é".repeat(200)));
    }

    #[test]
    fn programs_and_departments_arent_people() {
        for a in [
            "no-reply@harborbank.example",
            "notifications@trellis.example",
            "Support@x.example",
            "customerservice@x.example",
            "reply+abc@x.example",
        ] {
            assert!(is_automatic_address(a), "{a}");
        }
        for a in [
            "maya@chen.example",
            "infante@x.example",
            "helpmann@x.example",
        ] {
            assert!(!is_automatic_address(a), "{a}");
        }
    }

    #[test]
    fn calendar_answers_and_automatic_replies_are_known_by_subject() {
        for s in [
            "Accepted: Budget review",
            "Re: Invitation: Budget review",
            "Automatic reply: Budget",
            "Out of office",
        ] {
            assert!(is_automatic_subject(s), "{s}");
        }
        for s in ["Budget review", "Re: Accepted papers", "Tentative plan"] {
            assert!(!is_automatic_subject(s), "{s}");
        }
    }
}
