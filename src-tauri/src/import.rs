//! Importing an Apple Mail export (`mail_core::import`): the commands, the
//! background task that runs an import, and going on with one at start.
//!
//! One import is kept at a time. It runs on its own task, so the window can
//! close or minimize its sheet while it goes on; `ImportProgressEvent` says
//! where it stands. If the app quits, the next start goes on with it
//! (`resume_interrupted`).

use std::collections::HashMap;
use std::sync::Arc;

use mail_core::error::CoreError;
use mail_core::import::run::{self, Control};
use mail_core::import::{
    self, ExportPreview, ImportProgress, ImportState, NewImport, SkippedEmail,
};
use mail_core::model::{ImportId, ImportItemId};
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

/// The imports running now, and the latest progress each reported (which
/// has the email being sent, which the cache doesn't keep).
#[derive(Default)]
pub struct Imports {
    running: HashMap<ImportId, Arc<Control>>,
    latest: HashMap<ImportId, ImportProgress>,
}

/// Starts (or goes on with) an import on its own task, unless it's already
/// running.
fn spawn(app: &AppHandle, id: ImportId) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let account = import::progress(&state.db.conn(), id)?.account_id;
    let gmail = state.gmail_for(account)?;
    let control = Arc::new(Control::default());
    {
        let mut imports = state.imports.lock().unwrap();
        if imports.running.contains_key(&id) {
            return Ok(());
        }
        imports.running.insert(id, control.clone());
    }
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
    let app = app.clone();
    let db = state.db.clone();
    tauri::async_runtime::spawn(async move {
        let result = run::run(db, gmail, id, control, report).await;
        let state = app.state::<AppState>();
        if let Err(e) = &result {
            state
                .sync_log
                .write(account, &format!("import stopped: {}", e.for_log()));
        }
        state.imports.lock().unwrap().running.remove(&id);
    });
    Ok(())
}

/// Goes on with an import the app was running when it last quit.
pub fn resume_interrupted(app: &AppHandle) {
    let state = app.state::<AppState>();
    let ids = import::interrupted(&state.db.conn()).unwrap_or_default();
    for id in ids {
        if let Err(e) = spawn(app, id) {
            let account = import::progress(&state.db.conn(), id)
                .map(|p| p.account_id)
                .unwrap_or(mail_core::model::AccountId(0));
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
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Choose a mailbox exported from Apple Mail")
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let picked = rx.await.ok().flatten();
    Ok(picked
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned()))
}

/// The mailboxes in an export and how many emails each holds. Reads the
/// whole export, so it can take a few seconds for a large one.
#[tauri::command]
#[specta::specta]
pub async fn import_preview(source: String) -> CmdResult<ExportPreview> {
    let preview = tauri::async_runtime::spawn_blocking(move || {
        import::preview(std::path::Path::new(&source))
    })
    .await
    .map_err(|e| CoreError::Other(format!("reading the export: {e}")))??;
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
    // Only accounts the app has.
    mail_core::db::accounts::get(&state.db.conn(), request.account_id)?;
    let id = {
        let db = state.db.clone();
        tauri::async_runtime::spawn_blocking(move || run::create(&db, &request))
            .await
            .map_err(|e| CoreError::Other(format!("starting the import: {e}")))??
    };
    spawn(&app, id)?;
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
    let mut progress = import::progress(&state.db.conn(), id)?;
    let imports = state.imports.lock().unwrap();
    if imports.running.contains_key(&id) {
        if let Some(latest) = imports.latest.get(&id) {
            progress.current = latest.current.clone();
            progress.waiting = latest.waiting;
            if let Some(current) = &progress.current {
                progress.bytes_done += current.sent;
            }
        }
    }
    Ok(Some(progress))
}

/// Pauses an import after the email being sent.
#[tauri::command]
#[specta::specta]
pub async fn import_pause(state: State<'_, AppState>, id: ImportId) -> CmdResult<()> {
    let control = state.imports.lock().unwrap().running.get(&id).cloned();
    if let Some(control) = control {
        control.pause();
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
        run::relocate(&state.db, id, &source)?;
    }
    spawn(&app, id)
}

/// Stops an import for good after the email being sent; what went in stays
/// in Gmail.
#[tauri::command]
#[specta::specta]
pub async fn import_stop(state: State<'_, AppState>, id: ImportId) -> CmdResult<()> {
    let control = state.imports.lock().unwrap().running.get(&id).cloned();
    match control {
        Some(control) => control.stop(),
        // Paused: nothing is running to hear it.
        None => {
            let progress = import::progress(&state.db.conn(), id)?;
            if progress.state != ImportState::Done {
                run::mark_stopped(&state.db, id)?;
            }
        }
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
    let skipped = tauri::async_runtime::spawn_blocking(move || import::skipped(&db.conn(), id))
        .await
        .map_err(|e| CoreError::Other(format!("reading the export: {e}")))??;
    Ok(skipped)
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
    let (file, span) = import::item_source(&state.db.conn(), item)?;
    let raw = import::mbox::read(&file, span)?;
    let (subject, _, _) = import::summary(&raw);
    let name = format!("{}.eml", subject.as_deref().unwrap_or("Email"));
    let target = mail_core::attachments::unique_path(&downloads, &name);
    std::fs::write(&target, &raw)
        .map_err(|e| CoreError::Other(format!("could not save to Downloads: {e}")))?;
    crate::files::quarantine(&target);
    Ok(target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or(name))
}
