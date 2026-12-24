//! Messages being written, kept on this computer while they can't be saved
//! to Gmail because this copy of the app must be updated first
//! (`CoreError::ClientRetired`). The window opens them again at the next
//! start and saves them to Gmail, and each goes from here once it's saved,
//! sent or discarded. What a message is belongs to the window (its `Draft`),
//! so it's stored as the window's JSON, unread here.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::Result;
use crate::model::{AccountId, KeptDraftId};

/// A message kept on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KeptDraft {
    pub id: KeptDraftId,
    /// The window's JSON, as it was given.
    pub draft: String,
}

/// Keeps a message, in place of its earlier copy (`id`) if that's still
/// here, and returns where it is now.
pub fn save(
    conn: &Connection,
    id: Option<KeptDraftId>,
    account: AccountId,
    draft: &str,
) -> Result<KeptDraftId> {
    let replaced = conn
        .query_row(
            "UPDATE kept_drafts SET account_id = ?2, draft_json = ?3 WHERE id = ?1 RETURNING id",
            params![id, account, draft],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = replaced {
        return Ok(id);
    }
    Ok(conn.query_row(
        "INSERT INTO kept_drafts (account_id, draft_json) VALUES (?1, ?2) RETURNING id",
        params![account, draft],
        |r| r.get(0),
    )?)
}

/// Every message kept, oldest first.
pub fn list(conn: &Connection) -> Result<Vec<KeptDraft>> {
    let mut stmt = conn.prepare("SELECT id, draft_json FROM kept_drafts ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(KeptDraft {
            id: r.get(0)?,
            draft: r.get(1)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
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
        let first = save(&conn, None, a, "one").unwrap();
        let second = save(&conn, None, a, "two").unwrap();
        // Written on, and moved to another account's address.
        assert_eq!(save(&conn, Some(first), b, "one more").unwrap(), first);
        let kept = |conn: &Connection| -> Vec<String> {
            list(conn).unwrap().into_iter().map(|k| k.draft).collect()
        };
        assert_eq!(kept(&conn), ["one more", "two"]);
        delete(&conn, second).unwrap();
        delete(&conn, second).unwrap();
        assert_eq!(kept(&conn), ["one more"]);
        // Its earlier copy is gone: kept anew rather than lost.
        let again = save(&conn, Some(second), a, "two").unwrap();
        assert_ne!(again, second);
        assert_eq!(kept(&conn), ["one more", "two"]);
    }

    #[test]
    fn kept_messages_go_with_their_account() {
        let db = Db::open_in_memory().unwrap();
        let (a, b) = (account(&db, "a"), account(&db, "b"));
        let conn = db.conn();
        save(&conn, None, a, "a's").unwrap();
        save(&conn, None, b, "b's").unwrap();
        accounts::remove(&conn, a).unwrap();
        let left = list(&conn).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].draft, "b's");
    }
}
