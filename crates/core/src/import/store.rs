//! The cache's record of imports (`MIGRATION_V42`).

use std::path::{Path, PathBuf};

use mail_parser::MessageParser;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::mbox::{self, Found, Span};
use super::{
    is_top_inbox, label_for, ImportOptions, ImportProgress, ImportState, MailboxProgress,
    NewImport, PauseReason, SkipReason, SkippedEmail, MAX_EMAIL,
};
use crate::db::{now_millis, Db};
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
        PauseReason::LabelRefused => "label_refused",
    }
}

fn parse_reason(text: &str) -> PauseReason {
    match text {
        "source_missing" => PauseReason::SourceMissing,
        "sign_in" => PauseReason::SignIn,
        "label_refused" => PauseReason::LabelRefused,
        _ => PauseReason::Asked,
    }
}

fn skip_str(reason: SkipReason) -> &'static str {
    match reason {
        SkipReason::TooLarge => "too_large",
        SkipReason::Refused => "refused",
        SkipReason::NoSender => "no_sender",
        SkipReason::Empty => "empty",
    }
}

fn parse_skip(text: &str) -> SkipReason {
    match text {
        "too_large" => SkipReason::TooLarge,
        "no_sender" => SkipReason::NoSender,
        "empty" => SkipReason::Empty,
        _ => SkipReason::Refused,
    }
}

fn json_error(e: serde_json::Error) -> CoreError {
    CoreError::Other(format!("import record: {e}"))
}

/// What's kept in `imports.options_json`: the person's choices, and for a
/// test run, the pause per email (`run::test_run_from_env`).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredOptions {
    #[serde(flatten)]
    options: ImportOptions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    test_run_ms: Option<u64>,
}

fn stored_options(json: &str) -> Result<StoredOptions> {
    serde_json::from_str(json).map_err(json_error)
}

/// An import's own row.
#[derive(Debug, Clone)]
pub(crate) struct ImportRow {
    pub account_id: AccountId,
    pub options: ImportOptions,
    /// A test run, with its pause per email: nothing goes to Gmail.
    pub test_run: Option<std::time::Duration>,
    pub state: ImportState,
    /// The export has been read and every email recorded.
    pub prepared: bool,
}

pub(crate) fn import(conn: &Connection, id: ImportId) -> Result<ImportRow> {
    conn.query_row(
        "SELECT account_id, options_json, state, prepared FROM imports WHERE id = ?1",
        [id],
        |r| {
            Ok((
                r.get::<_, AccountId>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("import {}", id.0)))
    .and_then(|(account_id, options, state, prepared)| {
        let stored = stored_options(&options)?;
        Ok(ImportRow {
            account_id,
            options: stored.options,
            test_run: stored.test_run_ms.map(std::time::Duration::from_millis),
            state: parse_state(&state),
            prepared,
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
    /// Whether it's still to be gone through: every mailbox until the
    /// import first ends (so each named one gets its label, even if none
    /// of its emails can go), then only one with emails pending or begun
    /// (one taken up again from the report).
    pub left: bool,
}

/// Records a new import of these mailboxes, still to be prepared. Only one
/// import is kept at a time: a new one waits until the last one's report is
/// closed.
pub(crate) fn create(
    conn: &mut Connection,
    new: &NewImport,
    mailboxes: &[super::export::FoundMailbox],
    test_run: Option<std::time::Duration>,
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
            serde_json::to_string(&StoredOptions {
                options: new.options,
                test_run_ms: test_run.map(|d| d.as_millis() as u64),
            })
            .map_err(json_error)?,
            now_millis()
        ],
    )?;
    let id = ImportId(tx.last_insert_rowid());
    for (position, m) in mailboxes.iter().enumerate() {
        tx.execute(
            "INSERT INTO import_mailboxes (import_id, position, path_json, file, label, inbox)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id,
                position as i64,
                serde_json::to_string(&m.path).map_err(json_error)?,
                m.file.to_string_lossy(),
                // A part of a split mailbox goes where its first part goes.
                label_for(&m.label_path, new.options.labels),
                is_top_inbox(&m.label_path),
            ],
        )?;
    }
    tx.commit()?;
    Ok(id)
}

pub(crate) fn mailboxes(conn: &Connection, id: ImportId) -> Result<Vec<MailboxRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, path_json, file, label, inbox, label_id,
                CASE WHEN (SELECT finished_at FROM imports WHERE id = ?1) IS NULL THEN 1
                     ELSE EXISTS (SELECT 1 FROM import_items i
                                  WHERE i.mailbox_id = import_mailboxes.id
                                  AND i.state IN ('pending', 'sending')) END
         FROM import_mailboxes WHERE import_id = ?1 ORDER BY position",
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
                r.get::<_, bool>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(id, path, file, label, inbox, label_id, left)| {
            Ok(MailboxRow {
                id,
                path: serde_json::from_str(&path).map_err(json_error)?,
                file: PathBuf::from(file),
                label,
                inbox,
                label_id,
                left,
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

/// Forgets the labels found for an import's mailboxes, so they're looked
/// up again (one may have been deleted or renamed in Gmail meanwhile).
pub(crate) fn clear_label_ids(conn: &Connection, id: ImportId) -> Result<()> {
    conn.execute(
        "UPDATE import_mailboxes SET label_id = NULL WHERE import_id = ?1",
        [id],
    )?;
    Ok(())
}

/// Forgets what an earlier, unfinished preparation found.
pub(crate) fn clear_items(conn: &Connection, id: ImportId) -> Result<()> {
    conn.execute("DELETE FROM import_items WHERE import_id = ?1", [id])?;
    conn.execute(
        "UPDATE import_mailboxes SET emails = 0, bytes = 0, done = 0, skipped = 0, bytes_done = 0
         WHERE import_id = ?1",
        [id],
    )?;
    conn.execute(
        "UPDATE imports SET prepared = 0, prepared_bytes = 0 WHERE id = ?1",
        [id],
    )?;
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
    let too_large: Vec<&Found> = found.iter().filter(|e| e.span.len > MAX_EMAIL).collect();
    let bytes: u64 = found
        .iter()
        .filter(|e| e.span.len <= MAX_EMAIL)
        .map(|e| e.span.len)
        .sum();
    tx.execute(
        "UPDATE import_mailboxes SET emails = emails + ?2, bytes = bytes + ?3,
                skipped = skipped + ?4 WHERE id = ?1",
        params![
            mailbox,
            found.len() as i64,
            bytes as i64,
            too_large.len() as i64
        ],
    )?;
    tx.commit()?;
    Ok(())
}

/// The export has been read in full: every email is recorded.
pub(crate) fn set_prepared_done(conn: &Connection, id: ImportId) -> Result<()> {
    conn.execute("UPDATE imports SET prepared = 1 WHERE id = ?1", [id])?;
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
    detail: Option<&str>,
) -> Result<()> {
    let finished = matches!(state, ImportState::Done | ImportState::Stopped).then(now_millis);
    // Only an import that has ended has a finish time, and it keeps the
    // first one: one email imported later from its report
    // ([`import_with_stand_in`]) doesn't make it seem to have taken longer.
    conn.execute(
        "UPDATE imports SET state = ?2, pause_reason = ?3, pause_detail = ?4,
                finished_at = COALESCE(finished_at, ?5)
         WHERE id = ?1",
        params![
            id,
            state_str(state),
            reason.map(reason_str),
            detail,
            finished
        ],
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
    /// The person asked for it to be imported with a stand-in sender
    /// (`sender::STAND_IN`), as it has none.
    pub add_sender: bool,
}

/// The next email to import, in the export's order.
pub(crate) fn next_item(conn: &Connection, id: ImportId) -> Result<Option<ItemRow>> {
    Ok(conn
        .query_row(
            "SELECT id, mailbox_id, byte_start, byte_len, digest, add_sender FROM import_items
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
                    add_sender: r.get(5)?,
                })
            },
        )
        .optional()?)
}

/// An upload begun for an email and not yet known to have ended.
pub(crate) struct Upload {
    pub url: String,
    /// Begun with the email as the run now shapes it (one sender); an
    /// earlier version sent it as read from the export.
    pub shaped: bool,
}

/// The upload begun for this email in the account and not yet known to
/// have ended, by this import or an earlier one.
pub(crate) fn upload(
    conn: &Connection,
    account: AccountId,
    digest: &[u8],
) -> Result<Option<Upload>> {
    Ok(conn
        .query_row(
            "SELECT upload_url, shaped FROM import_uploads WHERE account_id = ?1 AND digest = ?2",
            params![account, digest],
            |r| {
                Ok(Upload {
                    url: r.get(0)?,
                    shaped: r.get(1)?,
                })
            },
        )
        .optional()?)
}

/// Gmail gave the email an upload address: from now on it may have it.
pub(crate) fn mark_sending(
    conn: &mut Connection,
    account: AccountId,
    item: ImportItemId,
    digest: &[u8],
    upload_url: &str,
) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO import_uploads (account_id, digest, upload_url, shaped) VALUES (?1, ?2, ?3, 1)
         ON CONFLICT (account_id, digest) DO UPDATE SET upload_url = excluded.upload_url, shaped = 1",
        params![account, digest, upload_url],
    )?;
    tx.execute(
        "UPDATE import_items SET state = 'sending' WHERE id = ?1 AND state IN ('pending', 'sending')",
        [item],
    )?;
    tx.commit()?;
    Ok(())
}

/// Forgets an upload Gmail no longer has (it expired) or that must start
/// again (its labels changed): the email is sent afresh.
pub(crate) fn forget_upload(conn: &Connection, account: AccountId, digest: &[u8]) -> Result<()> {
    conn.execute(
        "DELETE FROM import_uploads WHERE account_id = ?1 AND digest = ?2",
        params![account, digest],
    )?;
    Ok(())
}

/// Moves an email still to send to `state` and adds it to its mailbox's
/// counts. False when it isn't one still to send (anymore), so a late
/// answer can't count it twice or change another import.
fn finish_item(
    tx: &rusqlite::Transaction<'_>,
    import: ImportId,
    item: ImportItemId,
    set: &str,
    values: &[&dyn rusqlite::ToSql],
    counter: &str,
) -> Result<bool> {
    let mut all: Vec<&dyn rusqlite::ToSql> = vec![&item, &import];
    all.extend_from_slice(values);
    let changed = tx.execute(
        &format!(
            "UPDATE import_items SET {set}
             WHERE id = ?1 AND import_id = ?2 AND state IN ('pending', 'sending')"
        ),
        all.as_slice(),
    )?;
    if changed == 0 {
        return Ok(false);
    }
    tx.execute(
        &format!(
            "UPDATE import_mailboxes SET {counter} = {counter} + 1,
                    bytes_done = bytes_done + (SELECT byte_len FROM import_items WHERE id = ?1)
             WHERE id = (SELECT mailbox_id FROM import_items WHERE id = ?1)"
        ),
        [item],
    )?;
    Ok(true)
}

/// The email is in Gmail as `gmail_id`; the account's record keeps it.
pub(crate) fn mark_done(
    conn: &mut Connection,
    account: AccountId,
    import: ImportId,
    item: ImportItemId,
    digest: &[u8],
    gmail_id: &str,
) -> Result<()> {
    let tx = conn.transaction()?;
    if !finish_item(
        &tx,
        import,
        item,
        "state = 'done', gmail_id = ?3",
        &[&gmail_id],
        "done",
    )? {
        return Ok(());
    }
    tx.execute(
        "DELETE FROM import_uploads WHERE account_id = ?1 AND digest = ?2",
        params![account, digest],
    )?;
    tx.execute(
        "INSERT INTO imported_emails (account_id, digest, gmail_message_id) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, digest) DO UPDATE SET gmail_message_id = excluded.gmail_message_id",
        params![account, digest, gmail_id],
    )?;
    tx.commit()?;
    Ok(())
}

/// A test run's email counts as done, with only this import's own
/// counts changed: the account's record of emails in Gmail and any upload
/// begun earlier are left as they are, so a real import later finds what
/// it would have found without the test run.
pub(crate) fn mark_test_done(
    conn: &mut Connection,
    import: ImportId,
    item: ImportItemId,
    stand_in: &str,
) -> Result<()> {
    let tx = conn.transaction()?;
    finish_item(
        &tx,
        import,
        item,
        "state = 'done', gmail_id = ?3",
        &[&stand_in],
        "done",
    )?;
    tx.commit()?;
    Ok(())
}

/// Records that Gmail has the email (an upload found finished), without
/// marking it done: its labels are reconciled next, as for any email the
/// account already has, and if that fails the ID isn't lost.
pub(crate) fn remember_import(
    conn: &mut Connection,
    account: AccountId,
    digest: &[u8],
    gmail_id: &str,
) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO imported_emails (account_id, digest, gmail_message_id) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, digest) DO UPDATE SET gmail_message_id = excluded.gmail_message_id",
        params![account, digest, gmail_id],
    )?;
    tx.execute(
        "DELETE FROM import_uploads WHERE account_id = ?1 AND digest = ?2",
        params![account, digest],
    )?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn mark_skipped(
    conn: &mut Connection,
    import: ImportId,
    item: ImportItemId,
    reason: SkipReason,
    detail: Option<&str>,
) -> Result<()> {
    let tx = conn.transaction()?;
    finish_item(
        &tx,
        import,
        item,
        "state = 'skipped', skip_reason = ?3, skip_detail = ?4",
        &[&skip_str(reason), &detail],
        "skipped",
    )?;
    tx.commit()?;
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
/// Read from the running counts kept with each mailbox, so it costs the
/// same however large the import.
pub fn progress(conn: &Connection, id: ImportId) -> Result<ImportProgress> {
    let (account_id, source, state, reason, detail, prepared, started, finished, options, read) =
        conn.query_row(
            "SELECT account_id, source, state, pause_reason, pause_detail, prepared_bytes,
                    started_at, finished_at, options_json, prepared
             FROM imports WHERE id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, AccountId>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, i64>(6)?,
                    r.get::<_, Option<i64>>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, bool>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| CoreError::NotFound(format!("import {}", id.0)))?;
    let mut stmt = conn.prepare(
        "SELECT path_json, label, emails, done, skipped, bytes, bytes_done
         FROM import_mailboxes WHERE import_id = ?1 ORDER BY position",
    )?;
    let counted = stmt
        .query_map([id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let state = parse_state(&state);
    let test_run = stored_options(&options)?.test_run_ms.is_some();
    // Emails that are copies of one another went to Gmail as one email
    // (the same Gmail ID): counted once the import has ended, for its
    // report. A test run has no Gmail IDs; its emails count as sent.
    let in_gmail = if matches!(state, ImportState::Done | ImportState::Stopped) && !test_run {
        let distinct: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT gmail_id) FROM import_items
             WHERE import_id = ?1 AND state = 'done'",
            [id],
            |r| r.get(0),
        )?;
        Some(distinct as u32)
    } else {
        None
    };
    let mut progress = ImportProgress {
        id,
        account_id,
        source_name: mbox::file_name(Path::new(&source)),
        state,
        pause_reason: reason.as_deref().map(parse_reason),
        pause_detail: detail,
        waiting: false,
        emails: 0,
        done: 0,
        skipped: 0,
        in_gmail: 0,
        bytes: 0,
        bytes_done: 0,
        current: None,
        mailboxes: Vec::new(),
        prepared_bytes: prepared as u64,
        prepared: read,
        started_at: started,
        finished_at: finished,
        test_run,
    };
    for (path, label, emails, done, skipped, bytes, bytes_done) in counted {
        progress.emails += emails as u32;
        progress.done += done as u32;
        progress.skipped += skipped as u32;
        progress.bytes += bytes as u64;
        progress.bytes_done += bytes_done as u64;
        progress.mailboxes.push(MailboxProgress {
            path: serde_json::from_str(&path).map_err(json_error)?,
            label,
            emails: emails as u32,
            done: done as u32,
            skipped: skipped as u32,
        });
    }
    progress.in_gmail = in_gmail.unwrap_or(progress.done);
    Ok(progress)
}

/// Queues a skipped email that has no sender to be imported with a
/// stand-in one (`sender::STAND_IN`), as the person asked from the report,
/// and returns its import, to run again. Only an import that finished
/// (not one stopped partway, which would send the rest too), and only an
/// email skipped for having no sender. Its finish time is kept
/// (`set_state`).
pub fn import_with_stand_in(conn: &mut Connection, item: ImportItemId) -> Result<ImportId> {
    let tx = conn.transaction()?;
    let (import_id, state, reason, options): (ImportId, String, Option<String>, String) = tx
        .query_row(
            "SELECT i.import_id, m.state, i.skip_reason, m.options_json
             FROM import_items i JOIN imports m ON m.id = i.import_id
             WHERE i.id = ?1 AND i.state = 'skipped'",
            [item],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| CoreError::NotFound("that email isn't waiting to be imported".into()))?;
    if parse_state(&state) != ImportState::Done {
        return Err(CoreError::Invalid(
            "only a finished import can import an email again".into(),
        ));
    }
    // A test run sends nothing, so it has nothing to import anyway.
    if stored_options(&options)?.test_run_ms.is_some() {
        return Err(CoreError::Invalid(
            "a test run doesn't import emails".into(),
        ));
    }
    if reason.as_deref().map(parse_skip) != Some(SkipReason::NoSender) {
        return Err(CoreError::Invalid(
            "only an email with no sender can be imported this way".into(),
        ));
    }
    tx.execute(
        "UPDATE import_mailboxes SET skipped = skipped - 1,
                bytes_done = bytes_done - (SELECT byte_len FROM import_items WHERE id = ?1)
         WHERE id = (SELECT mailbox_id FROM import_items WHERE id = ?1)",
        [item],
    )?;
    tx.execute(
        "UPDATE import_items SET state = 'pending', skip_reason = NULL, skip_detail = NULL,
                add_sender = 1
         WHERE id = ?1",
        [item],
    )?;
    // Paused, so the run takes it up (a finished one has nothing to do).
    tx.execute(
        "UPDATE imports SET state = 'paused', pause_reason = ?2, pause_detail = NULL WHERE id = ?1",
        params![import_id, reason_str(PauseReason::Asked)],
    )?;
    tx.commit()?;
    Ok(import_id)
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

/// Records an import whose task was cut off while preparing or running as
/// paused (for the person to resume), so it never shows as running with
/// nothing behind it.
pub fn pause_unfinished(conn: &Connection, id: ImportId) -> Result<()> {
    conn.execute(
        "UPDATE imports SET state = 'paused', pause_reason = ?2, pause_detail = NULL
         WHERE id = ?1 AND state IN ('preparing', 'running')",
        params![id, reason_str(PauseReason::Asked)],
    )?;
    Ok(())
}

/// The emails an import skipped, for its report. Their subjects and
/// senders are read from the export after the cache is let go, and only
/// from an email whose bytes still match its fingerprint (an export
/// replaced since shows none rather than another email's). Run it off the
/// async threads: it reads every skipped email in full.
pub fn skipped(db: &Db, id: ImportId) -> Result<Vec<SkippedEmail>> {
    let rows = {
        let conn = db.conn();
        let boxes = mailboxes(&conn, id)?;
        let mut stmt = conn.prepare(
            "SELECT id, mailbox_id, byte_start, byte_len, digest, skip_reason, skip_detail
             FROM import_items
             WHERE import_id = ?1 AND state = 'skipped' ORDER BY position",
        )?;
        let rows = stmt
            .query_map([id], |r| {
                Ok((
                    r.get::<_, ImportItemId>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Vec<u8>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter()
            .map(|(item, mailbox, start, len, digest, reason, detail)| {
                let found = boxes.iter().find(|b| b.id == mailbox);
                (
                    item,
                    found.map(|b| (b.file.clone(), b.path.clone())),
                    Span {
                        offset: start as u64,
                        len: len as u64,
                    },
                    digest,
                    reason,
                    detail,
                )
            })
            .collect::<Vec<_>>()
    };
    Ok(rows
        .into_iter()
        .map(|(item, mailbox, span, digest, reason, detail)| {
            let (subject, from, date) = mailbox
                .as_ref()
                .filter(|(file, _)| mbox::check(file, span, &digest).is_ok())
                .and_then(|(file, _)| mbox::read_start(file, span, HEADER_BYTES).ok())
                .map(|raw| summary(&raw))
                .unwrap_or_default();
            SkippedEmail {
                id: item,
                mailbox: mailbox.map(|(_, path)| path).unwrap_or_default(),
                subject,
                from,
                date,
                bytes: span.len,
                reason: reason
                    .as_deref()
                    .map(parse_skip)
                    .unwrap_or(SkipReason::Refused),
                detail,
            }
        })
        .collect())
}

/// An email's place in its mbox file and the fingerprint of its bytes.
pub(crate) type Located = (Span, Vec<u8>);

/// The first email recorded for each of an import's mailboxes (none for a
/// mailbox not read yet), to check a new place holds the same export.
pub(crate) fn first_emails(
    conn: &Connection,
    id: ImportId,
) -> Result<Vec<(MailboxRow, Option<Located>)>> {
    let mut out = Vec::new();
    for mailbox in mailboxes(conn, id)? {
        let first = conn
            .query_row(
                "SELECT byte_start, byte_len, digest FROM import_items
                 WHERE mailbox_id = ?1 ORDER BY position LIMIT 1",
                [mailbox.id],
                |r| {
                    Ok((
                        Span {
                            offset: r.get::<_, i64>(0)? as u64,
                            len: r.get::<_, i64>(1)? as u64,
                        },
                        r.get::<_, Vec<u8>>(2)?,
                    ))
                },
            )
            .optional()?;
        out.push((mailbox, first));
    }
    Ok(out)
}

/// Points an import at its export's new place: `files` are its mailboxes'
/// new mbox files, by mailbox.
pub(crate) fn relocate(
    conn: &mut Connection,
    id: ImportId,
    source: &str,
    files: &[(i64, PathBuf)],
) -> Result<()> {
    let tx = conn.transaction()?;
    for (mailbox, file) in files {
        tx.execute(
            "UPDATE import_mailboxes SET file = ?2 WHERE id = ?1 AND import_id = ?3",
            params![mailbox, file.to_string_lossy(), id],
        )?;
    }
    tx.execute(
        "UPDATE imports SET source = ?2 WHERE id = ?1",
        params![id, source],
    )?;
    tx.commit()?;
    Ok(())
}

/// The account an import's email is imported into.
pub fn item_account(conn: &Connection, item: ImportItemId) -> Result<AccountId> {
    conn.query_row(
        "SELECT m.account_id FROM import_items i JOIN imports m ON m.id = i.import_id
         WHERE i.id = ?1",
        [item],
        |r| r.get(0),
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound("that email".into()))
}

/// Where a skipped email is in the export, and its fingerprint, to save
/// it as a file ([`mbox::read_checked`], read without the cache's lock).
pub fn skipped_email(conn: &Connection, item: ImportItemId) -> Result<(PathBuf, Span, Vec<u8>)> {
    conn.query_row(
        "SELECT m.file, i.byte_start, i.byte_len, i.digest FROM import_items i
         JOIN import_mailboxes m ON m.id = i.mailbox_id
         WHERE i.id = ?1 AND i.state = 'skipped'",
        [item],
        |r| {
            Ok((
                PathBuf::from(r.get::<_, String>(0)?),
                Span {
                    offset: r.get::<_, i64>(1)? as u64,
                    len: r.get::<_, i64>(2)? as u64,
                },
                r.get::<_, Vec<u8>>(3)?,
            ))
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound("that email".into()))
}

/// Saves the email at `span` into `dir` as an `.eml` file named after its
/// subject, and returns where. It is copied a line at a time into a hidden
/// file in `dir` and given its name only once its bytes matched the
/// fingerprint, so an email of any size takes little memory and a replaced
/// export leaves nothing behind. Run it off the async threads.
pub fn save_email(path: &Path, span: Span, fingerprint: &[u8], dir: &Path) -> Result<PathBuf> {
    let failed = |e: std::io::Error| CoreError::Other(format!("could not save the email: {e}"));
    let mut temp = tempfile::Builder::new()
        .prefix(".import-")
        .suffix(".partial")
        .tempfile_in(dir)
        .map_err(failed)?;
    {
        let mut out = std::io::BufWriter::new(temp.as_file_mut());
        mbox::copy_checked(path, span, fingerprint, &mut out)?;
        std::io::Write::flush(&mut out).map_err(failed)?;
    }
    let (subject, _, _) = summary(&mbox::read_start(path, span, HEADER_BYTES)?);
    let name = crate::mail::original::file_name(subject.as_deref());
    let target = crate::attachments::unique_path(dir, &name);
    temp.persist_noclobber(&target)
        .map_err(|e| failed(e.error))?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{accounts, Db};
    use crate::import::LabelStyle;

    #[test]
    fn options_saved_before_test_runs_still_load() {
        let stored =
            stored_options(r#"{"labels":"nested","topToInbox":true,"markRead":true}"#).unwrap();
        assert_eq!(stored.test_run_ms, None);
        assert_eq!(
            stored.options,
            ImportOptions {
                labels: LabelStyle::Nested,
                top_to_inbox: true,
                mark_read: true,
            }
        );
        let test_run = stored_options(
            r#"{"labels":"flat","topToInbox":false,"markRead":false,"testRunMs":0}"#,
        )
        .unwrap();
        assert_eq!(test_run.test_run_ms, Some(0));
    }

    #[test]
    fn a_part_of_a_split_mailbox_goes_where_its_first_part_goes() {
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
        let found = |path: &[&str], label_path: &[&str], part| super::super::export::FoundMailbox {
            path: path.iter().map(|s| s.to_string()).collect(),
            label_path: label_path.iter().map(|s| s.to_string()).collect(),
            file: format!("/exports/{}.mbox/mbox", path.join("/")).into(),
            part,
        };
        let chosen = [
            found(&["Inbox"], &["Inbox"], None),
            found(&["Inbox 2"], &["Inbox"], Some(2)),
            found(&["Inbox", "Clients 2"], &["Inbox", "Clients"], Some(2)),
        ];
        let new = NewImport {
            account_id: account,
            source: "/exports".into(),
            mailboxes: chosen.iter().map(|m| m.path.clone()).collect(),
            options: ImportOptions {
                labels: LabelStyle::Nested,
                top_to_inbox: true,
                mark_read: false,
            },
        };
        let mut conn = db.conn();
        let id = create(&mut conn, &new, &chosen, None).unwrap();
        let rows: Vec<(Vec<String>, Option<String>, bool)> = mailboxes(&conn, id)
            .unwrap()
            .into_iter()
            .map(|m| (m.path, m.label, m.inbox))
            .collect();
        assert_eq!(
            rows,
            [
                (vec!["Inbox".to_string()], None, true),
                (vec!["Inbox 2".to_string()], None, true),
                (
                    vec!["Inbox".to_string(), "Clients 2".to_string()],
                    Some("Clients".to_string()),
                    false
                ),
            ]
        );
    }

    #[test]
    fn a_mailbox_of_only_skipped_emails_is_gone_through_until_the_import_ends() {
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
            mailboxes: vec![vec!["Inbox".into(), "Clients".into()]],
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
            &[super::super::export::FoundMailbox {
                path: vec!["Inbox".into(), "Clients".into()],
                label_path: vec!["Inbox".into(), "Clients".into()],
                file: "/exports/Inbox.mbox/Clients.mbox/mbox".into(),
                part: None,
            }],
            None,
        )
        .unwrap();
        let mailbox = mailboxes(&conn, id).unwrap()[0].id;
        add_items(
            &mut conn,
            id,
            mailbox,
            0,
            &[Found {
                span: Span {
                    offset: 0,
                    len: MAX_EMAIL + 1,
                },
                digest: [1; 32],
            }],
        )
        .unwrap();
        // Nothing of it can go, but its label is still made.
        assert!(mailboxes(&conn, id).unwrap()[0].left);
        set_state(&conn, id, ImportState::Done, None, None).unwrap();
        assert!(!mailboxes(&conn, id).unwrap()[0].left);
    }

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
            &[super::super::export::FoundMailbox {
                path: vec!["Inbox".into()],
                label_path: vec!["Inbox".into()],
                file: "/exports/Inbox.mbox/mbox".into(),
                part: None,
            }],
            None,
        )
        .unwrap();
        let mailbox = mailboxes(&conn, id).unwrap()[0].id;
        // A task cut off mid-run (an account being removed) is left
        // paused, never running with nothing behind it; a finished one stays.
        set_state(&conn, id, ImportState::Running, None, None).unwrap();
        pause_unfinished(&conn, id).unwrap();
        assert_eq!(import(&conn, id).unwrap().state, ImportState::Paused);
        set_state(&conn, id, ImportState::Done, None, None).unwrap();
        pause_unfinished(&conn, id).unwrap();
        assert_eq!(import(&conn, id).unwrap().state, ImportState::Done);
        set_state(&conn, id, ImportState::Running, None, None).unwrap();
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
        drop(conn);
        let skipped = skipped(&db, id).unwrap();
        assert_eq!(skipped[0].reason, SkipReason::TooLarge);
        assert_eq!(skipped[0].subject, None);
    }
}
