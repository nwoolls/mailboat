//! The single query layer behind every list view. A unified view (All
//! Inboxes) and a single-account view are the same query with a different
//! `AccountFilter`.

use std::collections::BTreeMap;

use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection, OptionalExtension, Row};

use super::{local_search, placeholders};
use crate::compose::mime::is_message_id;
use crate::compose::react;
use crate::error::{CoreError, Result};
use crate::model::{
    Account, AccountFilter, AccountId, Address, Category, CategoryCount, Label, LabelId, LabelKind,
    LabelSidebar, LabelUnread, ListCursor, ListQuery, MailView, MessageId, MessageMeta, Reaction,
    SystemLabel, ThreadDetail, ThreadId, ThreadPage, ThreadSender, ThreadSummary,
};
use crate::nudges::{self, NudgeKind};
use crate::unsubscribe::Unsubscribe;

const MAX_LIMIT: u32 = 500;

/// How a search's text is stored with Gmail's hits for it. Hits from a
/// search that took in Spam and Trash are kept apart: they can match a
/// conversation by an email in Trash, which a search without them mustn't
/// show (code review R4-01). A tab never appears in the words themselves.
pub fn search_key(text: &str, with_spam_trash: bool) -> String {
    let words = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    if with_spam_trash {
        format!("spam-trash\t{words}")
    } else {
        words
    }
}

/// The message `m` isn't in Spam or Trash (a macro, so `concat!` can use it).
macro_rules! outside_spam_trash {
    () => {
        "NOT EXISTS (
    SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
    WHERE ml.message_id = m.id AND l.kind = 'system' AND l.gmail_label_id IN ('SPAM', 'TRASH'))"
    };
}
const OUTSIDE_SPAM_TRASH: &str = outside_spam_trash!();

/// The thread has at least one message that isn't in Spam or Trash, which is
/// what puts a conversation in Gmail's All Mail.
const IN_ALL_MAIL: &str = concat!(
    "EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND ",
    outside_spam_trash!(),
    ")"
);

/// The message `m` is one you sent: Gmail's SENT label, and not a draft.
/// Marks a conversation for Send again (`in_sent`) and picks the email it
/// copies (`compose::again::first_sent`), so the two agree.
macro_rules! sent_not_draft {
    () => {
        "EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
           WHERE ml.message_id = m.id AND l.gmail_label_id = 'SENT')
         AND NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
           WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT')"
    };
}
pub const SENT_NOT_DRAFT: &str = sent_not_draft!();

const IN_INBOX: &str = "EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
    WHERE tl.thread_id = t.id AND l.kind = 'system' AND l.gmail_label_id = 'INBOX')";

/// The newest Inbox email of conversation `t` outside Spam and Trash: the
/// one whose category is the conversation's.
const NEWEST_IN_INBOX: &str = concat!(
    "(SELECT m.id FROM messages m WHERE m.thread_id = t.id
       AND EXISTS (SELECT 1 FROM message_labels il JOIN labels i ON i.id = il.label_id
                   WHERE il.message_id = m.id AND i.kind = 'system' AND i.gmail_label_id = 'INBOX')
       AND ",
    outside_spam_trash!(),
    " ORDER BY m.internal_date DESC, m.id DESC LIMIT 1)"
);

/// Which of Gmail's categories each account shows apart from Primary in its
/// Inbox (`AppSettings::category_split`, from Settings → Viewing). An
/// account that isn't here, because its categories are off, sorts its whole
/// Inbox into Primary. A filter for the queries: nothing is copied.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CategorySplit(BTreeMap<AccountId, Vec<Category>>);

impl CategorySplit {
    /// Primary is never "shown apart" (it's where the rest goes), and an
    /// account with nothing else picked is left out.
    pub fn new(accounts: impl IntoIterator<Item = (AccountId, Vec<Category>)>) -> Self {
        let mut map = BTreeMap::new();
        for (account, shown) in accounts {
            let mut shown: Vec<Category> = shown
                .into_iter()
                .filter(|c| *c != Category::Primary)
                .collect();
            shown.sort();
            shown.dedup();
            if !shown.is_empty() {
                map.insert(account, shown);
            }
        }
        Self(map)
    }

    /// SQL for the category (its `key`, e.g. `'promotions'`) of an email:
    /// the `CATEGORY_*` label it carries if its account shows that
    /// category, else Primary. `owner_column` and `email_column` are SQL
    /// expressions for the email's account ID and its ID (`m.account_id`,
    /// `m.id`). Account IDs and label names are written into the SQL; they
    /// come from the settings and `Category`, never from input.
    fn case_sql(&self, owner_column: &str, email_column: &str) -> String {
        if self.0.is_empty() {
            return "'primary'".into();
        }
        let mut sql = format!("CASE {owner_column}");
        for (id, shown) in &self.0 {
            let names = shown
                .iter()
                .map(|c| format!("'{}'", c.gmail_id()))
                .collect::<Vec<_>>()
                .join(", ");
            let whens: String = shown
                .iter()
                .map(|c| format!(" WHEN '{}' THEN '{}'", c.gmail_id(), c.key()))
                .collect();
            sql.push_str(&format!(
                " WHEN {} THEN COALESCE((SELECT CASE cl.gmail_label_id{whens} END
                   FROM message_labels cm JOIN labels cl ON cl.id = cm.label_id
                   WHERE cm.message_id = {email_column} AND cl.gmail_label_id IN ({names})
                   ORDER BY cl.gmail_label_id LIMIT 1), 'primary')",
                id.0
            ));
        }
        sql.push_str(" ELSE 'primary' END");
        sql
    }

    /// The category of conversation `t`: its newest Inbox email's.
    fn thread_sql(&self) -> String {
        self.case_sql("t.account_id", NEWEST_IN_INBOX)
    }

    /// The category of the email `m`.
    pub(crate) fn message_sql(&self) -> String {
        self.case_sql("m.account_id", "m.id")
    }
}

const THREAD_COLUMNS: &str = concat!(
    "t.id, t.account_id, t.subject, t.snippet, t.senders_json, t.last_message_at,
  t.message_count, t.unread_count > 0,
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.gmail_label_id = 'STARRED'),
  t.has_attachments,
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.gmail_label_id = 'INBOX'),
  NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND NOT EXISTS (
    SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
    WHERE ml.message_id = m.id AND l.gmail_label_id = 'TRASH')),
  (SELECT group_concat(tl.label_id) FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
   WHERE tl.thread_id = t.id AND l.kind = 'user'),
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.gmail_label_id = 'DRAFT')
  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND NOT EXISTS (
    SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
    WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT')),
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.gmail_label_id = 'SPAM'),
  EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND ",
    sent_not_draft!(),
    "),
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.kind = 'user' AND l.name = '",
    // `mute::LABEL`, which a const can't be spliced from (a test checks).
    env!("BRAND_NAME"),
    ": Muted'),
  EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.thread_id = t.id AND l.gmail_label_id = 'IMPORTANT')"
);

/// How long a sign-in code is worth showing on its row: codes expire in
/// minutes, so an old one is only noise.
const CODE_SHOWN_FOR_MS: i64 = 24 * 60 * 60 * 1000;

fn thread_from_row(row: &Row<'_>) -> rusqlite::Result<ThreadSummary> {
    let senders: String = row.get(4)?;
    let subject: String = row.get(2)?;
    let snippet: String = row.get(3)?;
    let last_message_at: i64 = row.get(5)?;
    let in_spam: bool = row.get(14)?;
    Ok(ThreadSummary {
        id: row.get(0)?,
        account_id: row.get(1)?,
        subject,
        snippet,
        senders: serde_json::from_str(&senders).unwrap_or_default(),
        last_message_at,
        message_count: row.get(6)?,
        unread: row.get(7)?,
        starred: row.get(8)?,
        has_attachments: row.get(9)?,
        in_inbox: row.get(10)?,
        in_trash: row.get(11)?,
        label_ids: label_ids(row.get(12)?),
        only_draft: row.get(13)?,
        in_spam,
        in_sent: row.get(15)?,
        // Filled in by `add_code`, which needs the newest message.
        sign_in_code: None,
        muted: row.get(16)?,
        important: row.get(17)?,
        // Filled in by `nudges::mark`, which reads the settings.
        nudge: None,
    })
}

/// Lists threads for any view across any set of accounts, newest first,
/// with keyset paging.
pub fn list_threads(conn: &Connection, query: &ListQuery) -> Result<ThreadPage> {
    list(conn, query, false, &CategorySplit::default())
}

/// The accounts of a filter that are in use: one turned off in Settings →
/// Accounts is in no list, count or search.
pub fn in_use(conn: &Connection, accounts: &AccountFilter) -> Result<AccountFilter> {
    without(conn, accounts, |a| a.active)
}

/// The accounts All accounts covers: those in use, less any left out of it
/// in Settings → Accounts. Of other filters, those in use.
pub fn in_all_accounts(conn: &Connection, accounts: &AccountFilter) -> Result<AccountFilter> {
    let folder = *accounts == AccountFilter::All;
    without(conn, accounts, |a| a.active && (a.in_all || !folder))
}

/// The filter less the accounts that don't `count`; the same one when they
/// all do, so queries run as they would without the switches.
fn without(
    conn: &Connection,
    accounts: &AccountFilter,
    count: impl Fn(&Account) -> bool,
) -> Result<AccountFilter> {
    let all = super::accounts::list(conn)?;
    if all.iter().all(&count) {
        return Ok(accounts.clone());
    }
    let counted = all.iter().filter(|a| count(a)).map(|a| a.id);
    Ok(AccountFilter::Only(match accounts {
        AccountFilter::All => counted.collect(),
        AccountFilter::Only(ids) => counted.filter(|id| ids.contains(id)).collect(),
    }))
}

/// The accounts a view covers: a folder over all accounts leaves out those
/// `in_all_accounts` does, while a search (saved ones too) finds mail in
/// every account in use.
pub fn covered(
    conn: &Connection,
    accounts: &AccountFilter,
    view: &MailView,
) -> Result<AccountFilter> {
    match view {
        MailView::System { .. }
        | MailView::AllMail
        | MailView::Archive
        | MailView::ToReply
        | MailView::Waiting
        | MailView::InboxCategory { .. } => in_all_accounts(conn, accounts),
        MailView::UserLabel { .. }
        | MailView::Search { .. }
        | MailView::SavedSearch { .. }
        | MailView::SavedSearchDraft { .. } => in_use(conn, accounts),
    }
}

/// `list_threads`, with the Inbox split into categories as the settings
/// say (`MailView::InboxCategory`): what the app's list asks for.
pub fn list_threads_split(
    conn: &Connection,
    query: &ListQuery,
    split: &CategorySplit,
) -> Result<ThreadPage> {
    list(conn, query, false, split)
}

/// `list_threads` as AI apps see mail: a conversation is in a mailbox or
/// label, and ordered and paged, by its emails outside Spam and Trash
/// only. Its trashed reply can't put it in Unread, Starred or the Inbox,
/// take it out of Archive, or move it up the list (code review R5-02).
/// The rows are the whole conversations; `outside_spam_trash` projects
/// them.
pub fn list_threads_outside_spam_trash(conn: &Connection, query: &ListQuery) -> Result<ThreadPage> {
    list(conn, query, true, &CategorySplit::default())
}

/// The newest email outside Spam and Trash: the date `list` orders and
/// pages by when `visible`.
const VISIBLE_LAST: &str = concat!(
    "(SELECT MAX(m.internal_date) FROM messages m WHERE m.thread_id = t.id AND ",
    outside_spam_trash!(),
    ")"
);

/// A visible email in the thread carries the label (bound as `?`).
const VISIBLE_SYSTEM_LABEL: &str = concat!(
    "EXISTS (SELECT 1 FROM messages m JOIN message_labels vl ON vl.message_id = m.id
      JOIN labels v ON v.id = vl.label_id
      WHERE m.thread_id = t.id AND v.kind = 'system' AND v.gmail_label_id = ? AND ",
    outside_spam_trash!(),
    ")"
);
const VISIBLE_USER_LABEL: &str = concat!(
    "EXISTS (SELECT 1 FROM messages m JOIN message_labels vl ON vl.message_id = m.id
      WHERE m.thread_id = t.id AND vl.label_id = ? AND ",
    outside_spam_trash!(),
    ")"
);
const VISIBLE_IN_INBOX: &str = concat!(
    "EXISTS (SELECT 1 FROM messages m JOIN message_labels vl ON vl.message_id = m.id
      JOIN labels v ON v.id = vl.label_id
      WHERE m.thread_id = t.id AND v.kind = 'system' AND v.gmail_label_id = 'INBOX' AND ",
    outside_spam_trash!(),
    ")"
);

fn list(
    conn: &Connection,
    query: &ListQuery,
    visible: bool,
    split: &CategorySplit,
) -> Result<ThreadPage> {
    let query = &ListQuery {
        accounts: covered(conn, &query.accounts, &query.view)?,
        ..query.clone()
    };
    let last = if visible {
        VISIBLE_LAST
    } else {
        "t.last_message_at"
    };
    let limit = query.limit.clamp(1, MAX_LIMIT);
    let mut clauses: Vec<String> = Vec::new();
    let mut values: Vec<Value> = Vec::new();

    match &query.accounts {
        AccountFilter::All => {}
        AccountFilter::Only(ids) if ids.is_empty() => {
            return Ok(ThreadPage {
                threads: vec![],
                next_cursor: None,
            })
        }
        AccountFilter::Only(ids) => {
            clauses.push(format!("t.account_id IN ({})", placeholders(ids.len())));
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
        }
    }

    match &query.view {
        MailView::System { label } => {
            // Matches the system label in every account: this is what makes
            // INBOX/STARRED/... unified views. Drafts asks the draft itself
            // to be outside Spam and Trash, as the sidebar's count does: a
            // conversation's other emails don't put its Spam draft there.
            clauses.push(if visible || matches!(label, SystemLabel::Draft) {
                VISIBLE_SYSTEM_LABEL.into()
            } else {
                "EXISTS (SELECT 1 FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
                         WHERE tl.thread_id = t.id AND l.kind = 'system' AND l.gmail_label_id = ?)"
                    .into()
            });
            values.push(Value::Text(label.gmail_id().into()));
            // As in Gmail, every view but Spam and Trash leaves out
            // conversations that are wholly in Spam or Trash (a label row
            // from older cached data can still sit on a trashed thread).
            if !matches!(label, SystemLabel::Spam | SystemLabel::Trash) {
                clauses.push(IN_ALL_MAIL.into());
            }
        }
        MailView::UserLabel { label_id } => {
            // A user label row belongs to one account, so this can never
            // match another account's same-named label.
            clauses.push(if visible {
                VISIBLE_USER_LABEL.into()
            } else {
                "EXISTS (SELECT 1 FROM thread_labels tl WHERE tl.thread_id = t.id AND tl.label_id = ?)".into()
            });
            values.push(Value::Integer(label_id.0));
            clauses.push(IN_ALL_MAIL.into());
        }
        MailView::AllMail => clauses.push(IN_ALL_MAIL.into()),
        MailView::InboxCategory { category } => {
            clauses.push(if visible { VISIBLE_IN_INBOX } else { IN_INBOX }.into());
            clauses.push(IN_ALL_MAIL.into());
            clauses.push(format!("({}) = ?", split.thread_sql()));
            values.push(Value::Text(category.key().into()));
        }
        MailView::Archive => {
            clauses.push(IN_ALL_MAIL.into());
            let inbox = if visible { VISIBLE_IN_INBOX } else { IN_INBOX };
            clauses.push(format!("NOT {inbox}"));
        }
        // Worked out in Rust, as an email's words decide it: a handful of
        // conversations from the last few weeks at most.
        MailView::ToReply | MailView::Waiting => {
            let kind = match &query.view {
                MailView::ToReply => NudgeKind::Reply,
                _ => NudgeKind::Waiting,
            };
            let ids = nudges::threads(conn, &query.accounts, kind, super::now_millis())?;
            clauses.push(format!("t.id IN ({})", placeholders(ids.len())));
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
        }
        MailView::Search {
            text,
            with_spam_trash,
        } => box_search_clauses(conn, text, *with_spam_trash, &mut clauses, &mut values)?,
        MailView::SavedSearch { id } => {
            let Some((text, account)) = local_search::saved_row(conn, *id)? else {
                return Ok(ThreadPage {
                    threads: vec![],
                    next_cursor: None,
                });
            };
            // Its own account, as stored, whatever accounts were asked for:
            // a one-account saved search never lists another's mail.
            if let Some(account) = account {
                clauses.push("t.account_id = ?".into());
                values.push(Value::Integer(account.0));
            }
            saved_clauses(conn, &text, &mut clauses, &mut values)?;
        }
        MailView::SavedSearchDraft { query: text } => {
            saved_clauses(conn, text, &mut clauses, &mut values)?;
        }
    }

    // A search from the search box is ordered by how it matched first
    // (`search_rank`), then by date. Saved searches stay in date order, as
    // a mailbox is: Unread's kept rows are placed by date (`unreadList.ts`).
    let rank = match &query.view {
        MailView::Search {
            text,
            with_spam_trash,
        } => {
            let rest = local_search::split_accounts(text).1;
            // Text the cache answers itself has no words to rank by; text
            // with terms and words ranks by its words.
            match local_search::parse(&rest) {
                Some(_) => None,
                None => match local_search::split_words(&rest) {
                    Some((_, words)) => search_rank(&words, *with_spam_trash),
                    None => search_rank(&rest, *with_spam_trash),
                },
            }
        }
        _ => None,
    };

    if let Some(cursor) = &query.cursor {
        match &rank {
            Some((rank_sql, fts)) => {
                // Later rows have a higher group, or the same group and an
                // older date, or the same date and a lower id. Compared
                // directly: negating a cursor's values could overflow.
                let group = i64::from(cursor.rank.unwrap_or(0));
                clauses.push(format!(
                    "({rank_sql} > ? OR ({rank_sql} = ? AND ({last} < ? OR ({last} = ? AND t.id < ?))))"
                ));
                values.push(fts.clone());
                values.push(Value::Integer(group));
                values.push(fts.clone());
                values.push(Value::Integer(group));
                values.push(Value::Integer(cursor.last_message_at));
                values.push(Value::Integer(cursor.last_message_at));
                values.push(Value::Integer(cursor.thread_id.0));
            }
            None => {
                clauses.push(format!("({last} < ? OR ({last} = ? AND t.id < ?))"));
                values.push(Value::Integer(cursor.last_message_at));
                values.push(Value::Integer(cursor.last_message_at));
                values.push(Value::Integer(cursor.thread_id.0));
            }
        }
    }

    // When `visible`, the row's date is the newest visible email's, so
    // the cursor (`next_cursor` below) pages by it too.
    let columns = THREAD_COLUMNS.replacen("t.last_message_at,", &format!("{last},"), 1);
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    // The group is the last column, so its value is bound first.
    let (rank_column, rank_order) = match &rank {
        Some((rank_sql, fts)) => {
            values.insert(0, fts.clone());
            (format!(", {rank_sql} AS search_rank"), "search_rank, ")
        }
        None => (String::new(), ""),
    };
    // Fetch one extra row to know whether another page exists.
    let sql = format!(
        "SELECT {columns}{rank_column} FROM threads t {where_sql}
         ORDER BY {rank_order}{last} DESC, t.id DESC LIMIT {}",
        limit + 1
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows: Vec<(ThreadSummary, Option<u8>)> = stmt
        .query_map(params_from_iter(values), |row| {
            let group = match rank {
                Some(_) => Some(row.get(row.as_ref().column_count() - 1)?),
                None => None,
            };
            Ok((thread_from_row(row)?, group))
        })?
        .collect::<rusqlite::Result<_>>()?;

    let next_cursor = (rows.len() > limit as usize).then(|| {
        let (t, group) = &rows[limit as usize - 1];
        ListCursor {
            last_message_at: t.last_message_at,
            thread_id: t.id,
            rank: *group,
        }
    });
    let mut threads: Vec<ThreadSummary> = rows
        .into_iter()
        .take(limit as usize)
        .map(|(t, _)| t)
        .collect();
    let mut body_reads = MAX_BODY_READS;
    for t in &mut threads {
        add_code(conn, t, &mut body_reads);
    }
    Ok(ThreadPage {
        threads,
        next_cursor,
    })
}

/// The conditions of a search (`MailView::Search`): matches in the cache,
/// plus what Gmail's own search found for the same text.
fn search_clauses(
    text: &str,
    with_spam_trash: bool,
    clauses: &mut Vec<String>,
    values: &mut Vec<Value>,
) {
    if !with_spam_trash {
        clauses.push(IN_ALL_MAIL.into());
    }
    // Matches in the cache, plus what Gmail's own search found for
    // the same text (`search_hits`, filled when Gmail is asked).
    // Without Spam and Trash, as in Gmail, only an email outside
    // them can match: a conversation isn't found by words in its
    // trashed reply (code review R4-01).
    //
    let (hits, outside) = hits_clause(with_spam_trash);
    match fts_query(text) {
        Some(fts) => {
            clauses.push(format!(
                "(t.id IN (SELECT m.thread_id FROM messages_fts f JOIN messages m ON m.id = f.rowid
                           WHERE messages_fts MATCH ?{outside}) OR {hits})"
            ));
            values.push(Value::Text(fts));
        }
        None => clauses.push(hits),
    }
    values.push(Value::Text(search_key(text, with_spam_trash)));
}

/// The condition for what Gmail's own search found for a text (its one
/// `?` is the text's `search_key`), and the condition that keeps a cache
/// match to emails outside Spam and Trash when the search leaves them out
/// (empty otherwise), to follow a full-text match on the message `m`.
///
/// Gmail's hits don't say which email matched, and a hit stays after an
/// email moves to Trash, so without Spam and Trash a hit counts only for
/// conversations with nothing there; mixed ones must match on their
/// visible emails (code review R5-03).
fn hits_clause(with_spam_trash: bool) -> (String, String) {
    if with_spam_trash {
        (
            "t.id IN (SELECT h.thread_id FROM search_hits h WHERE h.query = ?)".to_string(),
            String::new(),
        )
    } else {
        (
            format!(
                "(t.id IN (SELECT h.thread_id FROM search_hits h WHERE h.query = ?)
                  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id
                                  AND NOT {OUTSIDE_SPAM_TRASH}))"
            ),
            format!(" AND {OUTSIDE_SPAM_TRASH}"),
        )
    }
}

/// The conditions of search-box text made of terms the cache answers and
/// words (`local_search::split_words`): a conversation the terms hold for
/// whose emails have the words, where Gmail's own search for the whole
/// text can vouch for the words (`terms_and_hits`). As in `search_clauses`,
/// without Spam and Trash the terms and the words count only on the emails
/// outside them. Words that make no full-text query (an empty `""`) leave
/// the terms alone.
fn mixed_search_clauses(
    conn: &Connection,
    text: &str,
    with_spam_trash: bool,
    clauses: &mut Vec<String>,
    values: &mut Vec<Value>,
) -> Result<bool> {
    let Some((terms, words)) = local_search::split_words(text) else {
        return Ok(false);
    };
    let only = if with_spam_trash {
        None
    } else {
        clauses.push(IN_ALL_MAIL.into());
        Some(OUTSIDE_SPAM_TRASH)
    };
    terms_and_hits(
        conn,
        &terms,
        only,
        Some(&words),
        text,
        with_spam_trash,
        clauses,
        values,
    )?;
    Ok(true)
}

/// The conditions of the search box's text: its `account:` terms, the
/// cache's own, and a search for the rest (`search_clauses`). Text that is
/// only `account:` terms lists those accounts' mail, as All Mail does. When
/// the rest is all terms the cache answers (`local_search::parse`), such as
/// `in:trash` or `is:unread`, the cache answers it as a saved search's, so
/// it works offline and isn't looked for as words, listed by date. Spam and
/// Trash still follow `with_spam_trash`, not the text: an AI app's search
/// (`with_spam_trash` off) stays out of them even with `in:trash`, and the
/// desktop turns it on for text that names them (`search_box_view`). With
/// it off, each term is checked on the emails outside Spam and Trash only.
fn box_search_clauses(
    conn: &Connection,
    text: &str,
    with_spam_trash: bool,
    clauses: &mut Vec<String>,
    values: &mut Vec<Value>,
) -> Result<()> {
    let (accounts, rest) = local_search::split_accounts(text);
    let (more, more_values) = local_search::clauses(conn, &accounts)?;
    clauses.extend(more);
    values.extend(more_values);
    if rest.trim().is_empty() {
        if !with_spam_trash {
            clauses.push(IN_ALL_MAIL.into());
        }
    } else if let Some(terms) = local_search::parse(&rest) {
        // Without Spam and Trash, each term must hold on an email outside
        // them, as words must (`search_clauses`): a trashed reply alone
        // never makes a conversation match.
        let only = if with_spam_trash {
            None
        } else {
            clauses.push(IN_ALL_MAIL.into());
            Some(OUTSIDE_SPAM_TRASH)
        };
        terms_and_hits(
            conn,
            &terms,
            only,
            None,
            &rest,
            with_spam_trash,
            clauses,
            values,
        )?;
    } else if !mixed_search_clauses(conn, &rest, with_spam_trash, clauses, values)? {
        search_clauses(&rest, with_spam_trash, clauses, values);
    }
    Ok(())
}

/// Adds the conditions of the cache's `terms` (checked on the emails that
/// meet `only`, when given) and of `words` in its full-text index. Gmail's
/// matches for `rest` (the text without its `account:` terms) stand in only
/// for what the cache can't be sure of: the words, which may be in text it
/// doesn't hold, and `to:` or `bcc:` (`local_search::gmail_vouches_for`),
/// as an email cached before Bcc was kept has it as not known yet. Every
/// other term holds either way, so a match Gmail recorded before a label
/// changed, or for an account the search leaves out, doesn't count.
#[allow(clippy::too_many_arguments)]
fn terms_and_hits(
    conn: &Connection,
    terms: &[local_search::Term],
    only: Option<&str>,
    words: Option<&str>,
    rest: &str,
    with_spam_trash: bool,
    clauses: &mut Vec<String>,
    values: &mut Vec<Value>,
) -> Result<()> {
    let (open, fixed): (Vec<_>, Vec<_>) = terms
        .iter()
        .cloned()
        .partition(local_search::gmail_vouches_for);
    let (more, more_values) = local_search::clauses_on(conn, &fixed, only)?;
    clauses.extend(more);
    values.extend(more_values);
    let (mut open_sql, mut open_values) = local_search::clauses_on(conn, &open, only)?;
    let (hits, outside) = hits_clause(with_spam_trash);
    if let Some(fts) = words.and_then(fts_query) {
        open_sql.push(format!(
            "t.id IN (SELECT m.thread_id FROM messages_fts f JOIN messages m ON m.id = f.rowid
                      WHERE messages_fts MATCH ?{outside})"
        ));
        open_values.push(Value::Text(fts));
    }
    if open_sql.is_empty() {
        return Ok(());
    }
    clauses.push(format!("(({}) OR {hits})", open_sql.join(" AND ")));
    values.extend(open_values);
    values.push(Value::Text(search_key(rest, with_spam_trash)));
    Ok(())
}

/// The conditions of a saved search's text: the cache's own when it can
/// answer it (`local_search::parse`), else a search, as the search box's,
/// with Spam and Trash when the text names them.
fn saved_clauses(
    conn: &Connection,
    text: &str,
    clauses: &mut Vec<String>,
    values: &mut Vec<Value>,
) -> Result<()> {
    match local_search::parse(text) {
        Some(terms) => {
            if !local_search::takes_spam_trash(&terms) {
                clauses.push(IN_ALL_MAIL.into());
            }
            // Keyed as `sync::older` records them: the text without its
            // `account:` terms, with Spam and Trash as the text takes them.
            let rest = local_search::split_accounts(text).1;
            let with_spam_trash = local_search::takes_spam_trash(&terms);
            terms_and_hits(
                conn,
                &terms,
                None,
                None,
                &rest,
                with_spam_trash,
                clauses,
                values,
            )?;
        }
        None => box_search_clauses(
            conn,
            text,
            local_search::spam_trash_for(text),
            clauses,
            values,
        )?,
    }
    Ok(())
}

/// Turns user input into a safe FTS5 query. Every word must match; text in
/// double quotes must match as a phrase, its words side by side. Words
/// match whole, except a last word that isn't in quotes, which matches as a
/// prefix too, so a word still being typed finds something. Quotes only
/// mark phrases, so input can never be parsed as FTS syntax (`OR`, `NEAR`,
/// `*` and column names are plain words inside a quoted FTS string).
fn fts_query(text: &str) -> Option<String> {
    let mut terms: Vec<(String, bool)> = Vec::new();
    let mut word = String::new();
    let mut quoted = false;
    let mut flush = |word: &mut String, quoted: bool| {
        let w = word.trim();
        if !w.is_empty() {
            terms.push((w.split_whitespace().collect::<Vec<_>>().join(" "), quoted));
        }
        word.clear();
    };
    for c in text.chars() {
        if c == '"' {
            flush(&mut word, quoted);
            quoted = !quoted;
        } else if (c.is_whitespace() || c.is_control()) && !quoted {
            flush(&mut word, false);
        } else if c.is_control() {
            // Inside a phrase too: SQLite refuses a NUL in an FTS query.
            word.push(' ');
        } else {
            word.push(c);
        }
    }
    // An unclosed quote is a phrase to the end.
    flush(&mut word, quoted);
    let last = terms.len().checked_sub(1)?;
    Some(
        terms
            .iter()
            .enumerate()
            .map(|(i, (t, quoted))| {
                let star = if i == last && !quoted { "*" } else { "" };
                format!("\"{}\"{star}", t.replace('"', "\"\""))
            })
            .collect::<Vec<_>>()
            .join(" "),
    )
}

/// How a search's conversation matched, for its order (`list`): `0` when
/// the words are all in the subject, sender or recipients of one of its
/// emails, `1` otherwise (only in the text, or found by Gmail alone). Within
/// a group the newest comes first. Gmail orders its own results by a
/// relevance it doesn't share, and its hits arrive a page at a time, so a
/// full relevance score would reshuffle the list as they come in; two
/// groups keep it steady while putting the likeliest ones first.
///
/// The SQL for the group, and the value of its one `?`. Emails in Spam and
/// Trash count only when the search takes them in, as for matching.
fn search_rank(text: &str, with_spam_trash: bool) -> Option<(String, Value)> {
    let fts = fts_query(text)?;
    let outside = if with_spam_trash {
        String::new()
    } else {
        format!(" AND {OUTSIDE_SPAM_TRASH}")
    };
    Some((
        format!(
            "(CASE WHEN t.id IN (SELECT m.thread_id FROM messages_fts f JOIN messages m ON m.id = f.rowid
                                 WHERE messages_fts MATCH ?{outside}) THEN 0 ELSE 1 END)"
        ),
        Value::Text(format!("{{subject sender recipients}} : ({fts})")),
    ))
}

/// The most rows of a page that may read a body for a sign-in code: the
/// subject and the age already narrow it to a few, and this keeps a page of
/// many recent verification emails from reading all their bodies at once.
const MAX_BODY_READS: usize = 20;

/// A row's sign-in code, from the conversation's newest message: its subject
/// and Gmail's snippet (the one the row shows) and, when its subject says or
/// hints at a code and the snippet shows none, its downloaded body (while
/// `body_reads` lasts). The newest message's own subject is used, not the
/// conversation's (the first message's): a reply that quotes the code is not
/// one. Only inside the window a code is shown, never in Spam.
fn add_code(conn: &Connection, t: &mut ThreadSummary, body_reads: &mut usize) {
    use crate::mail::codes;
    if t.in_spam || crate::db::now_millis() - t.last_message_at >= CODE_SHOWN_FOR_MS {
        return;
    }
    let Some((message, subject)) = codes::latest_message(conn, t.id) else {
        return;
    };
    t.sign_in_code = codes::find(&subject, &t.snippet);
    if t.sign_in_code.is_none() && codes::may_hold_code(&subject) && *body_reads > 0 {
        *body_reads -= 1;
        t.sign_in_code = codes::find_cached(conn, &subject, &t.snippet, message);
    }
}

pub fn thread_summary(conn: &Connection, id: ThreadId) -> Result<ThreadSummary> {
    let mut summary = thread_row(conn, id)?;
    add_code(conn, &mut summary, &mut 1);
    Ok(summary)
}

/// `thread_summary` without looking for a sign-in code, which can read an
/// email's body.
pub(crate) fn thread_row(conn: &Connection, id: ThreadId) -> Result<ThreadSummary> {
    conn.query_row(
        &format!("SELECT {THREAD_COLUMNS} FROM threads t WHERE t.id = ?1"),
        [id],
        thread_from_row,
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("thread {}", id.0)))
}

/// The conversations `ids` as the cache has them now, in no set order,
/// leaving out any no longer there and, unless `with_spam_trash`, any
/// wholly in Spam or Trash (outside All Mail, as the Unread view and most
/// saved searches leave them out). For the rows a list keeps after they
/// were read (`keepReadRows` in the UI): listing the view again doesn't
/// bring them, so they're read again here, and a refused change on one,
/// put back by the cache, shows. Sign-in codes aren't looked for: the list
/// keeps the one a row showed (code review: a budget shared by every kept
/// row dropped some).
pub fn threads_still_there(
    conn: &Connection,
    ids: &[ThreadId],
    with_spam_trash: bool,
) -> Result<Vec<ThreadSummary>> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let all_mail = if with_spam_trash {
        String::new()
    } else {
        format!(" AND {IN_ALL_MAIL}")
    };
    let sql = format!(
        "SELECT {THREAD_COLUMNS} FROM threads t WHERE t.id IN ({}){all_mail}",
        crate::db::placeholders(ids.len())
    );
    let mut stmt = conn.prepare(&sql)?;
    let threads = stmt
        .query_map(params_from_iter(ids.iter().map(|id| id.0)), thread_from_row)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(threads)
}

/// A conversation as it is outside Spam and Trash: its subject, snippet,
/// senders, date, counts and labels from those emails only, or None if
/// every email is in Spam or Trash. For AI apps, which never see Spam or
/// Trash, so a conversation with a trashed reply mustn't show that
/// reply's words, sender or date (code review R4-01). The app's own lists
/// show the whole conversation, as Gmail does.
pub fn outside_spam_trash(
    conn: &Connection,
    thread: &ThreadSummary,
) -> Result<Option<ThreadSummary>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT m.id, m.from_name, m.from_email, m.subject, m.snippet, m.internal_date,
           m.has_attachments,
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'UNREAD'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'STARRED'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'INBOX')
         FROM messages m WHERE m.thread_id = ?1 AND {OUTSIDE_SPAM_TRASH}
         ORDER BY m.internal_date, m.id"
    ))?;
    struct Row {
        from: ThreadSender,
        subject: String,
        snippet: String,
        at: i64,
        attachments: bool,
        starred: bool,
        inbox: bool,
    }
    let rows: Vec<Row> = stmt
        .query_map([thread.id], |r| {
            Ok(Row {
                from: ThreadSender {
                    name: r.get(1)?,
                    email: r.get(2)?,
                    unread: r.get(7)?,
                },
                subject: r.get(3)?,
                snippet: r.get(4)?,
                at: r.get(5)?,
                attachments: r.get(6)?,
                starred: r.get(8)?,
                inbox: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let (Some(first), Some(last)) = (rows.first(), rows.last()) else {
        return Ok(None);
    };
    // Each sender once, in the order they first wrote, as `store` does.
    let mut senders: Vec<ThreadSender> = Vec::new();
    for row in &rows {
        if row.from.email.is_empty() {
            continue;
        }
        match senders
            .iter_mut()
            .find(|s| s.email.eq_ignore_ascii_case(&row.from.email))
        {
            Some(seen) => seen.unread |= row.from.unread,
            None => senders.push(row.from.clone()),
        }
    }
    let mut stmt = conn.prepare(&format!(
        "SELECT DISTINCT ml.label_id FROM messages m
         JOIN message_labels ml ON ml.message_id = m.id JOIN labels l ON l.id = ml.label_id
         WHERE m.thread_id = ?1 AND l.kind = 'user' AND {OUTSIDE_SPAM_TRASH}
         ORDER BY ml.label_id"
    ))?;
    let label_ids = stmt
        .query_map([thread.id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(ThreadSummary {
        subject: first.subject.clone(),
        snippet: last.snippet.clone(),
        senders,
        last_message_at: last.at,
        message_count: rows.len() as u32,
        unread: rows.iter().any(|r| r.from.unread),
        starred: rows.iter().any(|r| r.starred),
        has_attachments: rows.iter().any(|r| r.attachments),
        in_inbox: rows.iter().any(|r| r.inbox),
        in_trash: false,
        in_spam: false,
        label_ids,
        sign_in_code: None,
        ..thread.clone()
    }))
}

/// A thread with its messages (oldest first) and user labels. Messages come
/// only from this thread row, which belongs to exactly one account.
pub fn thread_detail(conn: &Connection, id: ThreadId) -> Result<ThreadDetail> {
    let thread = thread_summary(conn, id)?;
    // Its account was turned off: gone, as after its removal, so the reader
    // closes it.
    if !super::accounts::get(conn, thread.account_id)?.active {
        return Err(CoreError::NotFound(format!("thread {}", id.0)));
    }
    let mut stmt = conn.prepare(concat!(
        r#"SELECT m.id, m.account_id, m.thread_id, m.from_name, m.from_email, m.to_json, m.cc_json,
           m.subject, m.snippet, m.internal_date, m.has_attachments,
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'UNREAD'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'STARRED'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'DRAFT'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'TRASH'),
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id = 'INBOX'),
           (SELECT group_concat(ml.label_id) FROM message_labels ml JOIN labels l ON l.id = ml.label_id
            WHERE ml.message_id = m.id AND l.kind = 'user'),
           m.bcc_json, "#,
        sent_not_draft!(),
        r#", m.list_json,
           EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   WHERE ml.message_id = m.id AND l.gmail_label_id IN ('SPAM', 'TRASH')),
           m.rfc822_message_id, m.in_reply_to, m.reaction, m.reply_to_json
         FROM messages m WHERE m.thread_id = ?1 ORDER BY m.internal_date, m.id"#
    ))?;
    let mut headers: Vec<ReactionHeaders> = Vec::new();
    let rows: Vec<(MessageMeta, Option<String>, bool)> = stmt
        .query_map([id], |r| {
            let to: String = r.get(5)?;
            let cc: String = r.get(6)?;
            // Unknown Bcc matters only on a sent email: Gmail gives none
            // on mail you got, so there it's known to be empty.
            let bcc: Option<String> = r.get(17)?;
            let sent: bool = r.get(18)?;
            let bcc = match bcc {
                Some(json) => Some(serde_json::from_str(&json).unwrap_or_default()),
                None if sent => None,
                None => Some(Vec::new()),
            };
            let meta = MessageMeta {
                id: r.get(0)?,
                account_id: r.get(1)?,
                thread_id: r.get(2)?,
                from: Address {
                    name: r.get(3)?,
                    email: r.get(4)?,
                },
                to: serde_json::from_str(&to).unwrap_or_default(),
                cc: serde_json::from_str(&cc).unwrap_or_default(),
                bcc,
                subject: r.get(7)?,
                snippet: r.get(8)?,
                internal_date: r.get(9)?,
                has_attachments: r.get(10)?,
                unread: r.get(11)?,
                starred: r.get(12)?,
                draft: r.get(13)?,
                trashed: r.get(14)?,
                in_inbox: r.get(15)?,
                label_ids: label_ids(r.get(16)?),
                unsubscribe: Unsubscribe::Unknown,
                reaction: None,
                can_react: false,
            };
            let reply_to: Option<String> = r.get(24)?;
            headers.push(ReactionHeaders {
                message_id: r.get(21)?,
                in_reply_to: r.get(22)?,
                emoji: r.get(23)?,
                reply_to: reply_to.and_then(|json| serde_json::from_str(&json).ok()),
                sent,
            });
            Ok((meta, r.get(19)?, r.get(20)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let identities: Vec<_> = crate::compose::identities::list(conn)?
        .into_iter()
        .filter(|i| i.account_id == thread.account_id)
        .collect();
    let mut messages = rows
        .into_iter()
        .zip(&headers)
        .map(|((meta, list_json, spam_or_trash), h)| {
            let list = list_json
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok());
            let can_react = !meta.draft
                && !spam_or_trash
                // A reaction, whether or not the email it answers is here.
                && h.emoji.is_none()
                && react::allowed(
                    &identities,
                    &react::Facts {
                        from: &meta.from,
                        to: &meta.to,
                        cc: &meta.cc,
                        reply_to: h.reply_to.as_deref(),
                        list: list.as_ref(),
                        named: h.message_id.as_deref().is_some_and(is_message_id),
                        sent: h.sent,
                    },
                );
            let unsubscribe = crate::unsubscribe::state(
                conn,
                meta.account_id,
                &meta.from.email,
                list_json.as_deref(),
                spam_or_trash,
            )?;
            Ok(MessageMeta {
                unsubscribe,
                can_react,
                ..meta
            })
        })
        .collect::<Result<Vec<_>>>()?;
    name_reactions(&mut messages, &headers);
    let yours: Vec<MessageId> = messages
        .iter()
        .zip(&headers)
        .filter(|(_, h)| h.sent)
        .filter_map(|(m, _)| m.reaction.as_ref().map(|r| r.on))
        .collect();
    for m in &mut messages {
        m.can_react &= react::has_room(yours.iter().filter(|on| **on == m.id).count());
    }

    let mut stmt = conn.prepare(
        "SELECT l.id, l.account_id, l.gmail_label_id, l.name, l.kind, l.color_bg, l.color_fg,
                l.list_visibility, l.message_visibility
         FROM thread_labels tl JOIN labels l ON l.id = tl.label_id
         WHERE tl.thread_id = ?1 AND l.kind = 'user' ORDER BY l.name",
    )?;
    let labels = stmt
        .query_map([id], label_from_row)?
        .collect::<rusqlite::Result<_>>()?;

    Ok(ThreadDetail {
        thread,
        messages,
        labels,
    })
}

/// What says an email is a reaction, and to which one (`mail::reaction`).
struct ReactionHeaders {
    message_id: Option<String>,
    in_reply_to: Option<String>,
    emoji: Option<String>,
    /// What else decides whether it can be reacted to (`compose::react`).
    reply_to: Option<Vec<Address>>,
    sent: bool,
}

/// Says of each reaction which email it answers. Every email stays in the
/// list, as the conversation's actions, print and AI apps need them all. One
/// whose email isn't here stays an ordinary email, as in Gmail.
fn name_reactions(messages: &mut [MessageMeta], headers: &[ReactionHeaders]) {
    for (i, h) in headers.iter().enumerate() {
        let (Some(emoji), Some(answered)) = (&h.emoji, &h.in_reply_to) else {
            continue;
        };
        let target = headers.iter().position(|t| {
            t.emoji.is_none()
                && t.message_id
                    .as_deref()
                    .is_some_and(|id| crate::mail::reaction::answers(answered, id))
        });
        if let Some(target) = target {
            messages[i].reaction = Some(Reaction {
                emoji: emoji.clone(),
                on: messages[target].id,
            });
        }
    }
}

/// Label IDs from a `group_concat` (None when there are none).
fn label_ids(joined: Option<String>) -> Vec<LabelId> {
    joined
        .unwrap_or_default()
        .split(',')
        .filter_map(|id| id.parse().ok().map(LabelId))
        .collect()
}

fn label_from_row(r: &Row<'_>) -> rusqlite::Result<Label> {
    Ok(Label {
        id: r.get(0)?,
        account_id: r.get(1)?,
        gmail_label_id: r.get(2)?,
        name: r.get(3)?,
        kind: LabelKind::parse(&r.get::<_, String>(4)?),
        color_bg: r.get(5)?,
        color_fg: r.get(6)?,
        sidebar: LabelSidebar::from_gmail(&r.get::<_, String>(7)?),
        on_conversations: r.get::<_, String>(8)? != "hide",
    })
}

/// User labels for the sidebar, grouped by account (never merged by name).
pub fn user_labels(conn: &Connection, accounts: &AccountFilter) -> Result<Vec<Label>> {
    let accounts = &in_use(conn, accounts)?;
    let (filter, values): (String, Vec<Value>) = match accounts {
        AccountFilter::All => (String::new(), vec![]),
        AccountFilter::Only(ids) => (
            format!("AND account_id IN ({})", placeholders(ids.len().max(1))),
            if ids.is_empty() {
                vec![Value::Integer(-1)]
            } else {
                ids.iter().map(|i| Value::Integer(i.0)).collect()
            },
        ),
    };
    let sql = format!(
        "SELECT id, account_id, gmail_label_id, name, kind, color_bg, color_fg,
                list_visibility, message_visibility
         FROM labels WHERE kind = 'user' {filter} ORDER BY account_id, name COLLATE NOCASE"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), label_from_row)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Unread conversations per label, for sidebar counts. A label's count is
/// per account; unified counts (All Inboxes) are sums of these. Like the
/// views, every label but Spam and Trash leaves out trashed and spam
/// conversations. Drafts is the exception: its count is how many drafts
/// are saved (as Gmail shows it), unread or not, leaving out those in Spam
/// or Trash, which the Drafts list doesn't show either.
pub fn unread_counts(conn: &Connection, accounts: &AccountFilter) -> Result<Vec<LabelUnread>> {
    let accounts = &in_use(conn, accounts)?;
    let (filter, values): (String, Vec<Value>) = match accounts {
        AccountFilter::All => (String::new(), vec![]),
        AccountFilter::Only(ids) => (
            format!("AND l.account_id IN ({})", placeholders(ids.len().max(1))),
            if ids.is_empty() {
                vec![Value::Integer(-1)]
            } else {
                ids.iter().map(|i| Value::Integer(i.0)).collect()
            },
        ),
    };
    // The filter's values are bound once per half of the query.
    let values: Vec<Value> = values.iter().chain(values.iter()).cloned().collect();
    let sql = format!(
        "SELECT * FROM (
           SELECT l.id, l.account_id, l.gmail_label_id, COUNT(*)
           FROM labels l
           JOIN thread_labels tl ON tl.label_id = l.id AND tl.account_id = l.account_id
           JOIN threads t ON t.id = tl.thread_id AND t.account_id = l.account_id
           WHERE t.unread_count > 0 {filter}
             AND NOT (l.kind = 'system' AND l.gmail_label_id = 'DRAFT')
             AND (l.gmail_label_id IN ('SPAM', 'TRASH') OR {IN_ALL_MAIL})
           GROUP BY l.id
           UNION ALL
           SELECT l.id, l.account_id, l.gmail_label_id, COUNT(*)
           FROM labels l
           JOIN message_labels ml ON ml.label_id = l.id AND ml.account_id = l.account_id
           WHERE l.kind = 'system' AND l.gmail_label_id = 'DRAFT' {filter}
             AND NOT EXISTS (SELECT 1 FROM message_labels mt JOIN labels lt ON lt.id = mt.label_id
                             WHERE mt.message_id = ml.message_id AND lt.kind = 'system'
                               AND lt.gmail_label_id IN ('SPAM', 'TRASH'))
           GROUP BY l.id
         ) ORDER BY 2, 1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |r| {
        Ok(LabelUnread {
            label_id: r.get(0)?,
            account_id: r.get(1)?,
            gmail_label_id: r.get(2)?,
            unread: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Inbox conversations per account and category, all and unread, for the
/// Inbox's tabs and the sidebar's Inbox count. Same rules as `unread_counts`
/// for the Inbox (in it, Spam and Trash left out), so with every account's
/// categories off, each account's Primary is its whole Inbox. Categories
/// with nothing in them are left out.
pub fn category_counts(
    conn: &Connection,
    accounts: &AccountFilter,
    split: &CategorySplit,
) -> Result<Vec<CategoryCount>> {
    let accounts = &in_use(conn, accounts)?;
    let (filter, values): (String, Vec<Value>) = match accounts {
        AccountFilter::All => (String::new(), vec![]),
        AccountFilter::Only(ids) if ids.is_empty() => return Ok(vec![]),
        AccountFilter::Only(ids) => (
            format!("AND t.account_id IN ({})", placeholders(ids.len())),
            ids.iter().map(|i| Value::Integer(i.0)).collect(),
        ),
    };
    let sql = format!(
        "SELECT t.account_id, {category} AS category, COUNT(*), SUM(t.unread_count > 0)
         FROM threads t
         WHERE {IN_INBOX} AND {IN_ALL_MAIL} {filter}
         GROUP BY t.account_id, category ORDER BY 1, 2",
        category = split.thread_sql(),
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params_from_iter(values), |r| {
        let key: String = r.get(1)?;
        Ok((r.get(0)?, key, r.get(2)?, r.get(3)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (account_id, key, total, unread): (AccountId, String, u32, u32) = row?;
        let category = Category::from_key(&key)
            .ok_or_else(|| CoreError::Other(format!("unknown category {key}")))?;
        out.push(CategoryCount {
            account_id,
            category,
            total,
            unread,
        });
    }
    Ok(out)
}

/// Unread conversations in All accounts, for the Dock badge: in an Inbox,
/// or anywhere (Spam and Trash left out either way). Same rules as the
/// sidebar's counts, so All Inboxes and the badge agree.
/// With Inbox categories on for an account, its Inbox count is Primary's.
pub fn unread_threads(conn: &Connection, inbox_only: bool, split: &CategorySplit) -> Result<u32> {
    let inbox = if inbox_only {
        format!("AND {IN_INBOX} AND ({}) = 'primary'", split.thread_sql())
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT COUNT(*) FROM threads t
         WHERE t.unread_count > 0 {inbox} AND {IN_ALL_MAIL}
           AND t.account_id IN (SELECT id FROM accounts WHERE in_all AND active)"
    );
    Ok(conn.query_row(&sql, [], |r| r.get(0))?)
}

/// How many conversations a saved search's search holds, of every one or
/// only unread ones, in the cache: `None` when only Gmail can answer it
/// (`local_search::parse`), so it has no count. The same conditions as its list.
pub fn saved_search_count(
    conn: &Connection,
    accounts: &AccountFilter,
    text: &str,
    unread_only: bool,
) -> Result<Option<u32>> {
    let accounts = &in_use(conn, accounts)?;
    let Some(terms) = local_search::parse(text) else {
        return Ok(None);
    };
    let mut clauses: Vec<String> = Vec::new();
    let mut values: Vec<Value> = Vec::new();
    match accounts {
        AccountFilter::All => {}
        AccountFilter::Only(ids) if ids.is_empty() => return Ok(Some(0)),
        AccountFilter::Only(ids) => {
            clauses.push(format!("t.account_id IN ({})", placeholders(ids.len())));
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
        }
    }
    if !local_search::takes_spam_trash(&terms) {
        clauses.push(IN_ALL_MAIL.into());
    }
    if unread_only {
        clauses.push("t.unread_count > 0".into());
    }
    // Gmail's matches count as they do in the list (`saved_clauses`).
    let rest = local_search::split_accounts(text).1;
    let with_spam_trash = local_search::takes_spam_trash(&terms);
    terms_and_hits(
        conn,
        &terms,
        None,
        None,
        &rest,
        with_spam_trash,
        &mut clauses,
        &mut values,
    )?;
    // `in:anywhere` over every account adds no condition at all.
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    let sql = format!("SELECT COUNT(*) FROM threads t {where_sql}");
    Ok(Some(conn.query_row(
        &sql,
        params_from_iter(values),
        |r| r.get(0),
    )?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_muted_column_names_the_mute_label() {
        assert!(THREAD_COLUMNS.contains(&format!("l.name = '{}'", crate::mute::LABEL)));
    }

    #[test]
    fn fts_query_escapes_user_input() {
        assert_eq!(fts_query("  "), None);
        assert_eq!(fts_query("hello wor").unwrap(), "\"hello\" \"wor\"*");
        assert_eq!(
            fts_query("\"change  control\"").unwrap(),
            "\"change control\""
        );
        assert_eq!(fts_query("a\"b OR").unwrap(), "\"a\" \"b OR\"");
        assert_eq!(fts_query("\"\" OR").unwrap(), "\"OR\"*");
        assert_eq!(fts_query("\""), None);
        assert_eq!(fts_query("a\0b \"c\0d\"").unwrap(), "\"a\" \"b\" \"c d\"");
    }
}
