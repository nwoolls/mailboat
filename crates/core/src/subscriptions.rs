//! The Subscriptions view: the mailing lists that sent mail in the last
//! 30 days, busiest first, each with a way to leave it (owner, 2026-12-17:
//! mockup A, named "Subscriptions").
//!
//! A list is what `unsubscribe` can leave: mail whose list headers a
//! signature Gmail checked covers, grouped by the list's key (its
//! `List-Id`, else the sender's address) per account, so a list that
//! writes to two accounts is two rows. Spam and Trash never count, nor
//! your own Sent and Drafts. A list left from this computer drops out.
//!
//! Mail cached before sync kept the list headers has none to read, so the
//! view first asks Gmail for them (`fill`): once, for the last 30 days,
//! headers only, in batches paced like sync.

use std::collections::HashMap;

use rusqlite::{params_from_iter, types::Value, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::query::in_all_accounts;
use crate::db::{placeholders, Db};
use crate::error::Result;
use crate::gmail::GmailClient;
use crate::model::{AccountFilter, AccountId, MessageId};
use crate::unsubscribe::{left_at, ListHeaders, UnsubscribeKind, HEADERS};

/// How far back the view looks.
pub const DAYS: i64 = 30;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// How many emails `fill` asks Gmail about between progress reports.
const FILL_CHUNK: usize = 25;

/// Mail that isn't a list's: never counted, never asked about.
const LEFT_OUT: &str =
    "NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
     WHERE ml.message_id = m.id AND l.gmail_label_id IN ('SPAM', 'TRASH', 'SENT', 'DRAFT'))";

/// One mailing list in one account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Subscription {
    pub account_id: AccountId,
    /// What the list is remembered by (its `List-Id`, else the sender's
    /// address): with the account, the row's identity.
    pub key: String,
    /// The newest email's sender name, else its address.
    pub name: String,
    /// The newest email's sender address.
    pub address: String,
    /// Emails in the last 30 days.
    pub count: u32,
    /// How the newest email offers to leave.
    pub kind: UnsubscribeKind,
    /// The newest email, which unsubscribing goes through.
    pub message_id: MessageId,
}

/// How far `fill` has got in one account: emails asked about of those to
/// ask. Done when `done` reaches `total`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FillProgress {
    pub account_id: AccountId,
    pub done: u32,
    pub total: u32,
    /// It stopped on an error (the last report): the emails left stay
    /// unknown, to ask again the next time the view opens.
    pub failed: bool,
}

/// The lists in `accounts` with mail since `now` minus 30 days, busiest
/// first (then by name).
pub fn list(conn: &Connection, accounts: &AccountFilter, now: i64) -> Result<Vec<Subscription>> {
    let mut values = vec![Value::Integer(now - DAYS * DAY_MS)];
    let filter = match &in_all_accounts(conn, accounts)? {
        AccountFilter::All => String::new(),
        AccountFilter::Only(ids) if ids.is_empty() => return Ok(vec![]),
        AccountFilter::Only(ids) => {
            values.extend(ids.iter().map(|id| Value::Integer(id.0)));
            format!("AND m.account_id IN ({})", placeholders(ids.len()))
        }
    };
    let sql = format!(
        "SELECT m.id, m.account_id, m.from_name, m.from_email, m.list_json
         FROM messages m
         WHERE m.internal_date >= ?1 AND json_extract(m.list_json, '$.signed') = 1
           {filter} AND {LEFT_OUT}
         ORDER BY m.internal_date DESC, m.id DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params_from_iter(values), |r| {
            Ok((
                r.get::<_, MessageId>(0)?,
                r.get::<_, AccountId>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);

    // Newest first, so the first email of each list names it.
    let mut lists: Vec<Subscription> = Vec::new();
    let mut seen: HashMap<(AccountId, String), usize> = HashMap::new();
    for (id, account, from_name, from_email, json) in rows {
        let headers: ListHeaders = serde_json::from_str(&json).unwrap_or_default();
        let Some(kind) = headers.kind() else {
            continue;
        };
        let key = headers.key(&from_email);
        if let Some(&at) = seen.get(&(account, key.clone())) {
            lists[at].count += 1;
            continue;
        }
        seen.insert((account, key.clone()), lists.len());
        let address = from_email.trim().to_string();
        lists.push(Subscription {
            account_id: account,
            key,
            name: from_name
                .map(|n| n.trim().to_string())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| address.clone()),
            address,
            count: 1,
            kind,
            message_id: id,
        });
    }
    let mut kept = Vec::with_capacity(lists.len());
    for s in lists {
        // Bound first: never take the lock's answer in an `if` header.
        let left = left_at(conn, s.account_id, &s.key)?;
        if left.is_none() {
            kept.push(s);
        }
    }
    kept.sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.account_id.0.cmp(&b.account_id.0))
    });
    Ok(kept)
}

/// The account's emails from the last 30 days whose list headers aren't
/// known yet (cached before sync kept them), newest first: Gmail IDs.
pub fn unknown(conn: &Connection, account: AccountId, now: i64) -> Result<Vec<String>> {
    let sql = format!(
        "SELECT m.gmail_message_id FROM messages m
         WHERE m.account_id = ?1 AND m.list_json IS NULL AND m.internal_date >= ?2
           AND {LEFT_OUT}
         ORDER BY m.internal_date DESC, m.id DESC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let ids = stmt
        .query_map(rusqlite::params![account, now - DAYS * DAY_MS], |r| {
            r.get(0)
        })?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

/// Asks Gmail for the list headers of `ids` (from `unknown`) and keeps
/// them, `FILL_CHUNK` at a time, calling `progress` with how many are done
/// after each. An email with no list headers is kept as such, so it isn't
/// asked again; one Gmail no longer has is too (sync removes it). One
/// whose answer has no payload at all stays unknown. It stops (with
/// `Ok`) once the account is removed or off, before asking about another chunk.
pub async fn fill(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    ids: &[String],
    mut progress: impl FnMut(usize),
) -> Result<()> {
    let mut done = 0;
    for chunk in ids.chunks(FILL_CHUNK) {
        // Removing an account, or turning it off, doesn't wait for this: it
        // stops here.
        let present = in_use(&db.conn(), account)?;
        if !present {
            return Ok(());
        }
        let answers = gmail.batch_message_headers(chunk, &HEADERS).await?;
        let found: Vec<(&String, String)> = chunk
            .iter()
            .zip(answers)
            .filter_map(|(id, answer)| {
                let headers = match answer {
                    Some(message) => ListHeaders::from_part(message.payload.as_ref()?),
                    None => ListHeaders::default(),
                };
                Some((id, serde_json::to_string(&headers).ok()?))
            })
            .collect();
        {
            let mut conn = db.conn();
            let tx = conn.transaction()?;
            for (id, json) in &found {
                // Only if still unknown: a sync meanwhile knows better.
                tx.execute(
                    "UPDATE messages SET list_json = ?3
                     WHERE account_id = ?1 AND gmail_message_id = ?2 AND list_json IS NULL",
                    rusqlite::params![account, id, json],
                )?;
            }
            tx.commit()?;
        }
        done += chunk.len();
        progress(done);
    }
    Ok(())
}

fn in_use(conn: &Connection, account: AccountId) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM accounts WHERE id = ?1 AND active)",
        [account],
        |r| r.get(0),
    )?)
}
