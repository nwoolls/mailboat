//! Saved translations, one per email (the latest asked for: of a selection
//! or of the whole email), so the card above it shows again after the app
//! restarts. Message IDs are surrogate IDs, and rows carry the email's
//! account. The text translated isn't kept, since nothing shows it.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::now_millis;
use crate::error::Result;
use crate::model::MessageId;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedTranslation {
    pub text: String,
    /// The language it was in ("fr"), when known.
    pub source: Option<String>,
    /// Who translated it, as the card names them ("Apple Translation").
    pub by: String,
}

/// The email's saved translation, if any.
pub fn get(conn: &Connection, message: MessageId) -> Result<Option<SavedTranslation>> {
    Ok(conn
        .query_row(
            "SELECT text, source, by_name FROM ai_translations WHERE message_id = ?1",
            [message],
            |r| {
                Ok(SavedTranslation {
                    text: r.get(0)?,
                    source: r.get(1)?,
                    by: r.get(2)?,
                })
            },
        )
        .optional()?)
}

/// Saves the email's translation in place of the one before. Does nothing
/// for an email no longer in the cache.
pub fn store(conn: &Connection, message: MessageId, t: &SavedTranslation) -> Result<()> {
    conn.execute(
        "INSERT INTO ai_translations (account_id, message_id, text, source, by_name, created_at)
         SELECT account_id, id, ?2, ?3, ?4, ?5 FROM messages WHERE id = ?1
         ON CONFLICT (account_id, message_id) DO UPDATE SET
           text = excluded.text, source = excluded.source, by_name = excluded.by_name,
           created_at = excluded.created_at",
        params![message, t.text, t.source, t.by, now_millis()],
    )?;
    Ok(())
}

/// Forgets the email's translation (its card was closed).
pub fn forget(conn: &Connection, message: MessageId) -> Result<()> {
    conn.execute(
        "DELETE FROM ai_translations WHERE message_id = ?1",
        [message],
    )?;
    Ok(())
}

/// Forgets every saved translation (with the summaries: Settings → AI).
pub fn clear(conn: &Connection) -> Result<()> {
    conn.execute("DELETE FROM ai_translations", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::store::{self, IncomingMessage, IncomingThread};
    use crate::db::{accounts, Db};
    use crate::model::{AccountId, ThreadId};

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

    /// Stores conversation "t1" with one email, "m1" (the same Gmail IDs in
    /// every account), and gives back the email's surrogate ID.
    fn email(db: &Db, account: AccountId) -> (ThreadId, MessageId) {
        let thread = store::upsert_thread(
            &mut db.conn(),
            account,
            &IncomingThread {
                gmail_thread_id: "t1".into(),
                messages: vec![IncomingMessage {
                    gmail_message_id: "m1".into(),
                    internal_date: 1_000,
                    ..Default::default()
                }],
            },
        )
        .unwrap();
        let id = db
            .conn()
            .query_row(
                "SELECT id FROM messages WHERE thread_id = ?1",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        (thread, id)
    }

    fn saved(text: &str) -> SavedTranslation {
        SavedTranslation {
            text: text.into(),
            source: Some("fr".into()),
            by: "Apple Translation".into(),
        }
    }

    #[test]
    fn keeps_the_latest_translation_per_email_until_forgotten() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let (_, m) = email(&db, a);
        assert_eq!(get(&db.conn(), m).unwrap(), None);

        store(&db.conn(), m, &saved("See you on Friday")).unwrap();
        store(&db.conn(), m, &saved("See you on Saturday")).unwrap();
        assert_eq!(
            get(&db.conn(), m).unwrap(),
            Some(saved("See you on Saturday"))
        );

        forget(&db.conn(), m).unwrap();
        assert_eq!(get(&db.conn(), m).unwrap(), None);
    }

    #[test]
    fn accounts_with_the_same_gmail_ids_keep_their_own() {
        let db = Db::open_in_memory().unwrap();
        let (a, b) = (account(&db, "a"), account(&db, "b"));
        let (_, ma) = email(&db, a);
        let (_, mb) = email(&db, b);
        assert_ne!(ma, mb);
        store(&db.conn(), ma, &saved("From a")).unwrap();
        store(&db.conn(), mb, &saved("From b")).unwrap();
        forget(&db.conn(), ma).unwrap();
        assert_eq!(get(&db.conn(), ma).unwrap(), None);
        assert_eq!(get(&db.conn(), mb).unwrap(), Some(saved("From b")));
        let account_of_b: AccountId = db
            .conn()
            .query_row("SELECT account_id FROM ai_translations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(account_of_b, b);
    }

    #[test]
    fn goes_with_its_email_and_with_clear() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let (_, m) = email(&db, a);
        store(&db.conn(), m, &saved("Hello")).unwrap();
        store::delete_messages(&mut db.conn(), a, &["m1".to_string()]).unwrap();
        assert_eq!(get(&db.conn(), m).unwrap(), None);

        // An email no longer cached gets nothing saved.
        store(&db.conn(), m, &saved("Hello")).unwrap();
        let rows: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM ai_translations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);

        let (_, m) = email(&db, a);
        store(&db.conn(), m, &saved("Hello")).unwrap();
        clear(&db.conn()).unwrap();
        assert_eq!(get(&db.conn(), m).unwrap(), None);
    }
}
