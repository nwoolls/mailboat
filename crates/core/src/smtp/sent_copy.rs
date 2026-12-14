//! The copy in Gmail's Sent of a message sent through the person's own
//! server. It is the message as sent, Bcc included (only the sender sees
//! this copy), put in with `messages.insert` and the `SENT` label, in the
//! conversation it answers.
//!
//! The email has already gone when this runs, so nothing here may fail
//! the send. A copy Gmail couldn't take is kept in the database and tried
//! again after each sync of its account, until it's in.

use rusqlite::{params, OptionalExtension};

use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::MessageRef;
use crate::gmail::GmailClient;
use crate::model::AccountId;

/// After this many failed tries a copy is given up (a message Gmail
/// refuses outright would otherwise be tried forever).
pub const MAX_ATTEMPTS: i64 = 50;

/// How long a copy kept while its first try is under way is left alone by
/// [`retry`] (which would otherwise put it in twice). One still at its
/// first try after this was cut off, by the app quitting say, and is tried
/// again.
const FIRST_TRY_MS: i64 = 10 * 60 * 1000;

/// Puts the copy in Sent, or keeps it for later when Gmail can't take it
/// now. It is kept before Gmail is asked, so quitting halfway doesn't lose
/// it. Returns where Gmail put it, if it did.
pub async fn copy_or_keep(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    raw: &[u8],
    thread: Option<&str>,
) -> Option<MessageRef> {
    // Kept even if this write fails: the email has gone either way.
    let kept = {
        let conn = db.conn();
        let written = conn.execute(
            "INSERT INTO smtp_sent_copies (account_id, raw, gmail_thread_id, attempts, created_at)
             VALUES (?1, ?2, ?3, 0, ?4)",
            params![account, raw, thread, now_millis()],
        );
        written.ok().map(|_| conn.last_insert_rowid())
    };
    let copied = insert(gmail, raw, thread).await;
    if let Some(id) = kept {
        let sql = if copied.is_ok() {
            "DELETE FROM smtp_sent_copies WHERE id = ?1"
        } else {
            "UPDATE smtp_sent_copies SET attempts = 1 WHERE id = ?1"
        };
        let conn = db.conn();
        let _ = conn.execute(sql, [id]);
    }
    copied.ok()
}

/// One copy into Sent. A conversation Gmail no longer has (deleted since)
/// is refused; the copy then goes in on its own.
async fn insert(gmail: &GmailClient, raw: &[u8], thread: Option<&str>) -> Result<MessageRef> {
    match gmail.insert_message(raw, thread, &["SENT"]).await {
        Err(CoreError::NotFound(_) | CoreError::Api { status: 400, .. }) if thread.is_some() => {
            gmail.insert_message(raw, None, &["SENT"]).await
        }
        other => other,
    }
}

/// Whether Gmail refused this copy itself, rather than being out of reach
/// or busy: the others can still go in.
fn refused_this_one(e: &CoreError) -> bool {
    matches!(e, CoreError::NotFound(_))
        || matches!(e, CoreError::Api { status, .. } if (400..500).contains(status) && *status != 429)
}

/// What a retry did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Retried {
    pub copied: usize,
    pub given_up: usize,
    pub left: usize,
}

/// Tries the account's kept copies again, oldest first. A copy Gmail
/// refused is counted and passed over; any other failure (Gmail out of
/// reach, busy, or the sign-in ended) stops the retry until the next
/// sync. A copy that has failed `MAX_ATTEMPTS` times is dropped.
pub async fn retry(db: &Db, gmail: &GmailClient, account: AccountId) -> Result<Retried> {
    let given_up = db.conn().execute(
        "DELETE FROM smtp_sent_copies WHERE account_id = ?1 AND attempts >= ?2",
        params![account, MAX_ATTEMPTS],
    )?;
    let first_try_cutoff = now_millis() - FIRST_TRY_MS;
    // Only the IDs: each message, which can be large, is read when its
    // turn comes, so the queue is never all in memory at once.
    let kept: Vec<i64> = {
        let conn = db.conn();
        let mut stmt = conn.prepare(
            "SELECT id FROM smtp_sent_copies
             WHERE account_id = ?1 AND (attempts > 0 OR created_at < ?2) ORDER BY id",
        )?;
        let rows = stmt
            .query_map(params![account, first_try_cutoff], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut out = Retried {
        given_up,
        ..Retried::default()
    };
    for id in kept {
        let copy: Option<(Vec<u8>, Option<String>)> = {
            let conn = db.conn();
            conn.query_row(
                "SELECT raw, gmail_thread_id FROM smtp_sent_copies WHERE id = ?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
        };
        // Gone since the list was read (put in by the send that kept it).
        let Some((raw, thread)) = copy else {
            continue;
        };
        let result = insert(gmail, &raw, thread.as_deref()).await;
        match result {
            Ok(_) => {
                db.conn()
                    .execute("DELETE FROM smtp_sent_copies WHERE id = ?1", [id])?;
                out.copied += 1;
            }
            Err(e) => {
                db.conn().execute(
                    "UPDATE smtp_sent_copies SET attempts = attempts + 1 WHERE id = ?1",
                    [id],
                )?;
                if !refused_this_one(&e) {
                    break;
                }
            }
        }
    }
    // What this retry could have put in and is still waiting, counted
    // after the pass: a copy put in by its own send meanwhile isn't left,
    // nor is one still at its first try.
    let left: i64 = db.conn().query_row(
        "SELECT COUNT(*) FROM smtp_sent_copies
         WHERE account_id = ?1 AND (attempts > 0 OR created_at < ?2)",
        params![account, first_try_cutoff],
        |r| r.get(0),
    )?;
    out.left = usize::try_from(left).unwrap_or(0);
    Ok(out)
}
