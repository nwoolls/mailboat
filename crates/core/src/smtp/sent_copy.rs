//! The copy in Gmail's Sent of a message sent through the person's own
//! server. It is the message as sent, Bcc included (only the sender sees
//! this copy), put in with `messages.insert` and the `SENT` label, in the
//! conversation it answers.
//!
//! The email has already gone when this runs, so nothing here may fail
//! the send. A copy Gmail couldn't take is kept in the database and tried
//! again after each sync of its account, until it's in.

use rusqlite::params;

use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::MessageRef;
use crate::gmail::GmailClient;
use crate::model::AccountId;

/// After this many failed tries a copy is given up (a message Gmail
/// refuses outright would otherwise be tried forever).
pub const MAX_ATTEMPTS: i64 = 50;

/// Puts the copy in Sent, or keeps it for later when Gmail can't take it
/// now. Returns where Gmail put it, if it did.
pub async fn copy_or_keep(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    raw: &[u8],
    thread: Option<&str>,
) -> Option<MessageRef> {
    match insert(gmail, raw, thread).await {
        Ok(copied) => Some(copied),
        Err(_) => {
            // Kept even if this write fails: the email has gone either way.
            let _ = db.conn().execute(
                "INSERT INTO smtp_sent_copies (account_id, raw, gmail_thread_id, attempts, created_at)
                 VALUES (?1, ?2, ?3, 1, ?4)",
                params![account, raw, thread, now_millis()],
            );
            None
        }
    }
}

/// One copy into Sent. A conversation Gmail no longer has (deleted since)
/// is refused; the copy then goes in on its own.
async fn insert(gmail: &GmailClient, raw: &[u8], thread: Option<&str>) -> Result<MessageRef> {
    match gmail.insert_message(raw, thread, &["SENT"]).await {
        Err(CoreError::Api {
            status: 400 | 404, ..
        }) if thread.is_some() => gmail.insert_message(raw, None, &["SENT"]).await,
        other => other,
    }
}

/// What a retry did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Retried {
    pub copied: usize,
    pub given_up: usize,
    pub left: usize,
}

/// Tries the account's kept copies again, oldest first, stopping at the
/// first that fails (Gmail is likely still unreachable). A copy that has
/// failed `MAX_ATTEMPTS` times is dropped.
pub async fn retry(db: &Db, gmail: &GmailClient, account: AccountId) -> Result<Retried> {
    let given_up = db.conn().execute(
        "DELETE FROM smtp_sent_copies WHERE account_id = ?1 AND attempts >= ?2",
        params![account, MAX_ATTEMPTS],
    )?;
    let kept: Vec<(i64, Vec<u8>, Option<String>)> = {
        let conn = db.conn();
        let mut stmt = conn.prepare(
            "SELECT id, raw, gmail_thread_id FROM smtp_sent_copies
             WHERE account_id = ?1 ORDER BY id",
        )?;
        let rows = stmt
            .query_map([account], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        rows
    };
    let mut out = Retried {
        given_up,
        ..Retried::default()
    };
    let total = kept.len();
    for (id, raw, thread) in kept {
        let result = insert(gmail, &raw, thread.as_deref()).await;
        if result.is_ok() {
            db.conn()
                .execute("DELETE FROM smtp_sent_copies WHERE id = ?1", [id])?;
            out.copied += 1;
        } else {
            db.conn().execute(
                "UPDATE smtp_sent_copies SET attempts = attempts + 1 WHERE id = ?1",
                [id],
            )?;
            break;
        }
    }
    out.left = total - out.copied;
    Ok(out)
}
