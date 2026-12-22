//! Running an import: reading the export once to find and fingerprint each
//! email ("preparing"), making the labels, then sending the emails one at a
//! time, in the export's order. One at a time keeps to the account's quota
//! (`messages.import` costs 25 units, so the pacer allows about three a
//! second) and lets a stop land between two emails.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;

use mail_parser::MessageParser;

use super::store::{self, MailboxRow};
use super::{
    export, mbox, parents, CurrentEmail, ImportId, ImportProgress, ImportState, NewImport,
    PauseReason, SkipReason,
};
use crate::db::Db;
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;

/// Hears where the import stands, after each email and each piece of a
/// large one.
pub type Report = Arc<dyn Fn(ImportProgress) + Send + Sync>;

/// What the person asked a running import to do. Checked between emails
/// (and while waiting for Gmail), so a pause or stop lands within one email.
#[derive(Debug, Default)]
pub struct Control(AtomicU8);

const GO: u8 = 0;
const PAUSE: u8 = 1;
const STOP: u8 = 2;

impl Control {
    pub fn pause(&self) {
        let _ = self
            .0
            .compare_exchange(GO, PAUSE, Ordering::SeqCst, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        self.0.store(STOP, Ordering::SeqCst);
    }

    fn asked(&self) -> u8 {
        self.0.load(Ordering::SeqCst)
    }
}

/// Records a new import: finds the chosen mailboxes in the export and
/// checks the choice. The caller then runs it ([`run`]).
pub fn create(db: &Db, new: &NewImport) -> Result<ImportId> {
    let source = std::path::Path::new(&new.source);
    let found = export::find(source)?;
    let chosen: Vec<_> = found
        .into_iter()
        .filter(|m| new.mailboxes.contains(&m.path))
        .map(|m| (m.path, m.file))
        .collect();
    if chosen.is_empty() {
        return Err(CoreError::Invalid("choose at least one mailbox".into()));
    }
    store::create(&mut db.conn(), new, &chosen)
}

/// Marks a paused import stopped (one that's running stops through its
/// [`Control`]).
pub fn mark_stopped(db: &Db, id: ImportId) -> Result<()> {
    store::set_state(&db.conn(), id, ImportState::Stopped, None)
}

/// Points a paused import at its export's new place, checking that every
/// mailbox it imports is there.
pub fn relocate(db: &Db, id: ImportId, source: &str) -> Result<()> {
    let found: Vec<_> = export::find(std::path::Path::new(source))?
        .into_iter()
        .map(|m| (m.path, m.file))
        .collect();
    store::relocate(&mut db.conn(), id, source, &found)
}

/// Why a step couldn't finish.
enum Stop {
    /// Gmail can't be reached or is busy: wait, then try the same email.
    Wait,
    /// The account must sign in again.
    SignIn,
    /// The export isn't where it was.
    SourceMissing,
    /// Something here broke (the cache): end the run; it goes on at the
    /// next start.
    Fatal(CoreError),
}

impl From<CoreError> for Stop {
    fn from(e: CoreError) -> Self {
        match e {
            CoreError::Auth(_) | CoreError::MissingMailPermission(_) => Stop::SignIn,
            CoreError::Db(_) | CoreError::Other(_) | CoreError::Invalid(_) => Stop::Fatal(e),
            _ => Stop::Wait,
        }
    }
}

/// Gmail's answer when it refuses an email for what it is (malformed, too
/// large), which a retry won't change. Anything else is waited out.
fn refusal(e: &CoreError) -> Option<String> {
    match e {
        CoreError::Api {
            status: 400 | 413 | 415 | 422,
            message,
        } => Some(message.clone()),
        _ => None,
    }
}

/// How long to wait before trying Gmail again after `failures` in a row:
/// 15 seconds, doubling, at most five minutes.
fn backoff(failures: u32) -> Duration {
    Duration::from_secs((15u64 << failures.saturating_sub(1).min(5)).min(300))
}

fn emit(db: &Db, id: ImportId, current: Option<CurrentEmail>, waiting: bool, report: &Report) {
    let progress = store::progress(&db.conn(), id);
    if let Ok(mut progress) = progress {
        if let Some(c) = &current {
            progress.bytes_done += c.sent;
        }
        progress.current = current;
        progress.waiting = waiting;
        report(progress);
    }
}

fn set_state(
    db: &Db,
    id: ImportId,
    state: ImportState,
    reason: Option<PauseReason>,
    report: &Report,
) -> Result<()> {
    store::set_state(&db.conn(), id, state, reason)?;
    emit(db, id, None, false, report);
    Ok(())
}

/// Runs (or goes on with) an import until it's done, paused or stopped.
/// Errors are the cache's own; everything about Gmail or the export ends
/// in a state the progress shows.
pub async fn run(
    db: Arc<Db>,
    gmail: GmailClient,
    id: ImportId,
    control: Arc<Control>,
    report: Report,
) -> Result<()> {
    let row = store::import(&db.conn(), id)?;
    if matches!(row.state, ImportState::Done | ImportState::Stopped) {
        return Ok(());
    }
    let boxes = store::mailboxes(&db.conn(), id)?;
    if boxes.iter().any(|b| !b.file.is_file()) {
        return set_state(
            &db,
            id,
            ImportState::Paused,
            Some(PauseReason::SourceMissing),
            &report,
        );
    }
    if row.state == ImportState::Preparing {
        store::set_state(&db.conn(), id, ImportState::Preparing, None)?;
        let prepared = {
            let db = db.clone();
            let boxes = boxes.clone();
            let report = report.clone();
            tokio::task::spawn_blocking(move || prepare(&db, id, &boxes, &report))
                .await
                .map_err(|e| CoreError::Other(format!("preparing the import: {e}")))?
        };
        if let Err(e) = prepared {
            // An export that can't be read now (moved during the read).
            if boxes.iter().any(|b| !b.file.is_file()) {
                return set_state(
                    &db,
                    id,
                    ImportState::Paused,
                    Some(PauseReason::SourceMissing),
                    &report,
                );
            }
            return Err(e);
        }
    }
    set_state(&db, id, ImportState::Running, None, &report)?;
    let mut failures = 0u32;
    loop {
        match control.asked() {
            PAUSE => {
                return set_state(
                    &db,
                    id,
                    ImportState::Paused,
                    Some(PauseReason::Asked),
                    &report,
                )
            }
            STOP => return set_state(&db, id, ImportState::Stopped, None, &report),
            _ => {}
        }
        let step = match ensure_labels(&db, &gmail, id).await {
            Ok(boxes) => {
                // Bound first: a lock taken in the `match` header would be
                // held across the send's awaits.
                let next = store::next_item(&db.conn(), id)?;
                match next {
                    Some(item) => send_one(&db, &gmail, id, &row, &boxes, item, &report).await,
                    None => return set_state(&db, id, ImportState::Done, None, &report),
                }
            }
            Err(stop) => Err(stop),
        };
        match step {
            Ok(()) => failures = 0,
            Err(Stop::Wait) => {
                failures += 1;
                emit(&db, id, None, true, &report);
                let until = tokio::time::Instant::now() + backoff(failures);
                while tokio::time::Instant::now() < until && control.asked() == GO {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            }
            Err(Stop::SignIn) => {
                return set_state(
                    &db,
                    id,
                    ImportState::Paused,
                    Some(PauseReason::SignIn),
                    &report,
                )
            }
            Err(Stop::SourceMissing) => {
                return set_state(
                    &db,
                    id,
                    ImportState::Paused,
                    Some(PauseReason::SourceMissing),
                    &report,
                )
            }
            Err(Stop::Fatal(e)) => return Err(e),
        }
    }
}

/// Reads each chosen mailbox once, recording every email's place and
/// fingerprint. Run off the async threads: an export can be gigabytes.
fn prepare(db: &Db, id: ImportId, boxes: &[MailboxRow], report: &Report) -> Result<()> {
    store::clear_items(&db.conn(), id)?;
    let mut position = 0i64;
    let mut read_before = 0u64;
    for mailbox in boxes {
        let found = mbox::scan(&mailbox.file, true, |pos| {
            let _ = store::set_prepared(&db.conn(), id, read_before + pos);
            emit(db, id, None, false, report);
        })?;
        read_before += std::fs::metadata(&mailbox.file)
            .map(|m| m.len())
            .unwrap_or(0);
        store::add_items(&mut db.conn(), id, mailbox.id, position, &found)?;
        store::set_prepared(&db.conn(), id, read_before)?;
        position += found.len() as i64;
    }
    Ok(())
}

/// Gives every mailbox that needs one its Gmail label, using a label the
/// account already has by that name, and making the parents of a nested
/// one first so Gmail shows it under them.
async fn ensure_labels(
    db: &Db,
    gmail: &GmailClient,
    id: ImportId,
) -> std::result::Result<Vec<MailboxRow>, Stop> {
    let boxes = store::mailboxes(&db.conn(), id)?;
    if boxes
        .iter()
        .all(|b| b.label.is_none() || b.label_id.is_some())
    {
        return Ok(boxes);
    }
    let mut known: HashMap<String, String> = gmail
        .labels()
        .await?
        .labels
        .into_iter()
        .map(|l| (l.name.to_lowercase(), l.id))
        .collect();
    let mut done = Vec::with_capacity(boxes.len());
    for mut mailbox in boxes {
        if let (Some(label), None) = (&mailbox.label, &mailbox.label_id) {
            let mut label_id = String::new();
            for name in parents(label).into_iter().chain([label.clone()]) {
                label_id = match known.get(&name.to_lowercase()) {
                    Some(id) => id.clone(),
                    None => {
                        let made = match gmail.create_label(&name).await {
                            Ok(made) => made.id,
                            // Made meanwhile (another app, or an answer lost
                            // on the way back): look it up.
                            Err(CoreError::Api { status: 409, .. }) => gmail
                                .labels()
                                .await?
                                .labels
                                .into_iter()
                                .find(|l| l.name.eq_ignore_ascii_case(&name))
                                .map(|l| l.id)
                                .ok_or(Stop::Wait)?,
                            Err(e) => return Err(e.into()),
                        };
                        known.insert(name.to_lowercase(), made.clone());
                        made
                    }
                };
            }
            store::set_label_id(&db.conn(), mailbox.id, &label_id)?;
            mailbox.label_id = Some(label_id);
        }
        done.push(mailbox);
    }
    Ok(done)
}

/// Sends one email (or, if the account already has it, adds its labels).
async fn send_one(
    db: &Db,
    gmail: &GmailClient,
    id: ImportId,
    row: &store::ImportRow,
    boxes: &[MailboxRow],
    item: store::ItemRow,
    report: &Report,
) -> std::result::Result<(), Stop> {
    let Some(mailbox) = boxes.iter().find(|b| b.id == item.mailbox_id) else {
        return Err(Stop::Fatal(CoreError::Other(
            "import mailbox missing".into(),
        )));
    };
    let raw = match mbox::read(&mailbox.file, item.span) {
        Ok(raw) => raw,
        Err(_) if !mailbox.file.is_file() => return Err(Stop::SourceMissing),
        Err(_) => {
            store::mark_skipped(&db.conn(), item.id, SkipReason::Unreadable, None)?;
            return Ok(());
        }
    };
    let mut labels: Vec<&str> = Vec::new();
    if let Some(label) = &mailbox.label_id {
        labels.push(label);
    }
    if mailbox.inbox && row.options.top_to_inbox {
        labels.push("INBOX");
    }
    if !row.options.mark_read {
        labels.push("UNREAD");
    }
    let (subject, from, date) = store::summary(&raw);
    let current = CurrentEmail {
        subject,
        from,
        date,
        bytes: raw.len() as u64,
        sent: 0,
    };
    emit(db, id, Some(current.clone()), false, report);

    // Imported before (in another mailbox, or an earlier import): add this
    // mailbox's labels to the copy Gmail has.
    let known = store::imported(&db.conn(), row.account_id, &item.digest)?;
    if let Some(gmail_id) = known {
        let added = if labels.is_empty() {
            Ok(())
        } else {
            gmail.modify_message(&gmail_id, &labels, &[]).await
        };
        match added {
            Ok(()) => {
                store::mark_done(
                    &mut db.conn(),
                    row.account_id,
                    item.id,
                    &item.digest,
                    &gmail_id,
                )?;
                return Ok(());
            }
            // Deleted from Gmail since: import it again.
            Err(CoreError::NotFound(_)) => {
                store::forget_imported(&db.conn(), row.account_id, &item.digest)?;
            }
            Err(e) => return Err(e.into()),
        }
    }

    // It was being sent when the import last stopped: Gmail may have it.
    if item.uncertain {
        let message_id = MessageParser::new()
            .parse_headers(&raw)
            .and_then(|m| m.message_id().map(str::to_string));
        if let Some(message_id) = message_id {
            let found = gmail
                .search_message_ids(&format!("rfc822msgid:{message_id}"), None, 1)
                .await?;
            if let Some(found) = found.messages.first() {
                store::mark_done(
                    &mut db.conn(),
                    row.account_id,
                    item.id,
                    &item.digest,
                    &found.id,
                )?;
                return Ok(());
            }
        }
    }

    store::mark_sending(&db.conn(), item.id)?;
    let progress = |sent: u64| {
        let now = CurrentEmail {
            sent,
            ..current.clone()
        };
        emit(db, id, Some(now), false, report);
    };
    match gmail.import_message(&raw, &labels, &progress).await {
        Ok(done) => {
            store::mark_done(
                &mut db.conn(),
                row.account_id,
                item.id,
                &item.digest,
                &done.id,
            )?;
            Ok(())
        }
        Err(e) => match refusal(&e) {
            Some(detail) => {
                store::mark_skipped(&db.conn(), item.id, SkipReason::Refused, Some(&detail))?;
                Ok(())
            }
            None => Err(e.into()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_grow_to_five_minutes() {
        assert_eq!(backoff(1), Duration::from_secs(15));
        assert_eq!(backoff(2), Duration::from_secs(30));
        assert_eq!(backoff(5), Duration::from_secs(240));
        assert_eq!(backoff(6), Duration::from_secs(300));
        assert_eq!(backoff(50), Duration::from_secs(300));
    }

    #[test]
    fn only_a_refusal_of_the_email_itself_skips_it() {
        let api = |status| CoreError::Api {
            status,
            message: "Invalid message".into(),
        };
        assert!(refusal(&api(400)).is_some());
        assert!(refusal(&api(500)).is_none());
        assert!(refusal(&api(403)).is_none());
        assert!(refusal(&CoreError::Network("timed out".into())).is_none());
    }
}
