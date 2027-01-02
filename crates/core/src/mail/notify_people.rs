//! The people whose mail notifies, for accounts set to People (Settings →
//! Notifications): a list, and everyone the person has written to while that
//! switch is on. One of each for all accounts, so nobody is added twice. Kept
//! outside the settings' JSON, which an older version would drop them from.

use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{accounts, now_millis};
use crate::error::{CoreError, Result};
use crate::model::{Address, MessageId, NotifyAbout};

/// Where the switch is kept, apart from the settings' own row: "1" or "0",
/// and no row until it's changed (on).
const WRITTEN_TO_KEY: &str = "notifyWrittenTo";

/// What the People section shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotifyPeople {
    /// Whether people written to, from any account, notify too.
    pub written_to: bool,
    /// By name, then address.
    pub people: Vec<Address>,
}

pub fn get(conn: &Connection) -> Result<NotifyPeople> {
    let mut stmt = conn.prepare(
        "SELECT name, email FROM notify_people ORDER BY COALESCE(name, email) COLLATE NOCASE, email",
    )?;
    let people = stmt
        .query_map([], |r| {
            Ok(Address {
                name: r.get(0)?,
                email: r.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(NotifyPeople {
        written_to: written_to(conn)?,
        people,
    })
}

/// Adds someone. Already there (in any case): a name given replaces the one
/// saved.
pub fn add(conn: &Connection, person: &Address) -> Result<NotifyPeople> {
    let email = person.email.trim();
    if !crate::compose::mime::valid_email(email) {
        return Err(CoreError::Invalid(format!(
            "“{email}” isn’t a valid email address"
        )));
    }
    let name = person
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty());
    conn.execute(
        "INSERT INTO notify_people (email, name, added_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (email) DO UPDATE SET name = COALESCE(excluded.name, name)",
        params![email, name, now_millis()],
    )?;
    get(conn)
}

pub fn remove(conn: &Connection, email: &str) -> Result<NotifyPeople> {
    conn.execute("DELETE FROM notify_people WHERE email = ?1", [email.trim()])?;
    get(conn)
}

pub fn set_written_to(conn: &Connection, on: bool) -> Result<NotifyPeople> {
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![WRITTEN_TO_KEY, if on { "1" } else { "0" }],
    )?;
    get(conn)
}

/// "Restore default settings": every account notifies about its Inbox, and
/// the switch is on. The list stays, as other choices about people do.
pub fn restore_defaults(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    accounts::set_notify_about_all(&tx, NotifyAbout::Inbox)?;
    tx.execute("DELETE FROM app_settings WHERE key = ?1", [WRITTEN_TO_KEY])?;
    tx.commit()?;
    Ok(())
}

fn written_to(conn: &Connection) -> Result<bool> {
    let saved: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            [WRITTEN_TO_KEY],
            |r| r.get(0),
        )
        .optional()?;
    match saved.as_deref() {
        None | Some("1") => Ok(true),
        Some("0") => Ok(false),
        Some(other) => Err(CoreError::Invalid(format!("not on or off: {other}"))),
    }
}

/// Which of these emails are from someone who notifies. By the address, in
/// any case, never the name, which anyone can write.
pub(crate) fn from_them(conn: &Connection, messages: &[MessageId]) -> Result<HashSet<MessageId>> {
    let mut listed = HashSet::new();
    let mut others = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT lower(from_email), EXISTS (SELECT 1 FROM notify_people p WHERE p.email = from_email)
         FROM messages WHERE id = ?1",
    )?;
    for &m in messages {
        let row: Option<(String, bool)> = stmt
            .query_row([m], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        match row {
            Some((_, true)) => {
                listed.insert(m);
            }
            Some((email, false)) if !email.is_empty() => others.push((m, email)),
            _ => {}
        }
    }
    if !others.is_empty() && written_to(conn)? {
        let asked = others.iter().map(|(_, e)| e.clone()).collect();
        let wrote = crate::compose::contacts::wrote_to_any(conn, &asked)?;
        listed.extend(
            others
                .iter()
                .filter(|(_, e)| wrote.contains(e))
                .map(|(m, _)| *m),
        );
    }
    Ok(listed)
}
