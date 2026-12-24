//! Messages being written, kept on this computer while they can't be saved
//! to Gmail because this copy of the app must be updated first
//! (`CoreError::ClientRetired`). The window opens them again at the next
//! start and saves them to Gmail, and each goes from here once it's saved,
//! sent or discarded. What a message is belongs to the window (its `Draft`),
//! so it's stored as the window's JSON, unread here.
//!
//! The rows a message refers to (its Gmail draft, the email it answers, the
//! files it carries along) can go meanwhile, and SQLite gives a gone row's
//! ID to the next one made. So they're written down by Gmail's own IDs and
//! looked up again when the message is read back; one that's gone is left out.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::Result;
use crate::model::{AccountId, AttachmentId, DraftId, KeptDraftId, MessageId, ThreadId};

/// A message kept on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KeptDraft {
    pub id: KeptDraftId,
    /// The window's JSON, as it was given. The rows it names are only
    /// good through `refs`.
    pub draft: String,
    pub refs: FoundRefs,
}

/// The rows a message refers to, as the window has them.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DraftRefs {
    /// The Gmail draft it's saved as.
    pub saved: Option<DraftId>,
    /// The draft message it was reopened from.
    pub resumed_from: Option<MessageId>,
    pub replying_to: Option<MessageId>,
    /// Files and images it carries along from received mail.
    pub parts: Vec<AttachmentId>,
}

/// Where those rows are now; `None`, or not in `parts`, once gone.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundRefs {
    pub saved: Option<DraftId>,
    pub resumed_from: Option<MessageId>,
    pub replying_to: Option<MessageId>,
    /// The conversation of `replying_to`, else of `resumed_from`.
    pub thread: Option<ThreadId>,
    pub parts: Vec<FoundPart>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FoundPart {
    /// Its ID in the kept JSON.
    pub was: AttachmentId,
    pub now: AttachmentId,
}

/// `DraftRefs` by Gmail's own IDs, each with its account.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct GmailRefs {
    saved: Option<(AccountId, String)>,
    resumed_from: Option<(AccountId, String)>,
    replying_to: Option<(AccountId, String)>,
    /// The ID it had here, its account, message and part.
    parts: Vec<(AttachmentId, AccountId, String, String)>,
}

fn gmail_refs(conn: &Connection, refs: &DraftRefs) -> Result<GmailRefs> {
    let message = |id: Option<MessageId>| {
        conn.query_row(
            "SELECT account_id, gmail_message_id FROM messages WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
    };
    let mut parts = Vec::with_capacity(refs.parts.len());
    for &id in &refs.parts {
        let part = conn
            .query_row(
                "SELECT a.account_id, m.gmail_message_id, a.part_id
                 FROM attachments a JOIN messages m ON m.id = a.message_id
                 WHERE a.id = ?1",
                [id],
                |r| Ok((id, r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        parts.extend(part);
    }
    Ok(GmailRefs {
        saved: conn
            .query_row(
                "SELECT account_id, gmail_draft_id FROM drafts WHERE id = ?1",
                [refs.saved],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?,
        resumed_from: message(refs.resumed_from)?,
        replying_to: message(refs.replying_to)?,
        parts,
    })
}

fn find_refs(conn: &Connection, refs: GmailRefs) -> Result<FoundRefs> {
    let message = |found: Option<(AccountId, String)>| -> Result<Option<(MessageId, ThreadId)>> {
        let Some((account, gmail_id)) = found else {
            return Ok(None);
        };
        Ok(conn
            .query_row(
                "SELECT id, thread_id FROM messages
                 WHERE account_id = ?1 AND gmail_message_id = ?2",
                params![account, gmail_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    };
    let resumed_from = message(refs.resumed_from)?;
    let replying_to = message(refs.replying_to)?;
    let saved = match refs.saved {
        Some((account, gmail_id)) => conn
            .query_row(
                "SELECT id FROM drafts WHERE account_id = ?1 AND gmail_draft_id = ?2",
                params![account, gmail_id],
                |r| r.get(0),
            )
            .optional()?,
        None => None,
    };
    let mut parts = Vec::with_capacity(refs.parts.len());
    for (was, account, message, part) in refs.parts {
        let now = conn
            .query_row(
                "SELECT a.id FROM attachments a JOIN messages m ON m.id = a.message_id
                 WHERE a.account_id = ?1 AND m.gmail_message_id = ?2 AND a.part_id = ?3",
                params![account, message, part],
                |r| r.get(0),
            )
            .optional()?;
        parts.extend(now.map(|now| FoundPart { was, now }));
    }
    Ok(FoundRefs {
        saved,
        resumed_from: resumed_from.map(|(id, _)| id),
        replying_to: replying_to.map(|(id, _)| id),
        thread: replying_to.or(resumed_from).map(|(_, thread)| thread),
        parts,
    })
}

/// Keeps a message, in place of its earlier copy (`id`) if that's still
/// here, and returns where it is now.
pub fn save(
    conn: &Connection,
    id: Option<KeptDraftId>,
    account: AccountId,
    draft: &str,
    refs: &DraftRefs,
) -> Result<KeptDraftId> {
    let refs = serde_json::to_string(&gmail_refs(conn, refs)?)?;
    let replaced = conn
        .query_row(
            "UPDATE kept_drafts SET account_id = ?2, draft_json = ?3, refs_json = ?4
             WHERE id = ?1 RETURNING id",
            params![id, account, draft, refs],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = replaced {
        return Ok(id);
    }
    Ok(conn.query_row(
        "INSERT INTO kept_drafts (account_id, draft_json, refs_json)
         VALUES (?1, ?2, ?3) RETURNING id",
        params![account, draft, refs],
        |r| r.get(0),
    )?)
}

/// Every message kept, oldest first.
pub fn list(conn: &Connection) -> Result<Vec<KeptDraft>> {
    let mut stmt = conn.prepare("SELECT id, draft_json, refs_json FROM kept_drafts ORDER BY id")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(id, draft, refs)| {
            Ok(KeptDraft {
                id,
                draft,
                refs: find_refs(conn, serde_json::from_str(&refs).unwrap_or_default())?,
            })
        })
        .collect()
}

/// Gmail has it, or it was sent or discarded. One already gone is fine.
pub fn delete(conn: &Connection, id: KeptDraftId) -> Result<()> {
    conn.execute("DELETE FROM kept_drafts WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{accounts, Db};

    fn account(db: &Db, sub: &str) -> AccountId {
        accounts::upsert(
            &db.conn(),
            &accounts::NewAccount {
                google_sub: sub,
                email: &format!("{sub}@x.example"),
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn a_kept_message_is_replaced_in_place_and_goes_once_deleted() {
        let db = Db::open_in_memory().unwrap();
        let (a, b) = (account(&db, "a"), account(&db, "b"));
        let conn = db.conn();
        let first = save(&conn, None, a, "one", &DraftRefs::default()).unwrap();
        let second = save(&conn, None, a, "two", &DraftRefs::default()).unwrap();
        // Written on, and moved to another account's address.
        assert_eq!(
            save(&conn, Some(first), b, "one more", &DraftRefs::default()).unwrap(),
            first
        );
        let kept = |conn: &Connection| -> Vec<String> {
            list(conn).unwrap().into_iter().map(|k| k.draft).collect()
        };
        assert_eq!(kept(&conn), ["one more", "two"]);
        delete(&conn, second).unwrap();
        delete(&conn, second).unwrap();
        assert_eq!(kept(&conn), ["one more"]);
        // Its earlier copy is gone: kept anew rather than lost.
        let again = save(&conn, Some(second), a, "two", &DraftRefs::default()).unwrap();
        assert_ne!(again, second);
        assert_eq!(kept(&conn), ["one more", "two"]);
    }

    #[test]
    fn kept_messages_go_with_their_account() {
        let db = Db::open_in_memory().unwrap();
        let (a, b) = (account(&db, "a"), account(&db, "b"));
        let conn = db.conn();
        save(&conn, None, a, "a's", &DraftRefs::default()).unwrap();
        save(&conn, None, b, "b's", &DraftRefs::default()).unwrap();
        accounts::remove(&conn, a).unwrap();
        let left = list(&conn).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].draft, "b's");
    }

    /// SQLite gives a gone draft's or file's ID to the next one made: a kept
    /// message must not come back holding another account's.
    #[test]
    fn what_a_message_refers_to_is_found_by_gmails_ids() {
        let db = Db::open_in_memory().unwrap();
        let (a, b) = (account(&db, "a"), account(&db, "b"));
        let conn = db.conn();
        // Emails and conversations never take a used ID (`row_ids`).
        let next = std::cell::Cell::new(0_i64);
        let mail = |account: AccountId, name: &str| -> DraftRefs {
            next.set(next.get() + 1);
            let id = |sql: &str, args: &[&dyn rusqlite::ToSql]| -> i64 {
                conn.query_row(sql, args, |r| r.get(0)).unwrap()
            };
            let thread = id(
                "INSERT INTO threads (id, account_id, gmail_thread_id) VALUES (?1, ?2, ?3)
                 RETURNING id",
                &[&next.get(), &account, &name],
            );
            let message = id(
                "INSERT INTO messages (id, account_id, thread_id, gmail_message_id, internal_date)
                 VALUES (?1, ?2, ?3, ?4, 0) RETURNING id",
                &[&next.get(), &account, &thread, &name],
            );
            let part = id(
                "INSERT INTO attachments (account_id, message_id, part_id, filename, mime_type)
                 VALUES (?1, ?2, '1', 'plan.pdf', 'application/pdf') RETURNING id",
                &[&account, &message],
            );
            let draft = id(
                "INSERT INTO drafts (account_id, gmail_draft_id, updated_at)
                 VALUES (?1, ?2, 0) RETURNING id",
                &[&account, &name],
            );
            DraftRefs {
                saved: Some(DraftId(draft)),
                resumed_from: None,
                replying_to: Some(MessageId(message)),
                parts: vec![AttachmentId(part)],
            }
        };
        let clear = || {
            conn.execute_batch("DELETE FROM drafts; DELETE FROM threads; DELETE FROM messages;")
                .unwrap();
        };
        let was = mail(a, "launch");
        save(&conn, None, a, "x", &was).unwrap();
        let found = list(&conn).unwrap().remove(0).refs;
        assert_eq!(
            (found.saved, found.replying_to),
            (was.saved, was.replying_to)
        );
        assert!(found.thread.is_some());
        assert_eq!(found.parts[0].now, was.parts[0]);

        // Its rows go, and another account's take the same IDs.
        clear();
        let other = mail(b, "other");
        assert_eq!((other.saved, &other.parts), (was.saved, &was.parts));
        assert_eq!(list(&conn).unwrap()[0].refs, FoundRefs::default());

        // Back under new IDs: found there.
        let now = mail(a, "launch");
        assert_ne!(now, was);
        let found = list(&conn).unwrap().remove(0).refs;
        assert_eq!(
            (found.saved, found.replying_to),
            (now.saved, now.replying_to)
        );
        assert_eq!(
            found.parts,
            [FoundPart {
                was: was.parts[0],
                now: now.parts[0]
            }]
        );
    }
}
