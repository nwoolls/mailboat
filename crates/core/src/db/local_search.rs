//! The part of Gmail's search language the cache can answer itself, for
//! saved searches (`crate::saved_searches`) and for search-box text made
//! only of it (`query::box_search_clauses`): `in:`, `is:`, `label:`,
//! `from:`, `to:`, `cc:`, `bcc:` and `subject:`, each optionally negated
//! with `-`, plus the app's own `account:`, which Gmail never sees
//! (`split_accounts`). A search made only of these opens from the cache at
//! once and works offline (and, saved, has an unread count). In the search
//! box, words may go with them (`split_words`): the cache checks the terms
//! and looks for the words in its full-text index. A search with anything
//! else (`OR`, groups, `has:`, dates) is left to Gmail and the cache's
//! full-text search (`MailView::Search`).
//!
//! Terms are checked against the conversation as the app's own views are:
//! a label on any of its emails (`thread_labels`), a sender, subject or
//! recipient of any of them.
//! The search box, when it leaves Spam and Trash out, counts only the
//! emails outside them (`clauses_on`).
//! Gmail checks each email on its own, which differs only for a
//! conversation whose emails carry different labels; the folder then
//! agrees with the label's own view in the sidebar.

use rusqlite::types::Value;
use rusqlite::Connection;

use super::placeholders;
use crate::error::Result;

/// One part of a search the cache can answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Term {
    /// Written with a leading `-`.
    pub negated: bool,
    pub kind: TermKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TermKind {
    /// One of Gmail's system labels, by its Gmail ID (`INBOX`, `STARRED`).
    System(&'static str),
    /// `is:unread` (and, negated, `is:read`).
    Unread,
    /// `in:anywhere`: Spam and Trash too.
    Anywhere,
    /// `label:`, by its name as `label_key` writes it.
    UserLabel(String),
    /// `from:`, a piece of the sender's address or name, in lower case.
    From(String),
    /// `from:me`: emails the account sent.
    FromMe,
    /// `subject:`, a piece of the subject, in lower case.
    Subject(String),
    /// `to:`, a piece of a recipient's address or name, in lower case: on
    /// the To, Cc or Bcc line, as Gmail's `to:` reads them all.
    To(String),
    /// `cc:`, the same on the Cc line only.
    Cc(String),
    /// `bcc:`, the same on the Bcc line, which only emails you sent have.
    Bcc(String),
    /// `account:`, the app's own term (Gmail has none, as each of its
    /// searches covers one account): the accounts whose address holds this
    /// piece, in lower case. Written more than once, it means any of them,
    /// since an email belongs to one account; `-account:` leaves one out.
    Account(String),
}

/// The terms of `text`, or `None` when any part of it is something only
/// Gmail can answer (or it's empty).
pub fn parse(text: &str) -> Option<Vec<Term>> {
    let mut terms = Vec::new();
    for token in tokens(text)? {
        let (negated, token) = match token.strip_prefix('-') {
            Some(rest) => (true, rest),
            None => (false, token.as_str()),
        };
        let (key, value) = token.split_once(':')?;
        let value = unquote(value)?;
        if value.is_empty() {
            return None;
        }
        let lower = value.to_lowercase();
        let kind = match key.to_ascii_lowercase().as_str() {
            "in" => match lower.as_str() {
                "anywhere" if !negated => TermKind::Anywhere,
                other => TermKind::System(system_label(other)?),
            },
            "is" => match lower.as_str() {
                "unread" => TermKind::Unread,
                "read" => {
                    terms.push(Term {
                        negated: !negated,
                        kind: TermKind::Unread,
                    });
                    continue;
                }
                "starred" => TermKind::System("STARRED"),
                "important" => TermKind::System("IMPORTANT"),
                _ => return None,
            },
            "label" => {
                let key = label_key(&lower);
                if key == "unread" {
                    TermKind::Unread
                } else if let Some(id) = system_label(&key) {
                    TermKind::System(id)
                } else {
                    TermKind::UserLabel(key)
                }
            }
            "from" if lower == "me" => TermKind::FromMe,
            "from" => TermKind::From(lower),
            "subject" => TermKind::Subject(lower),
            // `to:me` means the account, which Gmail knows best.
            "to" | "cc" | "bcc" if lower == "me" => return None,
            "to" => TermKind::To(lower),
            "cc" => TermKind::Cc(lower),
            "bcc" => TermKind::Bcc(lower),
            // The form reads `account:` without brackets (`accountTerms`).
            "account" if lower.contains(['(', ')', '{', '}']) => return None,
            "account" => TermKind::Account(lower),
            _ => return None,
        };
        terms.push(Term { negated, kind });
    }
    (!terms.is_empty()).then_some(terms)
}

/// Search-box text made of terms the cache answers and words, such as
/// `from:maya subject:launch notes`: the terms and the words (quoted
/// phrases kept as typed). `None` when it has no words or no terms (`parse`
/// and the full-text search take those), or anything only Gmail can
/// answer: another operator, `OR`, `AROUND`, a group, an unclosed quote,
/// a word written with `-` or `+`. A word with a colon is an operator when
/// what comes before the colon is a name (a letter, then letters, digits or
/// `_`, as `rfc822msgid:`), so `10:30` stays a word. Run on the text without
/// its `account:` terms.
pub fn split_words(text: &str) -> Option<(Vec<Term>, String)> {
    let mut terms = Vec::new();
    let mut words = Vec::new();
    for token in tokens(text)? {
        if matches!(token.as_str(), "OR" | "AND" | "AROUND") || groups(&token) {
            return None;
        }
        let bare = token.strip_prefix('-').unwrap_or(&token);
        let is_term = !bare.starts_with('"')
            && bare.split_once(':').is_some_and(|(key, _)| {
                key.starts_with(|c: char| c.is_ascii_alphabetic())
                    && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            });
        if is_term {
            terms.extend(parse(&token)?);
        } else if token.starts_with(['-', '+']) {
            return None;
        } else {
            words.push(token);
        }
    }
    (!terms.is_empty() && !words.is_empty()).then(|| (terms, words.join(" ")))
}

/// Whether a word holds a bracket outside quotes: a group, which only Gmail
/// reads. One inside quotes is part of a phrase or a quoted value.
fn groups(token: &str) -> bool {
    let mut quoted = false;
    token.chars().any(|c| {
        if c == '"' {
            quoted = !quoted;
        }
        !quoted && matches!(c, '(' | ')' | '{' | '}')
    })
}

/// Whether Gmail's match can stand in for this term: `to:` or `bcc:`, which
/// look at Bcc, and an email cached before Bcc was kept has it as not known
/// yet (`bcc_json` NULL), so only Gmail can say it matches. Recipients
/// never change, so Gmail's match for them doesn't go stale. Not written
/// with `-`: Gmail's matches can't say an unknown Bcc leaves someone out.
pub fn gmail_vouches_for(term: &Term) -> bool {
    !term.negated && matches!(term.kind, TermKind::To(_) | TermKind::Bcc(_))
}

/// Whether Gmail's matches count for text the cache answers (`parse`):
/// when one of its terms needs them (`gmail_vouches_for`).
pub fn needs_gmail_hits(terms: &[Term]) -> bool {
    terms.iter().any(gmail_vouches_for)
}

/// Whether Gmail's matches are recorded for, and counted in, text without
/// its `account:` terms: text only Gmail can answer, or text the cache
/// answers that still needs them (`needs_gmail_hits`).
pub fn records_gmail_hits(rest: &str) -> bool {
    !rest.trim().is_empty() && parse(rest).is_none_or(|terms| needs_gmail_hits(&terms))
}

/// Takes the `account:` terms out of a search the cache can't answer
/// whole, so the rest can go to Gmail and the cache's full-text search:
/// the terms, and the text without them (as typed when it has none). The
/// terms always apply to the whole search: one inside a group
/// (`(account:work OR …)`) or next to an `OR` isn't taken out, and Gmail
/// reads it as words. The form reads them by the same rules
/// (`accountTerms` in `src/features/search/model/builder.ts`).
pub fn split_accounts(text: &str) -> (Vec<Term>, String) {
    let words = top_tokens(text);
    let operator = |i: Option<usize>| {
        i.and_then(|i| words.get(i))
            .is_some_and(|w| w == "OR" || w == "AND")
    };
    let mut terms = Vec::new();
    let mut rest = Vec::new();
    for (i, word) in words.iter().enumerate() {
        let (negated, bare) = match word.strip_prefix('-') {
            Some(after) => (true, after),
            None => (false, word.as_str()),
        };
        let value = bare
            .split_once(':')
            .filter(|(key, _)| key.eq_ignore_ascii_case("account"))
            .and_then(|(_, value)| unquote(value))
            // Without brackets, as `parse` and the form read it.
            .filter(|value| !value.is_empty() && !value.contains(['(', ')', '{', '}']))
            .filter(|_| !operator(i.checked_sub(1)) && !operator(Some(i + 1)));
        match value {
            Some(value) => terms.push(Term {
                negated,
                kind: TermKind::Account(value.to_lowercase()),
            }),
            None => rest.push(word.as_str()),
        }
    }
    if terms.is_empty() {
        return (terms, text.to_string());
    }
    (terms, rest.join(" "))
}

/// Whether the `account:` terms among `terms` let `account` in: its
/// address holds one of the pieces written (any, when none is), and none
/// of those written with `-`. A piece that is a whole account's address
/// means that account only (`account_matches`).
pub fn account_allowed(
    conn: &Connection,
    account: crate::model::AccountId,
    terms: &[Term],
) -> Result<bool> {
    use rusqlite::OptionalExtension;
    if !terms.iter().any(|t| matches!(t.kind, TermKind::Account(_))) {
        return Ok(true);
    }
    let Some(email) = conn
        .query_row("SELECT email FROM accounts WHERE id = ?1", [account], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
    else {
        return Ok(false);
    };
    let email = email.to_lowercase();
    let all: Vec<String> = conn
        .prepare("SELECT email FROM accounts")?
        .query_map([], |r| r.get::<_, String>(0))?
        .map(|e| e.map(|e| e.to_lowercase()))
        .collect::<rusqlite::Result<_>>()?;
    let mut wanted = false;
    let mut matched = false;
    for term in terms {
        if let TermKind::Account(piece) = &term.kind {
            let holds = account_matches(&email, piece, &all);
            if term.negated {
                if holds {
                    return Ok(false);
                }
            } else {
                wanted = true;
                matched |= holds;
            }
        }
    }
    Ok(!wanted || matched)
}

/// Whether an account's address (lower case) answers to an `account:`
/// piece: it holds the piece, except that a piece that is a whole
/// account's address means that account only, so `alex@x.example` never
/// takes in `malex@x.example` too. `all` is every account's address.
/// The SQL in `clauses` (`ACCOUNT_MATCH`) and the form's chips
/// (`accountMatches` in `builder.ts`) follow the same rule.
fn account_matches(email: &str, piece: &str, all: &[String]) -> bool {
    email == piece || (email.contains(piece) && !all.iter().any(|a| a == piece))
}

/// `account_matches` in SQL, on the account `a`; its piece is bound three
/// times.
const ACCOUNT_MATCH: &str = "(casefold(a.email) = ? OR (instr(casefold(a.email), ?) > 0
    AND NOT EXISTS (SELECT 1 FROM accounts b WHERE casefold(b.email) = ?)))";

/// A system label's Gmail ID by the name `in:` and `label:` take.
fn system_label(name: &str) -> Option<&'static str> {
    Some(match name {
        "inbox" => "INBOX",
        "sent" => "SENT",
        "draft" | "drafts" => "DRAFT",
        "spam" => "SPAM",
        "trash" => "TRASH",
        "starred" => "STARRED",
        "important" => "IMPORTANT",
        _ => return None,
    })
}

/// A label's name as `label:` matches it: Gmail lets a space or the `/` of
/// a nested label be written as `-` (`label:on-hold` for "On hold"), and
/// ignores case.
pub fn label_key(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .map(|c| {
            if c.is_whitespace() || c == '/' {
                '-'
            } else {
                c
            }
        })
        .collect()
}

/// Splits on spaces outside quotes and groups (`(…)`, `{…}`), as Gmail
/// reads a search's top level. An unclosed quote or group runs to the end,
/// as the form's `tokens` does, so text still being typed splits the same
/// way on both sides.
fn top_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut depth = 0usize;
    for c in text.chars() {
        if c == '"' {
            quoted = !quoted;
        } else if !quoted && (c == '(' || c == '{') {
            depth += 1;
        } else if !quoted && (c == ')' || c == '}') {
            depth = depth.saturating_sub(1);
        }
        if is_space(c) && !quoted && depth == 0 {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
        } else {
            current.push(c);
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

/// A space between words, the same set as the form's (`SPACE` in
/// `builder.ts`, JavaScript's `\s` plus U+0085): Rust's whitespace plus
/// U+FEFF, which JavaScript counts and Rust doesn't.
fn is_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

/// Splits on spaces outside quotes. `None` for an unclosed quote.
fn tokens(text: &str) -> Option<Vec<String>> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    for c in text.chars() {
        if c == '"' {
            quoted = !quoted;
            current.push(c);
        } else if is_space(c) && !quoted {
            if !current.is_empty() {
                out.push(std::mem::take(&mut current));
            }
        } else {
            current.push(c);
        }
    }
    if quoted {
        return None;
    }
    if !current.is_empty() {
        out.push(current);
    }
    Some(out)
}

/// A value, without the quotes around it. `None` for quotes anywhere else,
/// or for a group (`(…)`, `{…}`), which only Gmail reads; brackets inside
/// quotes are part of the value.
fn unquote(value: &str) -> Option<String> {
    let (inner, quoted) = match value.strip_prefix('"') {
        Some(rest) => (rest.strip_suffix('"')?, true),
        None => (value, false),
    };
    if inner.contains('"') || (!quoted && inner.contains(['(', ')', '{', '}'])) {
        return None;
    }
    Some(inner.trim_matches(is_space).to_string())
}

/// Whether the terms take in Spam and Trash, as `in:spam`, `in:trash` and
/// `in:anywhere` do in Gmail; otherwise they're left out.
pub fn takes_spam_trash(terms: &[Term]) -> bool {
    terms.iter().any(|t| {
        !t.negated
            && matches!(
                t.kind,
                TermKind::Anywhere | TermKind::System("SPAM") | TermKind::System("TRASH")
            )
    })
}

/// The text a saved search's view shows: its row's (`None` if it no longer
/// exists), or the draft's. `None` for any other view.
pub fn view_text(conn: &Connection, view: &crate::model::MailView) -> Result<Option<String>> {
    use crate::model::MailView;
    use rusqlite::OptionalExtension;
    Ok(match view {
        MailView::SavedSearch { id } => conn
            .query_row(
                "SELECT query FROM saved_searches WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?,
        MailView::SavedSearchDraft { query } => Some(query.clone()),
        _ => None,
    })
}

/// A saved search's text and its one account (`None` for every account),
/// read together from its row; `None` if it no longer exists. Paging Gmail
/// reads them once, so one request never mixes two versions of it.
pub fn saved_row(
    conn: &Connection,
    id: crate::model::SavedSearchId,
) -> Result<Option<(String, Option<crate::model::AccountId>)>> {
    use rusqlite::OptionalExtension;
    Ok(conn
        .query_row(
            "SELECT query, account_id FROM saved_searches WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<i64>>(1)?.map(crate::model::AccountId),
                ))
            },
        )
        .optional()?)
}

/// The desktop's search-box view as it's listed and paged: one whose text
/// names Spam or Trash (`spam_trash_for`) takes them in whatever Settings →
/// Viewing says, as a saved search with that text does, so Search in →
/// Trash searches the Trash. Applied by the desktop's commands only: an AI
/// app's search (`mcp`) never takes in Spam or Trash, whatever its text.
pub fn search_box_view(view: crate::model::MailView) -> crate::model::MailView {
    match view {
        crate::model::MailView::Search {
            text,
            with_spam_trash,
        } => {
            let with_spam_trash = with_spam_trash || spam_trash_for(&text);
            crate::model::MailView::Search {
                text,
                with_spam_trash,
            }
        }
        view => view,
    }
}

/// Whether a saved search's text takes in Spam and Trash: as
/// `takes_spam_trash` when the cache answers it; otherwise when it names
/// them (`in:trash`, `in:spam`, `in:anywhere`, `label:trash`,
/// `label:spam`, not negated), so Gmail is asked for them and the list
/// keeps what it finds there.
pub fn spam_trash_for(text: &str) -> bool {
    if let Some(terms) = parse(text) {
        return takes_spam_trash(&terms);
    }
    let words = tokens(text).unwrap_or_else(|| text.split_whitespace().map(String::from).collect());
    // Groups' brackets don't hide a word (`(in:trash …)`), and a `-` before
    // a group negates every word in it (`-(has:attachment in:trash)`), as
    // a `-` before the word does. `negated` holds, per open group, whether
    // it or a group around it is negated.
    let mut negated: Vec<bool> = Vec::new();
    let mut found = false;
    for word in &words {
        let mut w = word.to_lowercase();
        let mut minus = false;
        if let Some(rest) = w.strip_prefix('-') {
            minus = true;
            w = rest.to_string();
        }
        let outer = negated.last().copied().unwrap_or(false);
        let opens = w.chars().take_while(|c| matches!(c, '(' | '{')).count();
        for _ in 0..opens {
            negated.push(outer || minus);
        }
        let inside = negated.last().copied().unwrap_or(false);
        let closes = w
            .chars()
            .rev()
            .take_while(|c| matches!(c, ')' | '}'))
            .count();
        let core = w
            .trim_start_matches(['(', '{'])
            .trim_end_matches([')', '}']);
        // A phrase (`"in:trash"`) is words to look for, not an operator;
        // a quoted value (`in:"trash"`) is still one.
        let phrase = core.starts_with('"');
        let core = core.replace('"', "");
        let is_negated = inside || (opens == 0 && minus);
        if !is_negated
            && !phrase
            && matches!(
                core.as_str(),
                "in:trash" | "in:spam" | "in:anywhere" | "label:trash" | "label:spam"
            )
        {
            found = true;
        }
        for _ in 0..closes {
            negated.pop();
        }
    }
    found
}

/// SQL conditions on the conversation `t`, one per term, with their values.
/// A `label:` is looked up by name in every account (the account filter
/// narrows it); one no account has matches nothing.
pub(crate) fn clauses(conn: &Connection, terms: &[Term]) -> Result<(Vec<String>, Vec<Value>)> {
    clauses_on(conn, terms, None)
}

/// `clauses`, with each term but `account:` checked only on the emails
/// `m` that meet `only` (SQL on the message `m`), when given: the search
/// box passes "not in Spam or Trash" when it leaves them out, so a hidden
/// email never makes a conversation match, as with its words
/// (`query::search_clauses`).
pub(crate) fn clauses_on(
    conn: &Connection,
    terms: &[Term],
    only: Option<&str>,
) -> Result<(Vec<String>, Vec<Value>)> {
    // A label on one of the emails that count.
    let labeled = |label: &str| match only {
        Some(only) => format!(
            "EXISTS (SELECT 1 FROM messages m JOIN message_labels ml ON ml.message_id = m.id
               JOIN labels l ON l.id = ml.label_id
               WHERE m.thread_id = t.id AND {label} AND {only})"
        ),
        None => format!(
            "EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
               WHERE tl.thread_id = t.id AND {label})"
        ),
    };
    let and_only = only.map(|o| format!(" AND {o}")).unwrap_or_default();
    let mut clauses = Vec::new();
    let mut values = Vec::new();
    // The accounts written without `-` make one condition (any of them).
    let wanted: Vec<&String> = terms
        .iter()
        .filter_map(|t| match &t.kind {
            TermKind::Account(piece) if !t.negated => Some(piece),
            _ => None,
        })
        .collect();
    if !wanted.is_empty() {
        let any = vec![ACCOUNT_MATCH; wanted.len()].join(" OR ");
        clauses.push(format!(
            "t.account_id IN (SELECT a.id FROM accounts a WHERE {any})"
        ));
        for piece in wanted {
            values.extend(std::iter::repeat_n(Value::Text(piece.clone()), 3));
        }
    }
    for term in terms {
        let clause = match &term.kind {
            TermKind::Anywhere => continue,
            TermKind::Account(_) if !term.negated => continue,
            TermKind::Account(piece) => {
                values.extend(std::iter::repeat_n(Value::Text(piece.clone()), 3));
                clauses.push(format!(
                    "t.account_id NOT IN (SELECT a.id FROM accounts a WHERE {ACCOUNT_MATCH})"
                ));
                continue;
            }
            TermKind::System(id) => {
                values.push(Value::Text((*id).into()));
                labeled("l.kind = 'system' AND l.gmail_label_id = ?")
            }
            TermKind::Unread if only.is_none() => "t.unread_count > 0".to_string(),
            TermKind::Unread => labeled("l.kind = 'system' AND l.gmail_label_id = 'UNREAD'"),
            TermKind::UserLabel(key) => {
                let ids = user_labels_named(conn, key)?;
                if ids.is_empty() {
                    "0".to_string()
                } else {
                    let sql = labeled(&format!("l.id IN ({})", placeholders(ids.len())));
                    values.extend(ids.into_iter().map(Value::Integer));
                    sql
                }
            }
            TermKind::From(text) => {
                // Folded on both sides, so case is ignored beyond ASCII
                // (SQLite's own LIKE and lower() fold only A to Z).
                values.push(Value::Text(text.clone()));
                values.push(Value::Text(text.clone()));
                format!(
                    "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id
                       AND (instr(casefold(m.from_email), ?) > 0
                            OR instr(casefold(COALESCE(m.from_name, '')), ?) > 0){and_only})"
                )
            }
            TermKind::Subject(text) => {
                values.push(Value::Text(text.clone()));
                format!(
                    "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id
                       AND instr(casefold(m.subject), ?) > 0{and_only})"
                )
            }
            TermKind::To(text) => recipients(
                &["to_json", "cc_json", "bcc_json"],
                text,
                &and_only,
                &mut values,
            ),
            TermKind::Cc(text) => recipients(&["cc_json"], text, &and_only, &mut values),
            TermKind::Bcc(text) => recipients(&["bcc_json"], text, &and_only, &mut values),
            // The account's own address or one of its "Send mail as"
            // addresses (`send_as`, which holds the main one too once
            // compose has read them), as Gmail's `from:me` counts mail sent
            // from an alias.
            TermKind::FromMe => format!(
                "EXISTS (SELECT 1 FROM messages m JOIN accounts a ON a.id = m.account_id
                   WHERE m.thread_id = t.id
                     AND (m.from_email = a.email COLLATE NOCASE
                          OR EXISTS (SELECT 1 FROM send_as s WHERE s.account_id = m.account_id
                                     AND s.email = m.from_email COLLATE NOCASE)){and_only})"
            ),
        };
        clauses.push(if term.negated {
            format!("NOT ({clause})")
        } else {
            clause
        });
    }
    Ok((clauses, values))
}

/// An email of the conversation `t` with a recipient on one of `columns`
/// (the address lists in `messages`) whose address or name holds `text`,
/// folded as `from:` is.
fn recipients(columns: &[&str], text: &str, and_only: &str, values: &mut Vec<Value>) -> String {
    let lists = columns
        .iter()
        .map(|column| {
            values.push(Value::Text(text.to_string()));
            values.push(Value::Text(text.to_string()));
            format!(
                "EXISTS (SELECT 1 FROM json_each(m.{column}) j
                   WHERE instr(casefold(COALESCE(json_extract(j.value, '$.email'), '')), ?) > 0
                      OR instr(casefold(COALESCE(json_extract(j.value, '$.name'), '')), ?) > 0)"
            )
        })
        .collect::<Vec<_>>()
        .join(" OR ");
    format!(
        "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id{and_only}
           AND ({lists}))"
    )
}

/// IDs of the user labels, in any account, whose name `label:` would match.
fn user_labels_named(conn: &Connection, key: &str) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare("SELECT id, name FROM labels WHERE kind = 'user'")?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
    let mut ids = Vec::new();
    for row in rows {
        let (id, name) = row?;
        if label_key(&name) == key {
            ids.push(id);
        }
    }
    Ok(ids)
}

/// Registers `casefold(text)`, Rust's lower case of the text (beyond
/// ASCII, which SQLite's `lower()` doesn't reach), on a connection: `from:`
/// compares with it. `Db::init` calls it for every connection.
pub(crate) fn register_casefold(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function(
        "casefold",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(ctx.get::<Option<String>>(0)?.map(|t| t.to_lowercase())),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(text: &str) -> Option<Vec<(bool, TermKind)>> {
        parse(text).map(|t| t.into_iter().map(|t| (t.negated, t.kind)).collect())
    }

    #[test]
    fn reads_the_operators_the_cache_can_answer() {
        assert_eq!(
            kinds("in:inbox label:Waiting"),
            Some(vec![
                (false, TermKind::System("INBOX")),
                (false, TermKind::UserLabel("waiting".into())),
            ])
        );
        assert_eq!(
            kinds("is:unread -is:starred from:maya"),
            Some(vec![
                (false, TermKind::Unread),
                (true, TermKind::System("STARRED")),
                (false, TermKind::From("maya".into())),
            ])
        );
        assert_eq!(
            kinds("is:read from:me"),
            Some(vec![(true, TermKind::Unread), (false, TermKind::FromMe)])
        );
        assert_eq!(
            kinds("IN:Inbox label:inbox in:anywhere"),
            Some(vec![
                (false, TermKind::System("INBOX")),
                (false, TermKind::System("INBOX")),
                (false, TermKind::Anywhere),
            ])
        );
    }

    #[test]
    fn reads_the_apps_own_account_term() {
        assert_eq!(
            kinds("account:Work -account:\"home\" from:maya"),
            Some(vec![
                (false, TermKind::Account("work".into())),
                (true, TermKind::Account("home".into())),
                (false, TermKind::From("maya".into())),
            ])
        );
    }

    #[test]
    fn takes_account_terms_out_of_a_search_for_gmail() {
        // Brackets keep an `account:` term in the text, as the form reads it.
        assert!(split_accounts(r#"account:"team (old)" bcc:sam"#)
            .0
            .is_empty());
        let (terms, rest) = split_accounts("invoice account:work \"board deck\" -Account:home");
        assert_eq!(
            terms
                .into_iter()
                .map(|t| (t.negated, t.kind))
                .collect::<Vec<_>>(),
            vec![
                (false, TermKind::Account("work".into())),
                (true, TermKind::Account("home".into())),
            ]
        );
        assert_eq!(rest, "invoice \"board deck\"");
        // Without one, the text stays exactly as typed.
        assert_eq!(split_accounts("a  b").1, "a  b");
        // In a group or a phrase it's Gmail's words; empty, it's nothing.
        assert!(
            split_accounts("(account:work OR x) \"account:home\" account:")
                .0
                .is_empty()
        );
        // A group the parser can't read isn't an account, nor empty quotes.
        assert!(split_accounts("account:(work) account:\"\" x").0.is_empty());
        // Next to an `OR` it's one side of it, left to Gmail as words; the
        // form writes the accounts first, so its `OR` stays whole.
        assert!(split_accounts("invoice OR account:work").0.is_empty());
        assert_eq!(
            split_accounts("(invoice OR account:work receipt)").1,
            "(invoice OR account:work receipt)"
        );
        let (terms, rest) = split_accounts("account:work invoice OR receipt");
        assert_eq!(terms.len(), 1);
        assert_eq!(rest, "invoice OR receipt");
        // Words split on the same spaces as the form's.
        assert_eq!(split_accounts("invoice\u{85}account:work").0.len(), 1);
        assert_eq!(split_accounts("invoice\u{feff}account:work").0.len(), 1);
        // And so does the cache's own reading of a saved search.
        assert_eq!(
            kinds("-account:work\u{feff}in:inbox"),
            Some(vec![
                (true, TermKind::Account("work".into())),
                (false, TermKind::System("INBOX")),
            ])
        );
        // A quote still being typed leaves the accounts in force.
        let (terms, rest) = split_accounts("account:work invoice \"draft");
        assert_eq!(terms.len(), 1);
        assert_eq!(rest, "invoice \"draft");
    }

    #[test]
    fn a_whole_address_means_that_account_only() {
        let all = ["alex@x.example".to_string(), "malex@x.example".to_string()];
        assert!(account_matches("alex@x.example", "alex@x.example", &all));
        assert!(!account_matches("malex@x.example", "alex@x.example", &all));
        // A piece still takes in every address that holds it.
        assert!(account_matches("malex@x.example", "alex", &all));
        assert!(account_matches("alex@x.example", "x.example", &all));
    }

    #[test]
    fn a_label_name_matches_as_gmail_writes_it() {
        assert_eq!(
            kinds(r#"label:"On hold""#),
            Some(vec![(false, TermKind::UserLabel("on-hold".into()))])
        );
        assert_eq!(
            kinds("label:on-hold"),
            Some(vec![(false, TermKind::UserLabel("on-hold".into()))])
        );
        assert_eq!(label_key("Work/Clients"), "work-clients");
    }

    #[test]
    fn leaves_everything_else_to_gmail() {
        for text in [
            "",
            "   ",
            "invoice",
            "from:maya invoice",
            "has:attachment",
            "older_than:1y",
            "in:inbox OR in:sent",
            "from:(maya OR priya)",
            "{from:maya from:priya}",
            "label:",
            r#"label:"unclosed"#,
            "-in:anywhere",
            "in:archive",
            "is:snoozed",
            "to:me",
            "subject:",
            "from:(maya)",
            r#"account:"team (old)""#,
        ] {
            assert_eq!(parse(text), None, "{text:?}");
        }
    }

    #[test]
    fn reads_subject_and_recipient_terms() {
        assert_eq!(
            kinds(r#"subject:"Launch Plan" to:Priya -cc:jordan bcc:x.example"#),
            Some(vec![
                (false, TermKind::Subject("launch plan".into())),
                (false, TermKind::To("priya".into())),
                (true, TermKind::Cc("jordan".into())),
                (false, TermKind::Bcc("x.example".into())),
            ])
        );
    }

    #[test]
    fn splits_terms_from_words() {
        let (terms, words) = split_words(r#"from:maya subject:launch notes "next week""#).unwrap();
        assert_eq!(
            terms.into_iter().map(|t| t.kind).collect::<Vec<_>>(),
            vec![
                TermKind::From("maya".into()),
                TermKind::Subject("launch".into())
            ]
        );
        assert_eq!(words, r#"notes "next week""#);
        // A word that only looks like a term is a word.
        assert_eq!(split_words("from:maya 10:30").unwrap().1, "10:30");
        // Brackets inside quotes are text, not a group.
        let (terms, words) = split_words(r#"subject:"Launch (draft)" "v2 (final)""#).unwrap();
        assert_eq!(terms[0].kind, TermKind::Subject("launch (draft)".into()));
        assert_eq!(words, r#""v2 (final)""#);
        for text in [
            "from:maya subject:launch",
            "invoice notes",
            "from:maya has:attachment notes",
            "from:maya notes OR plans",
            "from:maya (notes plans)",
            "from:maya -notes",
            "from:maya +notes",
            r#"from:maya "notes"#,
            "to:me notes",
            "subject:launch kickoff AROUND 5 rollout",
            "subject:launch rfc822msgid:123@x.example",
            "subject:launch notes)",
        ] {
            assert_eq!(split_words(text), None, "{text:?}");
        }
    }

    #[test]
    fn gmails_matches_count_where_the_cache_cant_be_sure() {
        // Only Gmail can answer these.
        assert!(records_gmail_hits("invoice"));
        assert!(records_gmail_hits("from:maya notes"));
        // Bcc may not be known yet for an older email.
        assert!(records_gmail_hits("to:jordan"));
        assert!(records_gmail_hits("bcc:jordan in:sent"));
        // The cache is sure of the rest.
        assert!(!records_gmail_hits("from:maya subject:launch"));
        assert!(!records_gmail_hits("cc:jordan"));
        assert!(!records_gmail_hits("-to:jordan"));
        assert!(!records_gmail_hits("  "));
    }

    #[test]
    fn a_search_gmail_answers_takes_spam_and_trash_when_it_names_them() {
        assert!(spam_trash_for("in:trash has:attachment"));
        assert!(spam_trash_for(r#"label:"spam" larger:5M"#));
        assert!(!spam_trash_for("-in:trash has:attachment"));
        assert!(!spam_trash_for("has:attachment"));
        assert!(spam_trash_for("in:trash from:maya"));
        assert!(spam_trash_for("(in:trash has:attachment)"));
        assert!(spam_trash_for("{in:spam larger:5M}"));
        assert!(!spam_trash_for("-(in:trash has:attachment)"));
        assert!(!spam_trash_for("-(has:attachment in:trash)"));
        assert!(!spam_trash_for("-{larger:5M (has:attachment in:spam)}"));
        assert!(spam_trash_for("-(has:attachment) in:trash"));
        assert!(!spam_trash_for("in:inbox from:maya"));
        // A phrase is words; a quoted value is still the operator.
        assert!(!spam_trash_for("\"in:trash\" has:attachment"));
        assert!(!spam_trash_for("(\"in:trash\" x)"));
        assert!(spam_trash_for("in:\"trash\" has:attachment"));
        assert!(!spam_trash_for("-(x in:\"trash\")"));
    }

    #[test]
    fn spam_and_trash_only_when_asked_for() {
        assert!(!takes_spam_trash(&parse("in:inbox").unwrap()));
        assert!(!takes_spam_trash(&parse("-in:trash").unwrap()));
        assert!(takes_spam_trash(&parse("in:trash").unwrap()));
        assert!(takes_spam_trash(&parse("in:anywhere from:maya").unwrap()));
    }
}
