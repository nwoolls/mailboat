//! Commands for tasks made from emails (`mail_core::email_tasks`) and the
//! task app they go to (Settings → Integrations). In demo mode the task app
//! is made up: connecting and adding ask nothing of anyone.

use mail_core::email_tasks::{self, EmailTask, NewEmailTask, Target, UnsentEmailTasks};
use mail_core::model::{EmailTaskId, MessageId};
use mail_core::settings::{self, AppSettings, TaskApp};
use mail_core::CoreError;
use tauri::State;

use crate::error::CmdResult;
use crate::state::AppState;

/// How long the demo's sign-in takes, so its button is seen waiting.
const DEMO_SIGN_IN: std::time::Duration = std::time::Duration::from_millis(600);

fn set_task_app(state: &AppState, app: Option<TaskApp>) -> CmdResult<AppSettings> {
    let conn = state.db.conn();
    let mut saved = settings::load(&conn)?;
    if saved.task_app != app {
        saved.task_app = app;
        settings::save(&conn, &saved)?;
    }
    Ok(saved)
}

/// Connects Todoist through the browser, and returns the settings with it.
#[tauri::command]
#[specta::specta]
pub async fn todoist_connect(state: State<'_, AppState>) -> CmdResult<AppSettings> {
    let cancel = state.todoist_cancel.notified();
    if state.demo.is_some() {
        tokio::select! {
            _ = tokio::time::sleep(DEMO_SIGN_IN) => {}
            _ = cancel => return Err(CoreError::Cancelled.into()),
        }
    } else {
        let open = |url: &str| {
            open::that_detached(url)
                .map_err(|e| CoreError::Other(format!("could not open the browser: {e}")))
        };
        state.todoist.connect(open, cancel).await?;
    }
    set_task_app(&state, Some(TaskApp::Todoist))
}

/// Stops waiting for the browser.
#[tauri::command]
#[specta::specta]
pub fn todoist_connect_cancel(state: State<'_, AppState>) {
    state.todoist_cancel.notify_waiters();
}

/// Forgets the sign-in to Todoist. The tasks stay there, and the emails
/// they came from still show them.
#[tauri::command]
#[specta::specta]
pub async fn todoist_disconnect(state: State<'_, AppState>) -> CmdResult<AppSettings> {
    state.todoist.disconnect().await?;
    set_task_app(&state, None)
}

/// Saves the form's task. `email_task_send` takes it to the task app, once
/// it can no longer be undone. `replaces`: the refused task whose form it is.
#[tauri::command]
#[specta::specta]
pub fn email_task_add(
    state: State<'_, AppState>,
    task: NewEmailTask,
    replaces: Option<EmailTaskId>,
) -> CmdResult<EmailTask> {
    let conn = state.db.conn();
    let app = settings::load(&conn)?.task_app.ok_or_else(|| {
        CoreError::TaskAppSignedOut("Connect a task app in Settings → Integrations first.".into())
    })?;
    Ok(email_tasks::add(&conn, app, &task, replaces)?)
}

/// Undo: false when the task has already gone.
#[tauri::command]
#[specta::specta]
pub fn email_task_undo(state: State<'_, AppState>, id: EmailTaskId) -> CmdResult<bool> {
    Ok(email_tasks::undo(&state.db.conn(), id)?)
}

/// Takes a saved task to the task app. When that fails, `email_tasks_unsent`
/// has it with the reason. A sign-in that ended counts as disconnected from here on.
#[tauri::command]
#[specta::specta]
pub async fn email_task_send(state: State<'_, AppState>, id: EmailTaskId) -> CmdResult<()> {
    let target = if state.demo.is_some() {
        Target::Demo
    } else {
        Target::Todoist(&state.todoist)
    };
    let sent = email_tasks::send(&state.db, target, id).await;
    if let Err(CoreError::TaskAppSignedOut(_)) = &sent {
        set_task_app(&state, None)?;
    }
    Ok(sent?)
}

/// The tasks made from an email, for the line above it.
#[tauri::command]
#[specta::specta]
pub fn email_tasks(state: State<'_, AppState>, message_id: MessageId) -> CmdResult<Vec<EmailTask>> {
    Ok(email_tasks::for_message(&state.db.conn(), message_id)?)
}

/// The tasks still to send, and the ones to ask the person about.
#[tauri::command]
#[specta::specta]
pub fn email_tasks_unsent(state: State<'_, AppState>) -> CmdResult<UnsentEmailTasks> {
    Ok(email_tasks::unsent(&state.db.conn())?)
}

/// Forgets a refused task: its form was closed.
#[tauri::command]
#[specta::specta]
pub fn email_task_forget(state: State<'_, AppState>, id: EmailTaskId) -> CmdResult<()> {
    Ok(email_tasks::forget(&state.db.conn(), id)?)
}

/// Opens a task in the browser.
#[tauri::command]
#[specta::specta]
pub fn email_task_open(state: State<'_, AppState>, id: EmailTaskId) -> CmdResult<()> {
    if state.demo.is_some() {
        return Err(CoreError::Invalid(
            "The demo’s Todoist is made up, so there’s no task to open.".into(),
        )
        .into());
    }
    let url = email_tasks::url(&state.db.conn(), id)?;
    open::that_detached(&url)
        .map_err(|e| CoreError::Other(format!("could not open the task: {e}")))?;
    Ok(())
}
