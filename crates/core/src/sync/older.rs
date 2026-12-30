//! Loading mail older than the cache, on demand, when a list is scrolled
//! past its last cached conversation.
//!
//! The cache is not one tidy date range per view (an old starred thread can
//! sit in a label view far below the rest), so "older than the oldest cached
//! thread" would skip gaps. Instead this walks Gmail's own list for the view,
//! newest first, skips threads already cached, and fetches the next few
//! missing ones. Listing is cheap (500 IDs for one call); an `OlderCursor`
//! remembers where the walk got to so the next load carries on from there.

use std::collections::VecDeque;

use rusqlite::{Connection, OptionalExtension};

use crate::db::{accounts, query, store, Db};
use crate::error::Result;
use crate::gmail::{parse, GmailClient};
use crate::model::{AccountFilter, AccountId, MailView};

/// Threads fetched per call. Each costs 10 quota units, so 25 take about
/// four seconds at the paced rate; rows appear chunk by chunk meanwhile.
pub const OLDER_BATCH: usize = 25;
/// Threads written per chunk, so rows show up while the rest load.
const WRITE_CHUNK: usize = 5;
/// IDs per `threads.list` call (Gmail's maximum; the cost is the same).
const LIST_PAGE: u32 = 500;

/// How far one account's walk through one view has got. Kept in memory;
/// starting over after a relaunch only costs a few cheap list calls.
#[derive(Debug, Clone, Default)]
pub struct OlderCursor {
    /// Gmail's token for the next page of IDs.
    page_token: Option<String>,
    /// IDs from pages already listed that haven't been checked yet.
    pending: VecDeque<String>,
    /// The first page has been listed.
    started: bool,
    /// Gmail has nothing further in this view.
    pub exhausted: bool,
}

/// The accounts a view asks Gmail about: those it covers (`query::covered`)
/// that `gmail_filter` has a filter for. One a search's `account:` terms
/// leave out isn't asked, so it can't fail the request either (no Gmail
/// client is looked up for it).
pub fn accounts_to_ask(
    conn: &Connection,
    filter: &AccountFilter,
    view: &MailView,
) -> Result<Vec<AccountId>> {
    let ids: Vec<AccountId> = match query::covered(conn, filter, view)? {
        AccountFilter::All => accounts::list(conn)?.into_iter().map(|a| a.id).collect(),
        AccountFilter::Only(ids) => ids,
    };
    let mut asked = Vec::new();
    for id in ids {
        let filter = gmail_filter(conn, id, view)?;
        if filter.is_some() {
            asked.push(id);
        }
    }
    Ok(asked)
}

/// The `threads.list` filter for a view in one account, or `None` if the
/// view has nothing to load there (To reply and Waiting, another account's
/// label, or a search that leaves the account out).
pub fn gmail_filter(
    conn: &Connection,
    account: AccountId,
    view: &MailView,
) -> Result<Option<(Option<String>, Option<String>)>> {
    Ok(match view {
        MailView::System { label } => Some((Some(label.gmail_id().to_string()), None)),
        // A user label belongs to one account; look up its Gmail ID there.
        MailView::UserLabel { label_id } => conn
            .query_row(
                "SELECT gmail_label_id FROM labels WHERE id = ?1 AND account_id = ?2",
                rusqlite::params![label_id, account],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|gmail_id| (Some(gmail_id), None)),
        // Without a label, Gmail lists All Mail (no Spam or Trash).
        MailView::AllMail => Some((None, None)),
        // A category of the Inbox pages the Inbox's own walk (the app
        // asks with the Inbox view, so they share a cursor); the app's
        // query sorts what arrives (owner, 2026-11-28, review round 3).
        MailView::InboxCategory { .. } => Some((Some("INBOX".into()), None)),
        // Only recent mail, which the cache already has.
        MailView::ToReply | MailView::Waiting => None,
        MailView::Archive => Some((None, Some("-in:inbox".into()))),
        // Gmail's own search, with the text as typed (its operators, like
        // `from:` or `has:attachment`, work too).
        MailView::Search { text, .. } => gmail_search(conn, account, text)?,
        // A saved search asks Gmail with its text too: what arrives is
        // checked by the cache like the rest, or, for a search only Gmail
        // can answer, joins its hits. Nothing for one deleted meanwhile.
        MailView::SavedSearch { .. } | MailView::SavedSearchDraft { .. } => {
            match crate::db::local_search::view_text(conn, view)? {
                Some(text) => gmail_search(conn, account, &text)?,
                None => None,
            }
        }
    })
}

/// A search's filter in one account: nothing when its `account:` terms
/// leave the account out, else the text without them (Gmail has no such
/// term), and All Mail when nothing else is left.
fn gmail_search(
    conn: &Connection,
    account: AccountId,
    text: &str,
) -> Result<Option<(Option<String>, Option<String>)>> {
    let (accounts, rest) = crate::db::local_search::split_accounts(text);
    if !crate::db::local_search::account_allowed(conn, account, &accounts)? {
        return Ok(None);
    }
    let rest = rest.trim();
    Ok(Some((None, (!rest.is_empty()).then(|| rest.to_string()))))
}

/// Fetches up to `want` threads of `view` that the cache doesn't have yet,
/// continuing from `cursor`. Calls `on_chunk` after each small batch is
/// written so the list can refresh. Returns how many threads were added.
pub async fn load_older(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    view: &MailView,
    want: usize,
    cursor: &mut OlderCursor,
    on_chunk: &(dyn Fn() + Send + Sync),
) -> Result<usize> {
    let filter = gmail_filter(&db.conn(), account, view)?;
    let Some((label, q)) = filter else {
        cursor.exhausted = true;
        return Ok(0);
    };
    let cached = store::thread_ids_for_account(&db.conn(), account)?;
    let saved_text = {
        let conn = db.conn();
        crate::db::local_search::view_text(&conn, view)?
    };
    // Spam and Trash too: a search set to take them in, and a saved search
    // whose text takes them in (`in:trash`, `in:anywhere`), so an older
    // conversation only there isn't left out of what's fetched.
    let with_spam_trash = match (view, &saved_text) {
        (
            MailView::Search {
                with_spam_trash, ..
            },
            _,
        ) => *with_spam_trash,
        (_, Some(text)) => crate::db::local_search::spam_trash_for(text),
        _ => false,
    };
    // What Gmail matched is recorded for a search only Gmail can answer
    // (from the box or saved), under the key its list reads.
    // Keyed by the text without its `account:` terms, as the list reads
    // them; text that is only those terms, or that the cache answers
    // itself (`local_search::parse`), is listed without hits, unless it
    // still needs them (`local_search::records_gmail_hits`).
    let hits_for = |text: &str| {
        let rest = crate::db::local_search::split_accounts(text).1;
        crate::db::local_search::records_gmail_hits(&rest)
            .then(|| crate::db::query::search_key(&rest, with_spam_trash))
    };
    let hit_key = match (view, &saved_text) {
        (MailView::Search { text, .. }, _) | (_, Some(text)) => hits_for(text),
        _ => None,
    };

    let mut wanted: Vec<String> = Vec::new();
    // Matches recorded on conversations already cached, which change what a
    // list or a saved search's count shows without anything fetched.
    let mut hits_on_cached = false;
    while wanted.len() < want {
        if let Some(id) = cursor.pending.pop_front() {
            if !cached.contains(&id) {
                wanted.push(id);
            } else if let Some(key) = &hit_key {
                // Already cached, but maybe matched on what the cache
                // can't search (the body): remember Gmail found it.
                hits_on_cached |= record_hit(&db.conn(), account, key, &id)?;
            }
            continue;
        }
        if cursor.started && cursor.page_token.is_none() {
            cursor.exhausted = true;
            break;
        }
        let page = match gmail
            .search_threads(
                label.as_deref(),
                q.as_deref(),
                with_spam_trash,
                cursor.page_token.as_deref(),
                LIST_PAGE,
            )
            .await
        {
            Ok(page) => page,
            Err(e) => {
                // A stale page token can't be trusted again: start over
                // next time. Cached threads are skipped, so that's cheap,
                // and the IDs picked so far will be found again.
                *cursor = OlderCursor::default();
                if hits_on_cached {
                    on_chunk();
                }
                return Err(e);
            }
        };
        cursor.started = true;
        cursor.page_token = page.next_page_token;
        cursor
            .pending
            .extend(page.threads.into_iter().map(|t| t.id));
    }

    let mut added = 0;
    for (n, chunk) in wanted.chunks(WRITE_CHUNK).enumerate() {
        let threads = match gmail.batch_thread_metadata(chunk).await {
            Ok(threads) => threads,
            Err(e) => {
                // Put back what wasn't fetched, so the next load retries it.
                for id in wanted[n * WRITE_CHUNK..].iter().rev() {
                    cursor.pending.push_front(id.clone());
                }
                cursor.exhausted = false;
                // Matches already recorded still change what shows.
                if n == 0 && hits_on_cached {
                    on_chunk();
                }
                return Err(e);
            }
        };
        {
            let mut conn = db.conn();
            // Gone since it was listed: nothing to add.
            for thread in threads.iter().flatten() {
                store::upsert_thread(&mut conn, account, &parse::thread_to_incoming(thread))?;
                if let Some(key) = &hit_key {
                    record_hit(&conn, account, key, &thread.id)?;
                }
                added += 1;
            }
        }
        on_chunk();
    }
    if hits_on_cached && wanted.is_empty() {
        on_chunk();
    }
    // Everything listed was checked and there are no more pages.
    if cursor.pending.is_empty() && cursor.started && cursor.page_token.is_none() {
        cursor.exhausted = true;
    }
    Ok(added)
}

/// Notes that Gmail's search for `key` matched this thread (by Gmail ID).
/// Whether that's new (it wasn't noted already).
fn record_hit(
    conn: &Connection,
    account: AccountId,
    key: &str,
    gmail_thread_id: &str,
) -> Result<bool> {
    let added = conn.execute(
        "INSERT OR IGNORE INTO search_hits (account_id, query, thread_id)
         SELECT ?1, ?2, id FROM threads WHERE account_id = ?1 AND gmail_thread_id = ?3",
        rusqlite::params![account, key, gmail_thread_id],
    )?;
    Ok(added > 0)
}
