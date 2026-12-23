//! Running an import: reading the export once to find and fingerprint each
//! email ("preparing"), making the labels, then sending the emails one at a
//! time, in the export's order. One at a time keeps to the account's quota
//! (`messages.import` costs 25 units, so the pacer allows about three a
//! second) and lets a pause or stop land between two emails (or two pieces
//! of a large one).
//!
//! Each email goes up through a resumable upload whose address is written
//! down with the account (`import_uploads`) before any of it is sent. An
//! import that goes on after a quit or a failure asks Gmail how that upload
//! ended: finished (Gmail's ID is kept, and the email gets its mailbox's
//! label as it is now, like any email the account already has), partly there
//! (the rest is sent) or unknown to Gmail (it expired: the email is sent
//! afresh).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::sender::{self, Senders};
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

/// What the person asked a running import to do, and whether its task has
/// ended. The task writes its last state and marks itself ended under the
/// same lock, so a pause, stop or resume asked meanwhile either reaches the
/// task or finds it ended (and then acts on the cache itself), never
/// neither.
#[derive(Debug, Default)]
pub struct Control {
    asked: Mutex<Asked>,
}

#[derive(Debug, Default, Clone, Copy)]
struct Asked {
    wish: Wish,
    ended: bool,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Wish {
    #[default]
    Go,
    Pause,
    Stop,
}

impl Control {
    fn lock(&self) -> std::sync::MutexGuard<'_, Asked> {
        self.asked.lock().unwrap()
    }

    /// Asks the import to pause after the email (or piece) being sent.
    /// False when its task has ended.
    pub fn pause(&self) -> bool {
        let mut asked = self.lock();
        if asked.wish == Wish::Go {
            asked.wish = Wish::Pause;
        }
        !asked.ended
    }

    /// Asks the import to stop after the email (or piece) being sent.
    /// False when its task has ended: the caller marks it stopped
    /// ([`mark_stopped`]).
    pub fn stop(&self) -> bool {
        let mut asked = self.lock();
        asked.wish = Wish::Stop;
        !asked.ended
    }

    /// Takes back a pause or stop the task hasn't recorded yet: it carries
    /// on. False when its task has ended, so the caller starts a new one.
    pub fn go_on(&self) -> bool {
        let mut asked = self.lock();
        if !asked.ended {
            asked.wish = Wish::Go;
        }
        !asked.ended
    }

    /// Whether the task has ended.
    pub fn ended(&self) -> bool {
        self.lock().ended
    }

    fn wish(&self) -> Wish {
        self.lock().wish
    }
}

/// Records a new import: finds the chosen mailboxes in the export and
/// checks the choice. The caller then runs it ([`run`]).
pub fn create(db: &Db, new: &NewImport, test_run: Option<Duration>) -> Result<ImportId> {
    let source = std::path::Path::new(&new.source);
    let found = export::find(source)?;
    let chosen: Vec<_> = found
        .into_iter()
        .filter(|m| new.mailboxes.contains(&m.path))
        .collect();
    if chosen.is_empty() {
        return Err(CoreError::Invalid("choose at least one mailbox".into()));
    }
    store::create(&mut db.conn(), new, &chosen, test_run)
}

/// Marks an import stopped whose task has ended (one that's running stops
/// through its [`Control`]). A finished one stays finished.
pub fn mark_stopped(db: &Db, id: ImportId) -> Result<()> {
    let conn = db.conn();
    if store::import(&conn, id)?.state == ImportState::Done {
        return Ok(());
    }
    store::set_state(&conn, id, ImportState::Stopped, None, None)
}

/// Points a paused import at its export's new place, checking that it's
/// the same export: every mailbox still to go through there, holding the
/// same emails (the first email recorded for each, checked against its
/// fingerprint; every email is checked again as it's sent). A mailbox
/// finished before (when one email is taken up again from the report)
/// isn't needed and keeps its old place. The export is read without the cache's
/// lock. The caller makes sure its task has ended.
pub fn relocate(db: &Db, id: ImportId, source: &str) -> Result<()> {
    if store::import(&db.conn(), id)?.state != ImportState::Paused {
        return Err(CoreError::Invalid("pause the import first".into()));
    }
    let found = export::find(std::path::Path::new(source))?;
    let first = store::first_emails(&db.conn(), id)?;
    let mut files = Vec::with_capacity(first.len());
    for (mailbox, first) in first.into_iter().filter(|(m, _)| m.left) {
        let wrong = || {
            CoreError::Invalid(format!(
                "this isn't the export the import started from (mailbox {})",
                mailbox.path.join("/")
            ))
        };
        let file = found
            .iter()
            .find(|m| m.path == mailbox.path)
            .map(|m| m.file.clone())
            .ok_or_else(wrong)?;
        if let Some((span, digest)) = first {
            mbox::check(&file, span, &digest).map_err(|_| wrong())?;
        }
        files.push((mailbox.id, file));
    }
    store::relocate(&mut db.conn(), id, source, &files)
}

/// Why a step couldn't finish.
enum Stop {
    /// Gmail can't be reached or is busy: wait, then try the same email.
    /// The error, for the log.
    Wait(CoreError),
    /// The person paused or stopped it partway through an email.
    Asked,
    /// The account must sign in again, or Gmail refused the app access.
    SignIn,
    /// The export isn't where it was, or isn't the export it was.
    SourceMissing,
    /// Gmail refused to make a label: its answer.
    Label(String),
    /// Something here broke (the cache).
    Fatal(CoreError),
}

impl From<CoreError> for Stop {
    fn from(e: CoreError) -> Self {
        match e {
            CoreError::Auth(_)
            | CoreError::MissingMailPermission(_)
            | CoreError::Api {
                status: 401 | 403, ..
            } => Stop::SignIn,
            CoreError::Cancelled => Stop::Asked,
            CoreError::Db(_) | CoreError::Other(_) | CoreError::Invalid(_) => Stop::Fatal(e),
            _ => Stop::Wait(e),
        }
    }
}

/// Gmail's answer when it refuses a request for what it holds (an email
/// that's malformed or too large, a label name it won't take), which a
/// retry won't change. Anything else is waited out or paused on.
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

/// How a run ended: the state to record.
#[derive(Debug, Clone)]
struct End {
    state: ImportState,
    reason: Option<PauseReason>,
    detail: Option<String>,
    /// The person asked for it (a pause or stop), so a resume taken before
    /// it's recorded undoes it.
    asked: bool,
}

impl End {
    fn paused(reason: PauseReason) -> Self {
        End {
            state: ImportState::Paused,
            reason: Some(reason),
            detail: None,
            asked: false,
        }
    }

    fn of(state: ImportState) -> Self {
        End {
            state,
            reason: None,
            detail: None,
            asked: false,
        }
    }
}

/// What the person asked for, if it ends the run.
fn asked(control: &Control) -> Option<End> {
    let end = match control.wish() {
        Wish::Go => return None,
        Wish::Pause => End::paused(PauseReason::Asked),
        Wish::Stop => End::of(ImportState::Stopped),
    };
    Some(End { asked: true, ..end })
}

/// Runs (or goes on with) an import until it's done, paused or stopped,
/// then records how it ended and marks its [`Control`] ended. A failure of
/// the cache leaves it paused, so it can be resumed; the error is returned
/// for the log.
pub async fn run(
    db: Arc<Db>,
    gmail: GmailClient,
    id: ImportId,
    control: Arc<Control>,
    report: Report,
) -> Result<()> {
    loop {
        let result = drive(&db, &gmail, id, &control, &report).await;
        let end = match &result {
            Ok(end) => end.clone(),
            Err(_) => Some(End::paused(PauseReason::Asked)),
        };
        let mut asked = control.lock();
        // Resumed after the run decided to pause or stop for the person,
        // before that was recorded: carry on.
        if asked.wish == Wish::Go && end.as_ref().is_some_and(|e| e.asked) {
            continue;
        }
        asked.ended = true;
        let written = match end {
            None => Ok(()),
            Some(end) => {
                let end = if asked.wish == Wish::Stop && end.state != ImportState::Done {
                    End::of(ImportState::Stopped)
                } else {
                    end
                };
                store::set_state(&db.conn(), id, end.state, end.reason, end.detail.as_deref())
            }
        };
        drop(asked);
        emit(&db, id, None, false, &report);
        return result.and(written);
    }
}

/// The run itself. `None` when there was nothing to do (already finished).
async fn drive(
    db: &Arc<Db>,
    gmail: &GmailClient,
    id: ImportId,
    control: &Arc<Control>,
    report: &Report,
) -> Result<Option<End>> {
    let row = store::import(&db.conn(), id)?;
    if matches!(row.state, ImportState::Done | ImportState::Stopped) {
        return Ok(None);
    }
    if let Some(end) = asked(control) {
        return Ok(Some(end));
    }
    // Once prepared, only the mailboxes with emails left are read again
    // (Import anyway takes up one email, not the whole export).
    let boxes = store::mailboxes(&db.conn(), id)?;
    if boxes
        .iter()
        .any(|b| (!row.prepared || b.left) && !b.file.is_file())
    {
        return Ok(Some(End::paused(PauseReason::SourceMissing)));
    }
    if !row.prepared {
        store::set_state(&db.conn(), id, ImportState::Preparing, None, None)?;
        emit(db, id, None, false, report);
        let prepared = {
            let db = db.clone();
            let boxes = boxes.clone();
            let control = control.clone();
            let report = report.clone();
            tokio::task::spawn_blocking(move || prepare(&db, id, &boxes, &control, &report))
                .await
                .map_err(|e| CoreError::Other(format!("preparing the import: {e}")))?
        };
        match prepared {
            Ok(()) => {}
            // Asked to pause or stop (or resumed meanwhile, and the run
            // goes on).
            Err(CoreError::Cancelled) => {
                return Ok(Some(asked(control).unwrap_or(End {
                    asked: true,
                    ..End::paused(PauseReason::Asked)
                })))
            }
            Err(e @ CoreError::Db(_)) => return Err(e),
            // An export that can't be read now (moved, or unreadable).
            Err(_) => return Ok(Some(End::paused(PauseReason::SourceMissing))),
        }
    }
    // Labels found in an earlier run may have been deleted or renamed in
    // Gmail meanwhile: look them up again.
    store::clear_label_ids(&db.conn(), id)?;
    store::set_state(&db.conn(), id, ImportState::Running, None, None)?;
    emit(db, id, None, false, report);
    let mut failures = 0u32;
    loop {
        // Checked before the labels too, which may wait on Gmail.
        if let Some(end) = asked(control) {
            return Ok(Some(end));
        }
        let step = match ensure_labels(db, gmail, id, row.test_run.is_some()).await {
            Ok(boxes) => {
                // Checked again right before an email goes.
                if let Some(end) = asked(control) {
                    return Ok(Some(end));
                }
                // Bound first: a lock taken in the `match` header would be
                // held across the send's awaits.
                let next = store::next_item(&db.conn(), id)?;
                match next {
                    Some(item) => {
                        send_one(db, gmail, id, &row, &boxes, item, control, report).await
                    }
                    None => return Ok(Some(End::of(ImportState::Done))),
                }
            }
            Err(stop) => Err(stop),
        };
        match step {
            Ok(()) => failures = 0,
            // The loop's next turn ends the run.
            Err(Stop::Asked) => {}
            Err(Stop::Wait(e)) => {
                failures += 1;
                let wait = backoff(failures);
                gmail.log(&format!(
                    "import: waiting {}s to try again ({failures} in a row): {}",
                    wait.as_secs(),
                    e.for_log()
                ));
                emit(db, id, None, true, report);
                let until = tokio::time::Instant::now() + wait;
                while tokio::time::Instant::now() < until && control.wish() == Wish::Go {
                    tokio::time::sleep(Duration::from_millis(500)).await;
                }
            }
            Err(Stop::SignIn) => return Ok(Some(End::paused(PauseReason::SignIn))),
            Err(Stop::SourceMissing) => return Ok(Some(End::paused(PauseReason::SourceMissing))),
            Err(Stop::Label(detail)) => {
                return Ok(Some(End {
                    detail: Some(detail),
                    ..End::paused(PauseReason::LabelRefused)
                }))
            }
            Err(Stop::Fatal(e)) => return Err(e),
        }
    }
}

/// Reads each chosen mailbox once, recording every email's place and
/// fingerprint. Run off the async threads: an export can be gigabytes. A
/// pause or stop ends it early (`CoreError::Cancelled`); it starts over
/// when the import goes on.
fn prepare(
    db: &Db,
    id: ImportId,
    boxes: &[MailboxRow],
    control: &Control,
    report: &Report,
) -> Result<()> {
    store::clear_items(&db.conn(), id)?;
    let mut position = 0i64;
    let mut read_before = 0u64;
    for mailbox in boxes {
        if control.wish() != Wish::Go {
            return Err(CoreError::Cancelled);
        }
        let found = mbox::scan(&mailbox.file, true, |pos| {
            if control.wish() != Wish::Go {
                return false;
            }
            let _ = store::set_prepared(&db.conn(), id, read_before + pos);
            emit(db, id, None, false, report);
            true
        })?;
        read_before += std::fs::metadata(&mailbox.file)
            .map(|m| m.len())
            .unwrap_or(0);
        store::add_items(&mut db.conn(), id, mailbox.id, position, &found)?;
        store::set_prepared(&db.conn(), id, read_before)?;
        position += found.len() as i64;
    }
    store::set_prepared_done(&db.conn(), id)
}

/// Gives every mailbox that needs one its Gmail label, using a label the
/// account already has by that name, and making the parents of a nested
/// one first so Gmail shows it under them.
/// Stands in for Gmail's IDs in a test run.
const TEST_RUN_ID: &str = "test-run";

/// A test run asked for when the app started: `<PREFIX>_IMPORT_TEST_RUN` set
/// to the milliseconds each email takes (`0` for none). A test run reads,
/// fingerprints and records the export as a real import does, and counts
/// each email done after that pause, but sends nothing to Gmail and makes
/// no label; nothing is kept that a real import would take for an email
/// already in Gmail. It's decided when the import is made ([`create`]) and
/// kept with it, so it stays a test run when resumed.
///
/// Set at all, it's a test run: a value that isn't a number of milliseconds
/// (`5ms`, empty) means no pause, never a real import by mistake.
pub fn test_run_from_env() -> Option<Duration> {
    let name = format!("{}_IMPORT_TEST_RUN", crate::brand::ENV_PREFIX);
    std::env::var_os(name).map(|value| test_run_pause(&value.to_string_lossy()))
}

fn test_run_pause(value: &str) -> Duration {
    Duration::from_millis(value.trim().parse().unwrap_or(0))
}

async fn ensure_labels(
    db: &Db,
    gmail: &GmailClient,
    id: ImportId,
    test_run: bool,
) -> std::result::Result<Vec<MailboxRow>, Stop> {
    let boxes = store::mailboxes(&db.conn(), id)?;
    // A test run makes no labels: each mailbox gets a stand-in, kept with
    // this import only.
    if test_run {
        let mut done = Vec::with_capacity(boxes.len());
        for mut mailbox in boxes {
            if mailbox.label.is_some() && mailbox.label_id.is_none() {
                store::set_label_id(&db.conn(), mailbox.id, TEST_RUN_ID)?;
                mailbox.label_id = Some(TEST_RUN_ID.into());
            }
            done.push(mailbox);
        }
        return Ok(done);
    }
    // Only mailboxes with emails left need their label: one whose label
    // was deleted after it finished isn't made again.
    if boxes
        .iter()
        .all(|b| b.label.is_none() || b.label_id.is_some() || !b.left)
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
        if let (Some(label), None, true) = (&mailbox.label, &mailbox.label_id, mailbox.left) {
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
                                .find(|l| l.name.to_lowercase() == name.to_lowercase())
                                .map(|l| l.id)
                                .ok_or_else(|| {
                                    Stop::Label(format!(
                                        "{name}: Gmail says a label by this name exists, \
                                         but doesn't list it"
                                    ))
                                })?,
                            Err(e) => {
                                return Err(match refusal(&e) {
                                    Some(message) => Stop::Label(format!("{name}: {message}")),
                                    None => e.into(),
                                })
                            }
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
#[allow(clippy::too_many_arguments)]
async fn send_one(
    db: &Db,
    gmail: &GmailClient,
    id: ImportId,
    row: &store::ImportRow,
    boxes: &[MailboxRow],
    item: store::ItemRow,
    control: &Control,
    report: &Report,
) -> std::result::Result<(), Stop> {
    let Some(mailbox) = boxes.iter().find(|b| b.id == item.mailbox_id) else {
        return Err(Stop::Fatal(CoreError::Other(
            "import mailbox missing".into(),
        )));
    };
    // Moved, or no longer the export it was (changed or replaced since it
    // was read): the person points the import at it again.
    let Ok(read) = mbox::read_checked(&mailbox.file, item.span, &item.digest) else {
        return Err(Stop::SourceMissing);
    };
    // Begun before (by this import or an earlier one): Gmail may have
    // some or all of it. Bound first: no lock is held across an await.
    let begun = store::upload(&db.conn(), row.account_id, &item.digest)?;
    // Imported before (in another mailbox, or an earlier import).
    let known = store::imported(&db.conn(), row.account_id, &item.digest)?;
    // Gmail needs exactly one sender: of several, the first is kept; one
    // with none goes only with the stand-in the person asked for (an
    // upload of one was begun only with it). An upload an earlier version
    // began goes on with the bytes it began with, as read.
    let raw = match (&begun, sender::count(&read)) {
        (Some(upload), _) if !upload.shaped => read,
        (_, Senders::Several) => sender::first_only(&read),
        (_, Senders::None) if item.add_sender || begun.is_some() => sender::with_sender(&read),
        _ => read,
    };
    // An email Gmail already has gets only its mailbox's label: Inbox and
    // unread were settled when it went in, and since then the person may
    // have read or archived it (or removed a label), which importing the
    // same export again must not undo.
    let label_only: Vec<&str> = mailbox.label_id.as_deref().into_iter().collect();
    let mut labels = label_only.clone();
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

    // Ones Gmail would refuse, told apart here so the report says why in
    // its own words.
    let skip = |reason: SkipReason| -> std::result::Result<(), Stop> {
        store::mark_skipped(&mut db.conn(), id, item.id, reason, None)?;
        Ok(())
    };
    if raw.is_empty() {
        return skip(SkipReason::Empty);
    }
    // Unless Gmail has it already (imported with the stand-in before),
    // which only needs its label.
    let no_sender = sender::count(&raw) == Senders::None;
    if no_sender && begun.is_none() && known.is_none() {
        return skip(SkipReason::NoSender);
    }

    // A test run: the email counts as done without touching the record of
    // emails in Gmail, so a real import later sends what it would have.
    if let Some(pause) = row.test_run {
        // In short steps, so Pause and Stop are heard during a long pause;
        // then the email stays to send, as one cut off mid-upload does.
        let until = tokio::time::Instant::now() + pause;
        while tokio::time::Instant::now() < until {
            if control.wish() != Wish::Go {
                return Err(Stop::Asked);
            }
            let left = until - tokio::time::Instant::now();
            tokio::time::sleep(left.min(Duration::from_millis(100))).await;
        }
        store::mark_test_done(&mut db.conn(), id, item.id, TEST_RUN_ID)?;
        return Ok(());
    }

    let (session, resume) = match begun {
        Some(upload) => (upload.url, true),
        None => {
            // Imported before: add this mailbox's label to the copy Gmail
            // has.
            if let Some(gmail_id) = known {
                let there = if label_only.is_empty() {
                    gmail
                        .message_headers(&gmail_id, &["Message-ID"])
                        .await
                        .map(|_| ())
                } else {
                    gmail.modify_message(&gmail_id, &label_only, &[]).await
                };
                match there {
                    Ok(()) => {
                        store::mark_done(
                            &mut db.conn(),
                            row.account_id,
                            id,
                            item.id,
                            &item.digest,
                            &gmail_id,
                        )?;
                        return Ok(());
                    }
                    // Deleted from Gmail since: import it again (one with no
                    // sender only if the person asks again).
                    Err(CoreError::NotFound(_)) => {
                        store::forget_imported(&db.conn(), row.account_id, &item.digest)?;
                        if no_sender {
                            return skip(SkipReason::NoSender);
                        }
                    }
                    Err(e) => return refused(db, gmail, id, row, &item, &label_only, e).await,
                }
            }
            let url = match gmail.import_session(&labels, raw.len()).await {
                Ok(url) => url,
                Err(e) => return refused(db, gmail, id, row, &item, &labels, e).await,
            };
            store::mark_sending(&mut db.conn(), row.account_id, item.id, &item.digest, &url)?;
            (url, false)
        }
    };
    let progress = |sent: u64| {
        if control.wish() != Wish::Go {
            return false;
        }
        let now = CurrentEmail {
            sent,
            ..current.clone()
        };
        emit(db, id, Some(now), false, report);
        true
    };
    match gmail.import_upload(&session, &raw, resume, &progress).await {
        // Begun in an earlier run, perhaps with the mailbox's label since
        // deleted and made again: keep Gmail's ID, and give the email its
        // mailbox's label as it is now, as for any email the account
        // already has (next turn).
        Ok(done) if resume => {
            store::remember_import(&mut db.conn(), row.account_id, &item.digest, &done.id)?;
            Ok(())
        }
        Ok(done) => {
            store::mark_done(
                &mut db.conn(),
                row.account_id,
                id,
                item.id,
                &item.digest,
                &done.id,
            )?;
            Ok(())
        }
        // The upload expired (a week or more since it began), or its
        // address isn't one to use: send afresh.
        Err(CoreError::NotFound(_)) => {
            store::forget_upload(&db.conn(), row.account_id, &item.digest)?;
            Ok(())
        }
        // Refused at the end of an upload begun in an earlier run: its
        // labels may be ones since deleted. Begin a new one with the labels
        // as they are; only a refusal of that one skips the email.
        Err(e) if resume && refusal(&e).is_some() => {
            store::forget_upload(&db.conn(), row.account_id, &item.digest)?;
            Ok(())
        }
        Err(e) => refused(db, gmail, id, row, &item, &labels, e).await,
    }
}

/// After Gmail answered a request for an email with `e`: a refusal skips
/// the email, with Gmail's answer. Gmail refuses a label deleted meanwhile
/// the same way, so the labels are checked first; if one is gone, they're
/// looked up (or made) again and the email is sent afresh.
async fn refused(
    db: &Db,
    gmail: &GmailClient,
    id: ImportId,
    row: &store::ImportRow,
    item: &store::ItemRow,
    labels: &[&str],
    e: CoreError,
) -> std::result::Result<(), Stop> {
    let Some(detail) = refusal(&e) else {
        return Err(e.into());
    };
    // Whatever upload there was can't finish now.
    store::forget_upload(&db.conn(), row.account_id, &item.digest)?;
    let there: Vec<String> = gmail
        .labels()
        .await?
        .labels
        .into_iter()
        .map(|l| l.id)
        .collect();
    if labels.iter().any(|l| !there.iter().any(|t| t == l)) {
        store::clear_label_ids(&db.conn(), id)?;
        return Ok(());
    }
    store::mark_skipped(
        &mut db.conn(),
        id,
        item.id,
        SkipReason::Refused,
        Some(&detail),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_test_run_value_that_isnt_a_number_still_means_a_test_run() {
        assert_eq!(test_run_pause("250"), Duration::from_millis(250));
        assert_eq!(test_run_pause(" 40 "), Duration::from_millis(40));
        assert_eq!(test_run_pause("5ms"), Duration::ZERO);
        assert_eq!(test_run_pause(""), Duration::ZERO);
    }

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
        assert!(matches!(Stop::from(api(403)), Stop::SignIn));
        assert!(matches!(Stop::from(api(503)), Stop::Wait(_)));
        assert!(refusal(&CoreError::Network("timed out".into())).is_none());
    }
}
