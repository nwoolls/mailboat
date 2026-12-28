//! The people compose suggests in To/Cc/Bcc, from mail already cached
//! (every account, as local search does). People you've written to rank
//! first; within that, how often and how recently you exchanged mail.
//!
//! The whole ranked list goes to the UI once and is filtered there as you
//! type: a query per keystroke (plus the trip over IPC) made suggestions
//! lag behind typing.

use std::collections::HashSet;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{now_millis, Db};
use crate::error::Result;
use crate::gmail::GmailClient;
use crate::model::AccountId;

/// A month: a message this old counts half as much as one from today.
const HALF_WEIGHT_AGE_MS: f64 = 30.0 * 24.0 * 3600.0 * 1000.0;

/// Someone compose can suggest, best first in [`all`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub name: Option<String>,
    pub email: String,
    /// You've sent them mail (they rank first; then saved Google
    /// contacts, then everyone else).
    pub wrote: bool,
}

/// Pages of Google contacts fetched at most (1,000 each).
const MAX_CONTACT_PAGES: usize = 20;

/// Replaces an account's Google contacts with what the People API has:
/// saved contacts and Gmail's automatic "other contacts", with the address
/// of each one's own photo (`contact_photos` downloads them). An account that
/// signed in before the app asked for contacts gets a 403; the caller logs
/// it and carries on (suggestions still come from mail).
pub async fn refresh_google(db: &Db, gmail: &GmailClient, account: AccountId) -> Result<usize> {
    let mut rows: Vec<(String, Option<String>, &str, Option<String>)> = Vec::new();
    for kind in ["saved", "other"] {
        let mut token: Option<String> = None;
        for _ in 0..MAX_CONTACT_PAGES {
            let page = if kind == "saved" {
                gmail.contacts_page(token.as_deref()).await?
            } else {
                gmail.other_contacts_page(token.as_deref()).await?
            };
            for person in page.connections.iter().chain(&page.other_contacts) {
                let name = person
                    .names
                    .first()
                    .map(|n| n.display_name.trim().to_string())
                    .filter(|n| !n.is_empty());
                let photo = crate::contact_photos::own_photo(&person.photos);
                for e in &person.email_addresses {
                    let email = e.value.trim();
                    if email.contains('@') {
                        rows.push((email.to_string(), name.clone(), kind, photo.clone()));
                    }
                }
            }
            token = page.next_page_token;
            if token.is_none() {
                break;
            }
        }
    }
    let mut conn = db.conn();
    let tx = conn.transaction()?;
    tx.execute(
        "DELETE FROM google_contacts WHERE account_id = ?1",
        [account],
    )?;
    for (email, name, kind, photo) in &rows {
        tx.execute(
            "INSERT OR IGNORE INTO google_contacts (account_id, email, name, kind, photo_url) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![account, email, name, kind, photo],
        )?;
    }
    tx.commit()?;
    Ok(rows.len())
}

/// Everyone worth suggesting, best first: one entry per address.
pub fn all(conn: &Connection) -> Result<Vec<Contact>> {
    // Candidates: everyone on To/Cc of mail you sent (weight 3), and the
    // senders of mail you received (weight 1), leaving out Spam and Trash.
    // Automated senders only count if you've written to them. The name
    // shown is the newest non-empty one seen for the address.
    let mut stmt = conn.prepare(
        "WITH sent AS (
           SELECT m.* FROM messages m
           JOIN message_labels ml ON ml.message_id = m.id
           JOIN labels l ON l.id = ml.label_id AND l.gmail_label_id = 'SENT'
         ),
         junk AS (
           SELECT ml.message_id FROM message_labels ml
           JOIN labels l ON l.id = ml.label_id AND l.gmail_label_id IN ('SPAM', 'TRASH')
         ),
         cand (email, name, at, w) AS MATERIALIZED (
           SELECT json_extract(j.value, '$.email'), json_extract(j.value, '$.name'), s.internal_date, 3
             FROM sent s, json_each(s.to_json) j
           UNION ALL
           SELECT json_extract(j.value, '$.email'), json_extract(j.value, '$.name'), s.internal_date, 3
             FROM sent s, json_each(s.cc_json) j
           UNION ALL
           SELECT from_email, from_name, internal_date, 1 FROM messages
             WHERE from_email != '' AND id NOT IN (SELECT message_id FROM junk)
           UNION ALL
           -- Google Contacts: saved ones (weight 2: chosen by you) and
           -- Gmail's automatic other contacts (1). No date, so they
           -- rank by tier, after people you actually mail.
           SELECT email, name, 0, CASE kind WHEN 'saved' THEN 2 ELSE 1 END FROM google_contacts
         ),
         -- One name per address: a saved contact's name, else the newest
         -- one seen on mail (SQLite takes the bare column from the row
         -- holding MAX).
         mail_names AS (
           SELECT lower(email) AS key, name, MAX(at) FROM cand
           WHERE name IS NOT NULL AND name != '' AND w != 2 GROUP BY key
         ),
         saved_names AS (
           SELECT lower(email) AS key, MAX(name) AS name FROM google_contacts
           WHERE kind = 'saved' AND name IS NOT NULL AND name != '' GROUP BY key
         ),
         ranked AS (
           SELECT lower(email) AS key, email,
                  MAX(w) AS wrote,
                  SUM(w / (1.0 + MAX(0, ?1 - at) / ?2)) AS score,
                  MAX(at) AS last_at
           FROM cand
           WHERE email IS NOT NULL AND email LIKE '%@%'
           GROUP BY key
         )
         SELECT r.email, COALESCE(sn.name, mn.name), r.wrote, r.score, r.last_at, r.key
         FROM ranked r
         LEFT JOIN saved_names sn ON sn.key = r.key
         LEFT JOIN mail_names mn ON mn.key = r.key
         WHERE r.wrote >= 2 OR NOT (
           r.key LIKE '%noreply%' OR r.key LIKE '%no-reply%' OR r.key LIKE '%donotreply%'
           OR r.key LIKE '%do-not-reply%' OR r.key LIKE 'notifications@%'
           OR r.key LIKE 'mailer-daemon@%' OR r.key LIKE '%bounce%')
         ORDER BY r.wrote DESC, r.score DESC, r.last_at DESC",
    )?;
    let rows = stmt.query_map(params![now_millis(), HALF_WEIGHT_AGE_MS], |r| {
        Ok(Contact {
            email: r.get(0)?,
            name: r.get(1)?,
            wrote: r.get::<_, i64>(2)? == 3,
        })
    })?;
    let contacts: Vec<Contact> = rows.collect::<rusqlite::Result<_>>()?;
    // Addresses removed from the suggestions go here, compared in Rust:
    // SQLite folds case only for ASCII letters, and an address may have
    // others (`hide` stores the key as `address_key` makes it).
    let removed: std::collections::HashSet<String> = hidden(conn)?.into_iter().collect();
    Ok(contacts
        .into_iter()
        .filter(|c| !removed.contains(&address_key(&c.email)))
        .collect())
}

/// How an address is compared for removal from the suggestions: trimmed,
/// with every letter in lower case (not only ASCII ones, as SQLite would),
/// as the compose window compares addresses (`sameEmail`).
fn address_key(email: &str) -> String {
    email.trim().to_lowercase()
}

/// Takes `email` out of the suggestions (`all`), for every account. Only
/// the app's own list changes: Google's contacts stay as they are.
pub fn hide(conn: &Connection, email: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO hidden_contacts (email, hidden_at) VALUES (?1, ?2)
         ON CONFLICT (email) DO UPDATE SET hidden_at = excluded.hidden_at",
        params![address_key(email), now_millis()],
    )?;
    Ok(())
}

/// Puts `email` back in the suggestions.
pub fn unhide(conn: &Connection, email: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM hidden_contacts WHERE email = ?1",
        [address_key(email)],
    )?;
    Ok(())
}

/// The addresses taken out of the suggestions (as `address_key` writes
/// them), most recently first.
pub fn hidden(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT email FROM hidden_contacts ORDER BY hidden_at DESC, email")?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Whether you've sent mail to `email` (To or Cc, any account), the same
/// test as [`Contact::wrote`]. Used by the "people you've written to"
/// remote-image default.
pub fn wrote_to(conn: &Connection, email: &str) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS (
           SELECT 1 FROM messages m
           JOIN message_labels ml ON ml.message_id = m.id
           JOIN labels l ON l.id = ml.label_id AND l.gmail_label_id = 'SENT',
           json_each(m.to_json) j
           WHERE lower(json_extract(j.value, '$.email')) = lower(?1)
           UNION ALL
           SELECT 1 FROM messages m
           JOIN message_labels ml ON ml.message_id = m.id
           JOIN labels l ON l.id = ml.label_id AND l.gmail_label_id = 'SENT',
           json_each(m.cc_json) j
           WHERE lower(json_extract(j.value, '$.email')) = lower(?1)
         )",
        [email.trim()],
        |r| r.get(0),
    )?)
}

/// Which of `emails` [`wrote_to`] is true for, in one read of the sent mail
/// rather than one for each. In ASCII lower case, as SQLite's `lower` gives.
pub fn wrote_to_any(conn: &Connection, emails: &HashSet<String>) -> Result<HashSet<String>> {
    if emails.is_empty() {
        return Ok(HashSet::new());
    }
    let mut stmt = conn.prepare(
        "WITH wanted AS MATERIALIZED (SELECT value AS email FROM json_each(?1)),
         sent AS MATERIALIZED (
           SELECT m.to_json, m.cc_json FROM labels l
           JOIN message_labels ml ON ml.label_id = l.id
           JOIN messages m ON m.id = ml.message_id
           WHERE l.gmail_label_id = 'SENT')
         SELECT lower(json_extract(j.value, '$.email')) FROM sent, json_each(sent.to_json) j
         WHERE lower(json_extract(j.value, '$.email')) IN (SELECT email FROM wanted)
         UNION
         SELECT lower(json_extract(j.value, '$.email')) FROM sent, json_each(sent.cc_json) j
         WHERE lower(json_extract(j.value, '$.email')) IN (SELECT email FROM wanted)",
    )?;
    let found = stmt.query_map([serde_json::to_string(emails)?], |r| r.get(0))?;
    Ok(found.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::store::{upsert_thread, IncomingMessage, IncomingThread};
    use crate::db::{accounts, Db};
    use crate::model::{AccountId, Address};

    fn addr(name: &str, email: &str) -> Address {
        Address {
            name: (!name.is_empty()).then(|| name.to_string()),
            email: email.to_string(),
        }
    }

    fn account(db: &Db, sub: &str) -> AccountId {
        accounts::upsert(
            &db.conn(),
            &accounts::NewAccount {
                google_sub: sub,
                email: &format!("{sub}@me.example"),
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id
    }

    fn message(
        id: &str,
        labels: &[&str],
        from: Address,
        to: Vec<Address>,
        at: i64,
    ) -> IncomingThread {
        IncomingThread {
            gmail_thread_id: format!("t-{id}"),
            messages: vec![IncomingMessage {
                gmail_message_id: id.into(),
                label_ids: labels.iter().map(|l| l.to_string()).collect(),
                internal_date: at,
                from: Some(from),
                to,
                ..Default::default()
            }],
        }
    }

    #[test]
    fn people_you_wrote_to_rank_first_across_accounts() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let b = account(&db, "b");
        let now = now_millis();
        let mut conn = db.conn();
        // Account A received from Sam often and recently; account B wrote
        // to Sally once, long ago. Writing to someone still wins.
        for i in 0..5 {
            upsert_thread(
                &mut conn,
                a,
                &message(
                    &format!("r{i}"),
                    &["INBOX"],
                    addr("Sam Smith", "sam@x.example"),
                    vec![],
                    now,
                ),
            )
            .unwrap();
        }
        upsert_thread(
            &mut conn,
            b,
            &message(
                "s1",
                &["SENT"],
                addr("", "b@me.example"),
                vec![addr("Sally Jones", "sally@y.example")],
                now - 400 * 24 * 3600 * 1000,
            ),
        )
        .unwrap();
        let found = all(&conn).unwrap();
        let emails: Vec<&str> = found.iter().map(|c| c.email.as_str()).collect();
        assert_eq!(&emails[..2], &["sally@y.example", "sam@x.example"]);
        assert!(found[0].wrote && !found[1].wrote);
        assert_eq!(found[1].name.as_deref(), Some("Sam Smith"));
    }

    #[test]
    fn automated_senders_and_spam_are_left_out_and_case_is_merged() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let mut conn = db.conn();
        for (id, labels, from) in [
            ("m1", ["INBOX"], addr("", "noreply@shop.example")),
            ("m2", ["SPAM"], addr("", "nigel@spam.example")),
            ("m3", ["INBOX"], addr("Kim", "Kim@x.example")),
            ("m4", ["INBOX"], addr("", "kim@x.example")),
            ("m5", ["INBOX"], addr("", "bounce+123@lists.x.example")),
        ] {
            upsert_thread(&mut conn, a, &message(id, &labels, from, vec![], 1)).unwrap();
        }
        let found = all(&conn).unwrap();
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].name.as_deref(), Some("Kim"));
    }

    #[test]
    fn removed_addresses_leave_the_suggestions_until_restored() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let b = account(&db, "b");
        let now = now_millis();
        let mut conn = db.conn();
        // Written to from one account, a sender in the other, and a Google
        // contact: removing takes it out from all of them, whatever the case.
        upsert_thread(
            &mut conn,
            a,
            &message(
                "s1",
                &["SENT"],
                addr("", "a@me.example"),
                vec![addr("Priya Raman", "Priya@x.example")],
                now,
            ),
        )
        .unwrap();
        upsert_thread(
            &mut conn,
            b,
            &message(
                "r1",
                &["INBOX"],
                addr("Priya", "priya@x.example"),
                vec![],
                now,
            ),
        )
        .unwrap();
        upsert_thread(
            &mut conn,
            b,
            &message(
                "r2",
                &["INBOX"],
                addr("Jordan Park", "jordan@x.example"),
                vec![],
                now,
            ),
        )
        .unwrap();
        conn.execute(
            "INSERT INTO google_contacts (account_id, email, name, kind) VALUES (?1, 'PRIYA@x.example', 'Priya Raman', 'saved')",
            [b],
        )
        .unwrap();
        // The people suggested (my own address aside).
        let emails = |conn: &Connection| -> Vec<String> {
            all(conn)
                .unwrap()
                .into_iter()
                .map(|c| c.email.to_lowercase())
                .filter(|e| e != "a@me.example")
                .collect()
        };
        assert_eq!(emails(&conn), ["priya@x.example", "jordan@x.example"]);

        hide(&conn, "priya@X.example").unwrap();
        assert_eq!(emails(&conn), ["jordan@x.example"]);
        hide(&conn, "jordan@x.example").unwrap();
        // Removing again just moves it to the top of the list.
        hide(&conn, "PRIYA@x.example").unwrap();
        assert!(emails(&conn).is_empty());
        assert_eq!(hidden(&conn).unwrap().len(), 2);

        unhide(&conn, "Priya@x.example").unwrap();
        assert_eq!(emails(&conn), ["priya@x.example"]);
        assert_eq!(hidden(&conn).unwrap(), ["jordan@x.example"]);

        // Letters beyond ASCII too, which SQLite doesn't fold: two
        // spellings seen in mail of two accounts are both removed, and
        // restoring through either brings both back.
        for (account, id, email) in [(a, "u1", "Élodie@x.example"), (b, "u2", "élodie@x.example")]
        {
            upsert_thread(
                &mut conn,
                account,
                &message(id, &["INBOX"], addr("Élodie", email), vec![], now),
            )
            .unwrap();
        }
        let elodie =
            |conn: &Connection| emails(conn).iter().filter(|e| e.contains("lodie")).count();
        assert_eq!(elodie(&conn), 2);
        hide(&conn, "ÉLODIE@x.example").unwrap();
        assert_eq!(elodie(&conn), 0);
        unhide(&conn, "élodie@X.example").unwrap();
        assert_eq!(elodie(&conn), 2);
    }

    #[test]
    fn google_contacts_join_in_with_their_saved_names() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let now = now_millis();
        let mut conn = db.conn();
        // Mail: wrote to Sally; Sam wrote to us with a header name.
        upsert_thread(
            &mut conn,
            a,
            &message(
                "s1",
                &["SENT"],
                addr("", "a@me.example"),
                vec![addr("", "sally@y.example")],
                now,
            ),
        )
        .unwrap();
        upsert_thread(
            &mut conn,
            a,
            &message(
                "r1",
                &["INBOX"],
                addr("sammy", "sam@x.example"),
                vec![],
                now,
            ),
        )
        .unwrap();
        for (email, name, kind) in [
            ("sam@x.example", "Sam Smith", "saved"),
            ("pat@z.example", "Pat Lee", "saved"),
            ("old@w.example", "", "other"),
        ] {
            conn.execute(
                "INSERT INTO google_contacts (account_id, email, name, kind) VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![a, email, name, kind],
            )
            .unwrap();
        }
        let found = all(&conn).unwrap();
        let order: Vec<&str> = found.iter().map(|c| c.email.as_str()).collect();
        // Written to first, then saved contacts, then everyone else (my own
        // address included: mail to yourself is allowed).
        assert_eq!(
            order,
            [
                "sally@y.example",
                "sam@x.example",
                "pat@z.example",
                "a@me.example",
                "old@w.example"
            ]
        );
        assert_eq!(
            found[1].name.as_deref(),
            Some("Sam Smith"),
            "saved name wins"
        );
    }

    #[test]
    fn wrote_to_counts_to_and_cc_of_sent_mail_only() {
        let db = Db::open_in_memory().unwrap();
        let a = account(&db, "a");
        let mut conn = db.conn();
        upsert_thread(
            &mut conn,
            a,
            &message(
                "s1",
                &["SENT"],
                addr("", "a@me.example"),
                vec![addr("Sally", "Sally@y.example")],
                1,
            ),
        )
        .unwrap();
        upsert_thread(
            &mut conn,
            a,
            &message(
                "r1",
                &["INBOX"],
                addr("Sam", "sam@x.example"),
                vec![addr("", "a@me.example")],
                1,
            ),
        )
        .unwrap();
        assert!(
            wrote_to(&conn, "sally@y.example").unwrap(),
            "case is ignored"
        );
        assert!(
            !wrote_to(&conn, "sam@x.example").unwrap(),
            "received from, never wrote to"
        );
        assert!(!wrote_to(&conn, "nobody@z.example").unwrap());
        // All at once, the same answers.
        let asked = ["sally@y.example", "sam@x.example", "nobody@z.example"];
        let found = wrote_to_any(&conn, &asked.map(String::from).into()).unwrap();
        assert_eq!(found, ["sally@y.example".to_string()].into());
    }
}
