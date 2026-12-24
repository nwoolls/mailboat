//! Messages being written, kept on this computer while they can't be saved
//! to Gmail because this copy of the app must be updated first
//! (`CoreError::ClientRetired`). The window opens them again at the next
//! start and saves them to Gmail, and each goes from here once it's saved,
//! sent or discarded. What a message is belongs to the window (its `Draft`),
//! so it's stored as the window's JSON, unread here.
//!
//! The rows a message refers to (its Gmail draft, the email it answers, the
//! files it carries along) can go meanwhile. Their IDs are never given to
//! others (`schema::MIGRATION_V26`, `V44`), so the ones still there are the
//! same, and the rest are left out when it's read back.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::Result;
use crate::model::{AccountId, AttachmentId, DraftId, KeptDraftId, MessageId};

/// A message kept on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KeptDraft {
    pub id: KeptDraftId,
    /// The window's JSON, as it was given.
    pub draft: String,
    /// What it refers to that's still there.
    pub refs: DraftRefs,
}

/// The rows a message refers to.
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

/// The refs whose rows are still there.
fn still_there(conn: &Connection, refs: DraftRefs) -> Result<DraftRefs> {
    let there = |table: &str, id: i64| -> rusqlite::Result<bool> {
        conn.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE id = ?1)"),
            [id],
            |r| r.get(0),
        )
    };
    let message = |id: Option<MessageId>| -> rusqlite::Result<Option<MessageId>> {
        Ok(match id {
            Some(m) if there("messages", m.0)? => Some(m),
            _ => None,
        })
    };
    let mut parts = Vec::with_capacity(refs.parts.len());
    for id in refs.parts {
        if there("attachments", id.0)? {
            parts.push(id);
        }
    }
    Ok(DraftRefs {
        saved: match refs.saved {
            Some(d) if there("drafts", d.0)? => Some(d),
            _ => None,
        },
        resumed_from: message(refs.resumed_from)?,
        replying_to: message(refs.replying_to)?,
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
    let refs = serde_json::to_string(refs)?;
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
                refs: still_there(conn, serde_json::from_str(&refs).unwrap_or_default())?,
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

    #[test]
    fn what_a_message_refers_to_is_left_out_once_gone() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let conn = db.conn();
        conn.execute_batch(
            "INSERT INTO threads (id, account_id, gmail_thread_id) VALUES (1, 1, 't');
             INSERT INTO messages (id, account_id, thread_id, gmail_message_id, internal_date)
             VALUES (1, 1, 1, 'm1', 0), (2, 1, 1, 'm2', 0);
             INSERT INTO attachments (id, account_id, message_id, part_id, filename, mime_type)
             VALUES (1, 1, 1, '1', 'a.pdf', 'application/pdf'),
                    (2, 1, 2, '1', 'b.pdf', 'application/pdf');
             INSERT INTO drafts (id, account_id, gmail_draft_id, updated_at)
             VALUES (1, 1, 'd', 0);",
        )
        .unwrap();
        assert_eq!(a, AccountId(1));
        let refs = DraftRefs {
            saved: Some(DraftId(1)),
            resumed_from: Some(MessageId(2)),
            replying_to: Some(MessageId(1)),
            parts: vec![AttachmentId(1), AttachmentId(2)],
        };
        save(&conn, None, a, "x", &refs).unwrap();
        assert_eq!(list(&conn).unwrap()[0].refs, refs);
        conn.execute_batch("DELETE FROM messages WHERE id = 1; DELETE FROM drafts;")
            .unwrap();
        assert_eq!(
            list(&conn).unwrap()[0].refs,
            DraftRefs {
                saved: None,
                replying_to: None,
                parts: vec![AttachmentId(2)],
                ..refs
            }
        );
    }
}
