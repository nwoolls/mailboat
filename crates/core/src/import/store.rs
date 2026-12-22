//! The cache's record of imports (`MIGRATION_V42`).

use std::path::{Path, PathBuf};

use mail_parser::MessageParser;
use rusqlite::{params, Connection, OptionalExtension};

use super::mbox::{self, Found, Span};
use super::{
    is_top_inbox, label_for, ImportOptions, ImportProgress, ImportState, MailboxProgress,
    NewImport, PauseReason, SkipReason, SkippedEmail, MAX_EMAIL,
};
use crate::db::now_millis;
use crate::error::{CoreError, Result};
use crate::model::{AccountId, ImportId, ImportItemId};

/// How much of an email is read to show its subject and sender.
const HEADER_BYTES: u64 = 64 * 1024;

fn state_str(state: ImportState) -> &'static str {
    match state {
        ImportState::Preparing => "preparing",
        ImportState::Running => "running",
        ImportState::Paused => "paused",
        ImportState::Stopped => "stopped",
        ImportState::Done => "done",
    }
}

fn parse_state(text: &str) -> ImportState {
    match text {
        "preparing" => ImportState::Preparing,
        "running" => ImportState::Running,
        "stopped" => ImportState::Stopped,
        "done" => ImportState::Done,
        _ => ImportState::Paused,
    }
}

fn reason_str(reason: PauseReason) -> &'static str {
    match reason {
        PauseReason::Asked => "asked",
        PauseReason::SourceMissing => "source_missing",
        PauseReason::SignIn => "sign_in",
    }
}

fn parse_reason(text: &str) -> PauseReason {
    match text {
        "source_missing" => PauseReason::SourceMissing,
        "sign_in" => PauseReason::SignIn,
        _ => PauseReason::Asked,
    }
}

fn skip_str(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::TooLarge => "too_large",
        SkipReason::Refused => "refused",
        SkipReason::Unreadable => "unreadable",
    }
}

fn parse_skip(text: &str) -> SkipReason {
    match text {
        "too_large" => SkipReason::TooLarge,
        "refused" => SkipReason::Refused,
        _ => SkipReason::Unreadable,
    }
}

fn json_error(e: serde_json::Error) -> CoreError {
    CoreError::Other(format!("import record: {e}"))
}

/// An import's own row.
#[derive(Debug, Clone)]
pub(crate) struct ImportRow {
    pub account_id: AccountId,
    pub options: ImportOptions,
    pub state: ImportState,
}

pub(crate) fn import(conn: &Connection, id: ImportId) -> Result<ImportRow> {
    conn.query_row(
        "SELECT account_id, options_json, state FROM imports WHERE id = ?1",
        [id],
        |r| {
            Ok((
                r.get::<_, AccountId>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("import {}", id.0)))
    .and_then(|(account_id, options, state)| {
        Ok(ImportRow {
            account_id,
            options: serde_json::from_str(&options).map_err(json_error)?,
            state: parse_state(&state),
        })
    })
}

/// A mailbox of an import.
#[derive(Debug, Clone)]
pub(crate) struct MailboxRow {
    pub id: i64,
    pub path: Vec<String>,
    pub file: PathBuf,
    pub label: Option<String>,
    /// The export's top Inbox.
    pub inbox: bool,
    pub label_id: Option<String>,
}

/// Records a new import of these mailboxes (path and mbox file), still to
/// be prepared. Only one import is kept at a time: a new one waits until
/// the last one's report is closed.
pub(crate) fn create(
    conn: &mut Connection,
    new: &NewImport,
    mailboxes: &[(Vec<String>, PathBuf)],
) -> Result<ImportId> {
    if active(conn)?.is_some() {
        return Err(CoreError::Invalid(
            "an import is already under way: finish or close it first".into(),
        ));
    }
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO imports (account_id, source, options_json, state, started_at)
         VALUES (?1, ?2, ?3, 'preparing', ?4)",
        params![
            new.account_id,
            new.source,
            serde_json::to_string(&new.options).map_err(json_error)?,
            now_millis()
        ],
    )?;
    let id = ImportId(tx.last_insert_rowid());
    for (position, (path, file)) in mailboxes.iter().enumerate() {
        tx.execute(
            "INSERT INTO import_mailboxes (import_id, position, path_json, file, label, inbox)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                position as i64,
                serde_json::to_string(path).map_err(json_error)?,
                file.to_string_lossy(),
                label_for(path, new.options.labels),
                is_top_inbox(path),
            ],
        )?;
    }
    tx.commit()?;
    Ok(id)
}

pub(crate) fn mailboxes(conn: &Connection, id: ImportId) -> Result<Vec<MailboxRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, path_json, file, label, inbox, label_id FROM import_mailboxes
         WHERE import_id = ?1 ORDER BY position",
    )?;
    let rows = stmt
        .query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, bool>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(id, path, file, label, inbox, label_id)| {
            Ok(MailboxRow {
                id,
                path: serde_json::from_str(&path).map_err(json_error)?,
                file: PathBuf::from(file),
                label,
                inbox,
                label_id,
            })
        })
        .collect()
}

pub(crate) fn set_label_id(conn: &Connection, mailbox: i64, label_id: &str) -> Result<()> {
    conn.execute(
        "UPDATE import_mailboxes SET label_id = ?2 WHERE id = ?1",
        params![mailbox, label_id],
    )?;
    Ok(())
}

/// Forgets what an earlier, unfinished preparation found.
pub(crate) fn clear_items(conn: &Connection, id: ImportId) -> Result<()> {
    conn.execute("DELETE FROM import_items WHERE import_id = ?1", [id])?;
    conn.execute("UPDATE imports SET prepared_bytes = 0 WHERE id = ?1", [id])?;
    Ok(())
}

/// Records a mailbox's emails, in order after `first_position`. One over
/// [`MAX_EMAIL`] is recorded as skipped at once.
pub(crate) fn add_items(
    conn: &mut Connection,
    id: ImportId,
    mailbox: i64,
    first_position: i64,
    found: &[Found],
) -> Result<()> {
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare(
            "INSERT INTO import_items
               (import_id, mailbox_id, position, byte_start, byte_len, digest, state, skip_reason)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )?;
        for (n, email) in found.iter().enumerate() {
            let too_large = email.span.len > MAX_EMAIL;
            stmt.execute(params![
                id,
                mailbox,
                first_position + n as i64,
                email.span.offset as i64,
                email.span.len as i64,
                &email.digest[..],
                if too_large { "skipped" } else { "pending" },
                too_large.then(|| skip_str(SkipReason::TooLarge)),
            ])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn set_prepared(conn: &Connection, id: ImportId, bytes: u64) -> Result<()> {
    conn.execute(
        "UPDATE imports SET prepared_bytes = ?2 WHERE id = ?1",
        params![id, bytes as i64],
    )?;
    Ok(())
}

pub(crate) fn set_state(
    conn: &Connection,
    id: ImportId,
    state: ImportState,
    reason: Option<PauseReason>,
) -> Result<()> {
    let finished = matches!(state, ImportState::Done | ImportState::Stopped).then(now_millis);
    conn.execute(
        "UPDATE imports SET state = ?2, pause_reason = ?3, finished_at = ?4 WHERE id = ?1",
        params![id, state_str(state), reason.map(reason_str), finished],
    )?;
    Ok(())
}

/// An email still to import.
#[derive(Debug, Clone)]
pub(crate) struct ItemRow {
    pub id: ImportItemId,
    pub mailbox_id: i64,
    pub span: Span,
    pub digest: Vec<u8>,
    /// It was being sent when the import stopped: Gmail may have it.
    pub uncertain: bool,
}

/// The next email to import, in the export's order.
pub(crate) fn next_item(conn: &Connection, id: ImportId) -> Result<Option<ItemRow>> {
    Ok(conn
        .query_row(
            "SELECT id, mailbox_id, byte_start, byte_len, digest, state FROM import_items
             WHERE import_id = ?1 AND state IN ('pending', 'sending')
             ORDER BY position LIMIT 1",
            [id],
            |r| {
                Ok(ItemRow {
                    id: r.get(0)?,
                    mailbox_id: r.get(1)?,
                    span: Span {
                        offset: r.get::<_, i64>(2)? as u64,
                        len: r.get::<_, i64>(3)? as u64,
                    },
                    digest: r.get(4)?,
                    uncertain: r.get::<_, String>(5)? == "sending",
                })
            },
        )
        .optional()?)
}

pub(crate) fn mark_sending(conn: &Connection, item: ImportItemId) -> Result<()> {
    conn.execute(
        "UPDATE import_items SET state = 'sending' WHERE id = ?1",
        [item],
    )?;
    Ok(())
}

/// The email is in Gmail as `gmail_id`; the account's record keeps it.
pub(crate) fn mark_done(
    conn: &mut Connection,
    account: AccountId,
    item: ImportItemId,
    digest: &[u8],
    gmail_id: &str,
) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE import_items SET state = 'done', gmail_id = ?2 WHERE id = ?1",
        params![item, gmail_id],
    )?;
    tx.execute(
        "INSERT INTO imported_emails (account_id, digest, gmail_message_id) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, digest) DO UPDATE SET gmail_message_id = excluded.gmail_message_id",
        params![account, digest, gmail_id],
    )?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn mark_skipped(
    conn: &Connection,
    item: ImportItemId,
    reason: SkipReason,
    detail: Option<&str>,
) -> Result<()> {
    conn.execute(
        "UPDATE import_items SET state = 'skipped', skip_reason = ?2, skip_detail = ?3 WHERE id = ?1",
        params![item, skip_str(reason), detail],
    )?;
    Ok(())
}

/// The Gmail ID of this email, if it was imported into the account before.
pub(crate) fn imported(
    conn: &Connection,
    account: AccountId,
    digest: &[u8],
) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT gmail_message_id FROM imported_emails WHERE account_id = ?1 AND digest = ?2",
            params![account, digest],
            |r| r.get(0),
        )
        .optional()?)
}

/// Forgets an imported email Gmail no longer has (deleted since).
pub(crate) fn forget_imported(conn: &Connection, account: AccountId, digest: &[u8]) -> Result<()> {
    conn.execute(
        "DELETE FROM imported_emails WHERE account_id = ?1 AND digest = ?2",
        params![account, digest],
    )?;
    Ok(())
}

/// The import kept now (one at a time): under way, paused, or finished
/// with its report not closed yet.
pub fn active(conn: &Connection) -> Result<Option<ImportId>> {
    Ok(conn
        .query_row("SELECT id FROM imports ORDER BY id DESC LIMIT 1", [], |r| {
            r.get(0)
        })
        .optional()?)
}

/// Imports that were preparing or running when the app last stopped, to go
/// on with at start.
pub fn interrupted(conn: &Connection) -> Result<Vec<ImportId>> {
    let mut stmt =
        conn.prepare("SELECT id FROM imports WHERE state IN ('preparing', 'running') ORDER BY id")?;
    let ids = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

/// Closes a finished or stopped import's report: its records go (the
/// account's record of imported emails stays). One under way must be
/// stopped first.
pub fn dismiss(conn: &Connection, id: ImportId) -> Result<()> {
    let row = import(conn, id)?;
    if !matches!(row.state, ImportState::Done | ImportState::Stopped) {
        return Err(CoreError::Invalid(
            "stop the import before closing it".into(),
        ));
    }
    conn.execute("DELETE FROM imports WHERE id = ?1", [id])?;
    Ok(())
}

/// Where an import stands, without the email being sent (`run` adds it).
pub fn progress(conn: &Connection, id: ImportId) -> Result<ImportProgress> {
    let (account_id, source, state, reason, prepared, started, finished) = conn
        .query_row(
            "SELECT account_id, source, state, pause_reason, prepared_bytes, started_at, finished_at
             FROM imports WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, AccountId>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| CoreError::NotFound(format!("import {}", id.0)))?;
    let mut counts = conn.prepare(
        "SELECT mailbox_id, COUNT(*),
                SUM(state = 'done'), SUM(state = 'skipped'),
                SUM(CASE WHEN skip_reason IS 'too_large' THEN 0 ELSE byte_len END),
                SUM(CASE WHEN skip_reason IS 'too_large' THEN 0
                         WHEN state IN ('done', 'skipped') THEN byte_len ELSE 0 END)
         FROM import_items WHERE import_id = ?1 GROUP BY mailbox_id",
    )?;
    let counted = counts
        .query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut progress = ImportProgress {
        id,
        account_id,
        source_name: mbox::file_name(Path::new(&source)),
        state: parse_state(&state),
        pause_reason: reason.as_deref().map(parse_reason),
        waiting: false,
        emails: 0,
        done: 0,
        skipped: 0,
        bytes: 0,
        bytes_done: 0,
        current: None,
        mailboxes: Vec::new(),
        prepared_bytes: prepared as u64,
        started_at: started,
        finished_at: finished,
    };
    for mailbox in mailboxes(conn, id)? {
        let (emails, done, skipped, bytes, bytes_done) = counted
            .iter()
            .find(|c| c.0 == mailbox.id)
            .map(|c| (c.1, c.2, c.3, c.4, c.5))
            .unwrap_or_default();
        progress.emails += emails as u32;
        progress.done += done as u32;
        progress.skipped += skipped as u32;
        progress.bytes += bytes as u64;
        progress.bytes_done += bytes_done as u64;
        progress.mailboxes.push(MailboxProgress {
            path: mailbox.path,
            label: mailbox.label,
            emails: emails as u32,
            done: done as u32,
            skipped: skipped as u32,
        });
    }
    Ok(progress)
}

/// What an email's headers say, for the screen: subject, sender and date.
pub fn summary(raw: &[u8]) -> (Option<String>, Option<String>, Option<i64>) {
    let Some(message) = MessageParser::new().parse_headers(raw) else {
        return (None, None, None);
    };
    let from = message.from().and_then(|list| {
        list.mailboxes()
            .next()
            .and_then(|m| m.name().or(m.address()).map(str::to_string))
    });
    (
        message.subject().map(str::to_string),
        from,
        message.date().map(|d| d.to_timestamp() * 1000),
    )
}

/// The emails an import skipped, with what their headers say (read from
/// the export; none when it's no longer there).
pub fn skipped(conn: &Connection, id: ImportId) -> Result<Vec<SkippedEmail>> {
    let boxes = mailboxes(conn, id)?;
    let mut stmt = conn.prepare(
        "SELECT id, mailbox_id, byte_start, byte_len, skip_reason, skip_detail FROM import_items
         WHERE import_id = ?1 AND state = 'skipped' ORDER BY position",
    )?;
    let rows = stmt
        .query_map([id], |r| {
            Ok((
                r.get::<_, ImportItemId>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(item, mailbox, start, len, reason, detail)| {
            let found = boxes.iter().find(|b| b.id == mailbox);
            let span = Span {
                offset: start as u64,
                len: len as u64,
            };
            let (subject, from, date) = found
                .and_then(|b| mbox::read_start(&b.file, span, HEADER_BYTES).ok())
                .map(|raw| summary(&raw))
                .unwrap_or_default();
            SkippedEmail {
                id: item,
                mailbox: found.map(|b| b.path.clone()).unwrap_or_default(),
                subject,
                from,
                date,
                bytes: len as u64,
                reason: reason
                    .as_deref()
                    .map(parse_skip)
                    .unwrap_or(SkipReason::Unreadable),
                detail,
            }
        })
        .collect())
}

/// Points an import at its export's new place: each of its mailboxes must
/// be found there, by the same path.
pub(crate) fn relocate(
    conn: &mut Connection,
    id: ImportId,
    source: &str,
    found: &[(Vec<String>, PathBuf)],
) -> Result<()> {
    let boxes = mailboxes(conn, id)?;
    let tx = conn.transaction()?;
    for mailbox in boxes {
        let file = found
            .iter()
            .find(|(path, _)| *path == mailbox.path)
            .map(|(_, file)| file)
            .ok_or_else(|| {
                CoreError::Invalid(format!(
                    "this export has no mailbox {}: choose the export the import started from",
                    mailbox.path.join("/")
                ))
            })?;
        tx.execute(
            "UPDATE import_mailboxes SET file = ?2 WHERE id = ?1",
            params![mailbox.id, file.to_string_lossy()],
        )?;
    }
    tx.execute(
        "UPDATE imports SET source = ?2 WHERE id = ?1",
        params![id, source],
    )?;
    tx.commit()?;
    Ok(())
}

/// Where a skipped email is in the export, to save it as a file.
pub fn item_source(conn: &Connection, item: ImportItemId) -> Result<(PathBuf, Span)> {
    conn.query_row(
        "SELECT m.file, i.byte_start, i.byte_len FROM import_items i
         JOIN import_mailboxes m ON m.id = i.mailbox_id WHERE i.id = ?1",
        [item],
        |r| {
            Ok((
                PathBuf::from(r.get::<_, String>(0)?),
                Span {
                    offset: r.get::<_, i64>(1)? as u64,
                    len: r.get::<_, i64>(2)? as u64,
                },
            ))
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound("that email".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{accounts, Db};
    use crate::import::LabelStyle;

    #[test]
    fn an_email_over_gmails_limit_is_skipped_and_left_out_of_the_bytes() {
        let db = Db::open_in_memory().unwrap();
        let account = accounts::upsert(
            &db.conn(),
            &accounts::NewAccount {
                google_sub: "a",
                email: "maya.chen@x.example",
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id;
        let new = NewImport {
            account_id: account,
            source: "/exports/Inbox.mbox".into(),
            mailboxes: vec![vec!["Inbox".into()]],
            options: ImportOptions {
                labels: LabelStyle::Nested,
                top_to_inbox: true,
                mark_read: true,
            },
        };
        let mut conn = db.conn();
        let id = create(
            &mut conn,
            &new,
            &[(vec!["Inbox".into()], "/exports/Inbox.mbox/mbox".into())],
        )
        .unwrap();
        let mailbox = mailboxes(&conn, id).unwrap()[0].id;
        let email = |offset, len| Found {
            span: Span { offset, len },
            digest: [offset as u8; 32],
        };
        add_items(
            &mut conn,
            id,
            mailbox,
            0,
            &[email(0, 100), email(200, MAX_EMAIL + 1)],
        )
        .unwrap();
        let progress = progress(&conn, id).unwrap();
        assert_eq!((progress.emails, progress.skipped), (2, 1));
        assert_eq!((progress.bytes, progress.bytes_done), (100, 0));
        assert_eq!(progress.source_name, "Inbox.mbox");
        let skipped = skipped(&conn, id).unwrap();
        assert_eq!(skipped[0].reason, SkipReason::TooLarge);
        assert_eq!(skipped[0].subject, None);
    }
}
