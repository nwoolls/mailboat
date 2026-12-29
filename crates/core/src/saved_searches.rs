//! Saved searches: searches kept in the sidebar. Gmail's API has no saved
//! searches, so these are the app's own, kept on this computer only, in the
//! encrypted cache. A folder covers every account or one (and goes with
//! that account); Delete all data empties the table with the rest.
//!
//! What a folder shows is `MailView::SavedSearch` with its search: from the
//! cache when the search is one the cache can answer (`db::local_search::parse`),
//! else from Gmail, as a search.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{accounts, local_search, now_millis, query};
use crate::error::{CoreError, Result};
use crate::model::{AccountFilter, AccountId, SavedSearchId};

/// The longest name, in characters.
pub const MAX_NAME: usize = 100;
/// The longest search, in characters.
pub const MAX_QUERY: usize = 1000;

/// The number a folder shows in the sidebar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CountShown {
    /// Unread conversations, as labels show (the default).
    Unread,
    /// Every conversation in it.
    All,
    /// None.
    None,
}

impl CountShown {
    fn as_str(self) -> &'static str {
        match self {
            Self::Unread => "unread",
            Self::All => "all",
            Self::None => "none",
        }
    }

    fn parse(text: &str) -> Self {
        match text {
            "all" => Self::All,
            "none" => Self::None,
            _ => Self::Unread,
        }
    }
}

/// A folder as written when saving or editing one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearchInput {
    pub name: String,
    /// Gmail's search language, as typed in the search box.
    pub query: String,
    /// One account's, or every account's (`None`).
    pub account: Option<AccountId>,
}

/// A saved saved search.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearch {
    pub id: SavedSearchId,
    pub name: String,
    pub query: String,
    pub account: Option<AccountId>,
    pub count: CountShown,
    /// Its place in the sidebar (lower first).
    pub position: i64,
    /// The cache answers its search: it opens at once, works offline and
    /// can show a count. Otherwise it searches Gmail, as the search box does.
    pub local: bool,
}

/// The number a folder shows, for those with one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedSearchCount {
    pub id: SavedSearchId,
    pub count: u32,
}

impl SavedSearch {
    /// The accounts its search covers.
    pub fn accounts(&self) -> AccountFilter {
        match self.account {
            Some(id) => AccountFilter::Only(vec![id]),
            None => AccountFilter::All,
        }
    }
}

const COLUMNS: &str = "id, name, query, account_id, count, position";

fn from_row(row: &Row<'_>) -> rusqlite::Result<SavedSearch> {
    let query: String = row.get(2)?;
    Ok(SavedSearch {
        id: row.get(0)?,
        name: row.get(1)?,
        local: local_search::parse(&query).is_some(),
        query,
        account: row.get::<_, Option<i64>>(3)?.map(AccountId),
        count: CountShown::parse(&row.get::<_, String>(4)?),
        position: row.get(5)?,
    })
}

/// Every folder, in the sidebar's order.
pub fn list(conn: &Connection) -> Result<Vec<SavedSearch>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM saved_searches ORDER BY position, id"
    ))?;
    let rows = stmt
        .query_map([], from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The folders the sidebar shows: not those for an account that's off, which
/// come back with it.
pub fn shown(conn: &Connection) -> Result<Vec<SavedSearch>> {
    let on: Vec<AccountId> = accounts::active(conn)?.iter().map(|a| a.id).collect();
    let mut folders = list(conn)?;
    folders.retain(|f| f.account.is_none_or(|id| on.contains(&id)));
    Ok(folders)
}

/// One folder.
pub fn get(conn: &Connection, id: SavedSearchId) -> Result<SavedSearch> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM saved_searches WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound("That saved search no longer exists.".into()))
}

/// Saves a new folder, last in the sidebar.
pub fn create(conn: &Connection, input: &SavedSearchInput) -> Result<SavedSearch> {
    let input = checked(conn, input)?;
    conn.execute(
        "INSERT INTO saved_searches (name, query, account_id, position, created_at)
         VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position), 0) + 1 FROM saved_searches), ?4)",
        params![input.name, input.query, input.account, now_millis()],
    )?;
    get(conn, SavedSearchId(conn.last_insert_rowid()))
}

/// Changes only a saved search's name (its search and accounts as they
/// are now, whatever an open dialog last read).
pub fn rename(conn: &Connection, id: SavedSearchId, name: &str) -> Result<SavedSearch> {
    let now = get(conn, id)?;
    let input = checked(
        conn,
        &SavedSearchInput {
            name: name.to_string(),
            query: now.query,
            account: now.account,
        },
    )?;
    conn.execute(
        "UPDATE saved_searches SET name = ?1 WHERE id = ?2",
        params![input.name, id],
    )?;
    get(conn, id)
}

/// Changes only a saved search's search and accounts (its name as it is
/// now).
pub fn set_search(
    conn: &Connection,
    id: SavedSearchId,
    query: &str,
    account: Option<AccountId>,
) -> Result<SavedSearch> {
    let now = get(conn, id)?;
    let input = checked(
        conn,
        &SavedSearchInput {
            name: now.name,
            query: query.to_string(),
            account,
        },
    )?;
    conn.execute(
        "UPDATE saved_searches SET query = ?1, account_id = ?2 WHERE id = ?3",
        params![input.query, input.account, id],
    )?;
    get(conn, id)
}

/// Changes the number a folder shows.
pub fn set_count(conn: &Connection, id: SavedSearchId, count: CountShown) -> Result<SavedSearch> {
    get(conn, id)?;
    conn.execute(
        "UPDATE saved_searches SET count = ?1 WHERE id = ?2",
        params![count.as_str(), id],
    )?;
    get(conn, id)
}

/// Moves a folder one place up or down the sidebar (nothing at either end),
/// past any it doesn't show.
pub fn move_by_one(conn: &Connection, id: SavedSearchId, up: bool) -> Result<Vec<SavedSearch>> {
    let mut folders = list(conn)?;
    let Some(at) = folders.iter().position(|f| f.id == id) else {
        return Err(CoreError::NotFound(
            "That saved search no longer exists.".into(),
        ));
    };
    let seen: Vec<SavedSearchId> = shown(conn)?.iter().map(|f| f.id).collect();
    let is_seen = |i: &usize| seen.contains(&folders[*i].id);
    let to = if up {
        (0..at).rev().find(is_seen)
    } else {
        (at + 1..folders.len()).find(is_seen)
    };
    let Some(to) = to else {
        return shown(conn);
    };
    folders.swap(at, to);
    // Numbered again from 1, so equal positions (an Undo) sort out too.
    for (i, folder) in folders.iter_mut().enumerate() {
        folder.position = i as i64 + 1;
        conn.execute(
            "UPDATE saved_searches SET position = ?1 WHERE id = ?2",
            params![folder.position, folder.id],
        )?;
    }
    shown(conn)
}

/// Deletes a folder, and hands it back for Undo (`restore`).
pub fn delete(conn: &Connection, id: SavedSearchId) -> Result<SavedSearch> {
    let folder = get(conn, id)?;
    conn.execute("DELETE FROM saved_searches WHERE id = ?1", [id])?;
    Ok(folder)
}

/// Puts a deleted saved search back as it was, with its ID and its place
/// (the ones from there on move down one). Refused when its account has
/// gone since. Nothing at all if one with that ID exists (an Undo run
/// twice).
pub fn restore(conn: &Connection, folder: &SavedSearch) -> Result<()> {
    let input = checked(
        conn,
        &SavedSearchInput {
            name: folder.name.clone(),
            query: folder.query.clone(),
            account: folder.account,
        },
    )?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM saved_searches WHERE id = ?1",
            [folder.id],
            |r| r.get(0),
        )
        .optional()?;
    if exists.is_some() {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE saved_searches SET position = position + 1 WHERE position >= ?1",
        [folder.position],
    )?;
    tx.execute(
        "INSERT INTO saved_searches (id, name, query, account_id, count, position, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            folder.id,
            input.name,
            input.query,
            input.account,
            folder.count.as_str(),
            folder.position,
            now_millis()
        ],
    )?;
    tx.commit()?;
    Ok(())
}

/// The numbers the folders show: for each one with a count whose search
/// the cache can answer.
pub fn counts(conn: &Connection) -> Result<Vec<SavedSearchCount>> {
    let mut out = Vec::new();
    for folder in shown(conn)? {
        if folder.count == CountShown::None {
            continue;
        }
        let unread_only = folder.count == CountShown::Unread;
        let count =
            query::saved_search_count(conn, &folder.accounts(), &folder.query, unread_only)?;
        if let Some(count) = count {
            out.push(SavedSearchCount {
                id: folder.id,
                count,
            });
        }
    }
    Ok(out)
}

/// Saves the folders the demo starts with, unless it has some already
/// (kept from an earlier run, with any changes made in it).
pub fn seed(conn: &Connection, folders: &[SavedSearchInput]) -> Result<()> {
    if !list(conn)?.is_empty() {
        return Ok(());
    }
    for folder in folders {
        create(conn, folder)?;
    }
    Ok(())
}

/// The input tidied (trimmed) and checked. The search keeps its spaces as
/// typed: inside quotes they're part of a label's or a name's text.
fn checked(conn: &Connection, input: &SavedSearchInput) -> Result<SavedSearchInput> {
    let invalid = |why: &str| Err(CoreError::Invalid(why.into()));
    let name = input.name.trim().to_string();
    let query = input.query.trim().to_string();
    if name.is_empty() {
        return invalid("Give the saved search a name.");
    }
    if name.chars().count() > MAX_NAME {
        return invalid("That name is too long.");
    }
    if query.is_empty() {
        return invalid("Type the search to save.");
    }
    if query.chars().count() > MAX_QUERY {
        return invalid("That search is too long.");
    }
    // A search that names its own accounts (`account:`) covers those: kept
    // for every account, so a stored one can't narrow it to none.
    let account = if crate::db::local_search::split_accounts(&query).0.is_empty() {
        input.account
    } else {
        None
    };
    if let Some(account) = account {
        let known: Option<i64> = conn
            .query_row("SELECT id FROM accounts WHERE id = ?1", [account], |r| {
                r.get(0)
            })
            .optional()?;
        if known.is_none() {
            return invalid("That account is no longer signed in.");
        }
    }
    Ok(SavedSearchInput {
        name,
        query,
        account,
    })
}
