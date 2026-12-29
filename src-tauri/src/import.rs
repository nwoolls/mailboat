//! Importing an Apple Mail export (`mail_core::import`): the commands, the
//! background task that runs an import, and going on with one at start.
//!
//! One import is kept at a time. It runs on its own task, so the window can
//! close or minimize its sheet while it goes on; `ImportProgressEvent` says
//! where it stands. If the app quits, the next start goes on with it
//! (`resume_interrupted`).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;

use mail_core::error::CoreError;
use mail_core::gmail::GmailClient;
use mail_core::import::run::{self, Control};
use mail_core::import::{self, ExportPreview, ImportProgress, NewImport, SkippedEmail};
use mail_core::model::{AccountId, ImportId, ImportItemId};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::CmdResult;
use crate::state::AppState;

/// Where the import stands (sent after each email, and each piece of a
/// large one).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct ImportProgressEvent(pub ImportProgress);

/// The imports' tasks, the latest progress each reported (which has the
/// email being sent, which the cache doesn't keep), and the exports the
/// person chose in the dialog.
#[derive(Default)]
pub struct Imports {
    running: HashMap<ImportId, Task>,
    latest: HashMap<ImportId, ImportProgress>,
    /// The commands read only what was chosen here, never a path the page
    /// makes up.
    chosen: HashSet<PathBuf>,
    /// The folder a mailbox chosen in the dialog sits in, when other
    /// exports are there too (the sheet's Add all). Kept apart from
    /// `chosen`, so reading one never opens up the folder above it.
    beside: HashSet<PathBuf>,
    /// Accounts being removed (`None`: all data being deleted): no task
    /// starts for them meanwhile.
    closing: Vec<Option<AccountId>>,
}

struct Task {
    account: AccountId,
    control: Arc<Control>,
    handle: tauri::async_runtime::JoinHandle<()>,
}

/// `source` if the person chose it in the dialog, or it's the folder such
/// a choice sits in, offered with Add all.
fn chosen(state: &AppState, source: &str) -> CmdResult<PathBuf> {
    let path = PathBuf::from(source);
    let imports = state.imports.lock().unwrap();
    if imports.chosen.contains(&path) || imports.beside.contains(&path) {
        Ok(path)
    } else {
        Err(CoreError::Invalid("choose the export again".into()).into())
    }
}

/// Starts (or goes on with) an import on its own task. If its task is
/// still running, it carries on (a pause it hasn't acted on yet is taken
/// back).
/// Whether the account (or every account) is being removed.
fn closing(imports: &Imports, account: AccountId) -> bool {
    imports
        .closing
        .iter()
        .any(|c| c.is_none_or(|a| a == account))
}

fn spawn(app: &AppHandle, id: ImportId) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let account = import::progress(&state.db.conn(), id)?.account_id;
    let gmail = state.gmail_for(account)?;
    let mut imports = state.imports.lock().unwrap();
    start(app, &mut imports, id, account, gmail)
}

/// Starts the import's task, with the imports' lock held by the caller.
fn start(
    app: &AppHandle,
    imports: &mut Imports,
    id: ImportId,
    account: AccountId,
    gmail: GmailClient,
) -> CmdResult<()> {
    let state = app.state::<AppState>();
    if closing(imports, account) {
        return Err(CoreError::Invalid("the account is being removed".into()).into());
    }
    // Turned off since the client was made: with the lock held, turning it off
    // either shows here or finds the task registered below.
    mail_core::db::accounts::check_active(&state.db.conn(), account)?;
    if imports
        .running
        .get(&id)
        .is_some_and(|task| task.control.go_on())
    {
        return Ok(());
    }
    let control = Arc::new(Control::default());
    let report: run::Report = Arc::new({
        let app = app.clone();
        move |progress: ImportProgress| {
            let state = app.state::<AppState>();
            state
                .imports
                .lock()
                .unwrap()
                .latest
                .insert(progress.id, progress.clone());
            let _ = ImportProgressEvent(progress).emit(&app);
        }
    });
    let handle = tauri::async_runtime::spawn({
        let app = app.clone();
        let db = state.db.clone();
        let control = control.clone();
        async move {
            let result = run::run(db, gmail, id, control.clone(), report).await;
            let state = app.state::<AppState>();
            if let Err(e) = &result {
                state
                    .sync_log
                    .write(account, &format!("import paused: {}", e.for_log()));
            }
            let mut imports = state.imports.lock().unwrap();
            if imports
                .running
                .get(&id)
                .is_some_and(|task| Arc::ptr_eq(&task.control, &control))
            {
                imports.running.remove(&id);
            }
        }
    });
    imports.running.insert(
        id,
        Task {
            account,
            control,
            handle,
        },
    );
    Ok(())
}

/// Keeps import tasks from starting for an account being removed (or for
/// any, while all data is deleted) until dropped.
pub struct Closing<'a> {
    state: &'a AppState,
    account: Option<AccountId>,
}

impl Drop for Closing<'_> {
    fn drop(&mut self) {
        let mut imports = self.state.imports.lock().unwrap();
        if let Some(at) = imports.closing.iter().position(|c| *c == self.account) {
            imports.closing.remove(at);
        }
    }
}

/// Ends the import tasks of `account` (every account's, with `None`) at
/// once, mid-upload if need be, before its records are deleted: nothing
/// more may reach Gmail for it, or be written for it here. No new task
/// starts for it until the returned guard is dropped; hold it until the
/// deletion is done.
pub async fn end_tasks(state: &AppState, account: Option<AccountId>) -> Closing<'_> {
    let tasks: Vec<(ImportId, Task)> = {
        let mut imports = state.imports.lock().unwrap();
        imports.closing.push(account);
        let ids: Vec<ImportId> = imports
            .running
            .iter()
            .filter(|(_, task)| account.is_none_or(|a| task.account == a))
            .map(|(id, _)| *id)
            .collect();
        ids.iter()
            .filter_map(|id| {
                imports.latest.remove(id);
                imports.running.remove(id).map(|task| (*id, task))
            })
            .collect()
    };
    for (id, task) in tasks {
        // Heard by a preparation already running on its own thread, which
        // the abort can't reach.
        task.control.stop();
        task.handle.abort();
        let _ = task.handle.await;
        // Cut off before it could record how it ended: paused, so that if
        // the removal fails, the import can still be resumed or stopped.
        let _ = import::pause_unfinished(&state.db.conn(), id);
    }
    Closing { state, account }
}

/// Goes on with an import the app was running when it last quit.
pub fn resume_interrupted(app: &AppHandle) {
    let state = app.state::<AppState>();
    let ids = import::interrupted(&state.db.conn()).unwrap_or_default();
    for id in ids {
        if let Err(e) = spawn(app, id) {
            let account = import::progress(&state.db.conn(), id)
                .map(|p| p.account_id)
                .unwrap_or(AccountId(0));
            state
                .sync_log
                .write(account, &format!("import couldn't go on: {}", e.message));
        }
    }
}

/// Asks the person to choose an export (a folder ending in `.mbox`, as
/// Apple Mail's Export Mailbox writes). `None` if they cancel.
#[tauri::command]
#[specta::specta]
pub async fn import_choose(app: AppHandle) -> CmdResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    // Demo mode picks a made-up export instead of opening the folder panel,
    // which would show the computer's own folders in pictures. Each choice
    // gets a folder of its own, so a second click (or a second demo) never
    // rewrites an export an import is reading.
    if app.state::<AppState>().demo.is_some() {
        static CHOSEN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let n = CHOSEN.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "{}-demo-export-{}-{n}",
            mail_core::brand::ID,
            std::process::id()
        ));
        let picked =
            tauri::async_runtime::spawn_blocking(move || mail_core::demo::write_export(&dir))
                .await
                .map_err(|e| CoreError::Other(format!("writing the demo export: {e}")))??;
        let text = picked.to_string_lossy().into_owned();
        app.state::<AppState>()
            .imports
            .lock()
            .unwrap()
            .chosen
            .insert(picked);
        return Ok(Some(text));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Choose an Apple Mail export: a mailbox, or the folder holding several")
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let picked = rx.await.ok().flatten().and_then(|p| p.into_path().ok());
    let Some(picked) = picked else {
        return Ok(None);
    };
    let text = picked.to_string_lossy().into_owned();
    app.state::<AppState>()
        .imports
        .lock()
        .unwrap()
        .chosen
        .insert(picked);
    Ok(Some(text))
}

/// Whether imports in this run of the app are test runs, which send
/// nothing to Gmail (the app was started with `<PREFIX>_IMPORT_TEST_RUN`
/// set; see `run::test_run_from_env`).
#[tauri::command]
#[specta::specta]
pub fn import_test_run() -> bool {
    run::test_run_from_env().is_some()
}

/// The mailboxes in an export and how many emails each holds. Reads the
/// whole export, so it can take a few seconds for a large one.
#[tauri::command]
#[specta::specta]
pub async fn import_preview(
    state: State<'_, AppState>,
    source: String,
) -> CmdResult<ExportPreview> {
    let source = chosen(&state, &source)?;
    let picked = state.imports.lock().unwrap().chosen.contains(&source);
    let mut preview = tauri::async_runtime::spawn_blocking(move || import::preview(&source))
        .await
        .map_err(|e| CoreError::Other(format!("reading the export: {e}")))??;
    // The folder a mailbox chosen in the dialog sits in, when other exports
    // are there too: the sheet offers to add them, which reads that folder.
    // Only one step up from a real choice, and never a whole disk or a
    // mounted volume's top.
    let folder = preview.beside.as_ref().map(|b| PathBuf::from(&b.folder));
    match folder {
        Some(folder) if picked && import::export::may_open_beside(&folder) => {
            state.imports.lock().unwrap().beside.insert(folder);
        }
        Some(_) => preview.beside = None,
        None => {}
    }
    Ok(preview)
}

/// Starts importing the chosen mailboxes, in the background.
#[tauri::command]
#[specta::specta]
pub async fn import_start(
    app: AppHandle,
    state: State<'_, AppState>,
    request: NewImport,
) -> CmdResult<ImportProgress> {
    chosen(&state, &request.source)?;
    // Only accounts the app has, signed in.
    mail_core::db::accounts::get(&state.db.conn(), request.account_id)?;
    state.gmail_for(request.account_id)?;
    // A test run when the app was started with one asked for; kept with
    // the import, so it stays one when resumed (`run::test_run_from_env`).
    let test_run = run::test_run_from_env();
    if test_run.is_some() {
        state.sync_log.write(
            request.account_id,
            "import test run: nothing is sent to Gmail",
        );
    }
    let id = {
        let db = state.db.clone();
        tauri::async_runtime::spawn_blocking(move || run::create(&db, &request, test_run))
            .await
            .map_err(|e| CoreError::Other(format!("starting the import: {e}")))??
    };
    if let Err(e) = spawn(&app, id) {
        // Not left behind to block the next import or start at launch.
        let _ =
            run::mark_stopped(&state.db, id).and_then(|()| import::dismiss(&state.db.conn(), id));
        return Err(e);
    }
    Ok(import::progress(&state.db.conn(), id)?)
}

/// The import kept now, if any: under way, paused, or finished with its
/// report still open.
#[tauri::command]
#[specta::specta]
pub async fn import_status(state: State<'_, AppState>) -> CmdResult<Option<ImportProgress>> {
    let Some(id) = import::active(&state.db.conn())? else {
        return Ok(None);
    };
    let progress = import::progress(&state.db.conn(), id)?;
    let imports = state.imports.lock().unwrap();
    // While it runs, the task's last report is the whole picture (the
    // email being sent counted once); the cache may be a step ahead of it.
    let running = imports
        .running
        .get(&id)
        .is_some_and(|task| !task.control.ended());
    match imports.latest.get(&id) {
        Some(latest) if running => Ok(Some(latest.clone())),
        _ => Ok(Some(progress)),
    }
}

/// Pauses an import after the email being sent.
#[tauri::command]
#[specta::specta]
pub async fn import_pause(state: State<'_, AppState>, id: ImportId) -> CmdResult<()> {
    if let Some(task) = state.imports.lock().unwrap().running.get(&id) {
        task.control.pause();
    }
    Ok(())
}

/// Goes on with a paused import (after the export is back, or the account
/// signed in again).
#[tauri::command]
#[specta::specta]
pub async fn import_resume(app: AppHandle, id: ImportId) -> CmdResult<()> {
    spawn(&app, id)
}

/// Points a paused import at its export's new place (moved, renamed, or
/// on a drive plugged in again) and goes on with it.
#[tauri::command]
#[specta::specta]
pub async fn import_relocate(app: AppHandle, id: ImportId, source: String) -> CmdResult<()> {
    {
        let state = app.state::<AppState>();
        let source = chosen(&state, &source)?;
        // Held so no task starts meanwhile.
        let imports = state.imports.lock().unwrap();
        if imports
            .running
            .get(&id)
            .is_some_and(|task| !task.control.ended())
        {
            return Err(CoreError::Invalid("pause the import first".into()).into());
        }
        run::relocate(&state.db, id, &source.to_string_lossy())?;
    }
    spawn(&app, id)
}

/// Stops an import for good after the email being sent; what went in stays
/// in Gmail.
#[tauri::command]
#[specta::specta]
pub async fn import_stop(state: State<'_, AppState>, id: ImportId) -> CmdResult<()> {
    // Held so no task starts meanwhile.
    let imports = state.imports.lock().unwrap();
    let heard = imports
        .running
        .get(&id)
        .is_some_and(|task| task.control.stop());
    // Paused (or its task just ended): nothing is running to hear it.
    if !heard {
        run::mark_stopped(&state.db, id)?;
    }
    Ok(())
}

/// Closes a finished or stopped import's report, forgetting it.
#[tauri::command]
#[specta::specta]
pub async fn import_dismiss(state: State<'_, AppState>, id: ImportId) -> CmdResult<()> {
    import::dismiss(&state.db.conn(), id)?;
    state.imports.lock().unwrap().latest.remove(&id);
    Ok(())
}

/// The emails an import skipped, and why.
#[tauri::command]
#[specta::specta]
pub async fn import_skipped(
    state: State<'_, AppState>,
    id: ImportId,
) -> CmdResult<Vec<SkippedEmail>> {
    let db = state.db.clone();
    let skipped = tauri::async_runtime::spawn_blocking(move || import::skipped(&db, id))
        .await
        .map_err(|e| CoreError::Other(format!("reading the export: {e}")))??;
    Ok(skipped)
}

/// Imports a skipped email that has no sender, with a stand-in one
/// (`import::sender::STAND_IN`), as the person asked from a finished
/// import's report. The import runs again for that one email, and its
/// report then counts it.
#[tauri::command]
#[specta::specta]
pub async fn import_with_stand_in(app: AppHandle, item: ImportItemId) -> CmdResult<()> {
    let state = app.state::<AppState>();
    // What the run needs is checked before the report is changed, so a
    // refusal leaves it as it was.
    let account = import::item_account(&state.db.conn(), item)?;
    let gmail = state.gmail_for(account)?;
    // Held from the checks until the task is registered, so no other
    // task, Stop or account removal comes in between.
    let mut imports = state.imports.lock().unwrap();
    if closing(&imports, account) {
        return Err(CoreError::Invalid("the account is being removed".into()).into());
    }
    // One import at a time: a finished one's task may not have marked
    // itself ended yet.
    if imports.running.values().any(|task| !task.control.ended()) {
        return Err(CoreError::Invalid("the import is still running".into()).into());
    }
    mail_core::db::accounts::check_active(&state.db.conn(), account)?;
    let id = import::import_with_stand_in(&mut state.db.conn(), item)?;
    start(&app, &mut imports, id, account, gmail)
}

/// Saves a skipped email from the export to Downloads as an `.eml` file
/// (named after its subject) and returns the file name it got.
#[tauri::command]
#[specta::specta]
pub async fn import_save_email(
    state: State<'_, AppState>,
    item: ImportItemId,
) -> CmdResult<String> {
    let downloads = state
        .downloads_dir
        .clone()
        .ok_or_else(|| CoreError::Config("couldn't find the Downloads folder".into()))?;
    let (file, span, digest) = import::skipped_email(&state.db.conn(), item)?;
    // Read without the cache's lock, off the async threads: a skipped email
    // can be larger than Gmail takes.
    let saved = tauri::async_runtime::spawn_blocking(move || -> CmdResult<String> {
        let target = import::save_email(&file, span, &digest, &downloads)?;
        crate::files::quarantine(&target);
        Ok(target
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default())
    })
    .await
    .map_err(|e| CoreError::Other(format!("saving the email: {e}")))??;
    Ok(saved)
}
