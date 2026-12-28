//! Commands for calendar events made from emails
//! (`mail_core::email_events`). In demo mode the calendar is the demo's own.

use mail_core::email_events::{
    self as core, EmailEvent, EventStart, NewEmailEvent, UnsentEmailEvents,
};
use mail_core::model::{EmailEventId, MessageId};
use mail_core::CoreError;
use tauri::State;

use crate::error::CmdResult;
use crate::state::AppState;

/// How long the form waits for an email's text that isn't cached.
const TEXT_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

/// What an event's form starts with: the people on the email and its text.
#[tauri::command]
#[specta::specta]
pub async fn email_event_start(
    state: State<'_, AppState>,
    message_id: MessageId,
) -> CmdResult<EventStart> {
    let (account, _) = mail_core::db::store::message_gmail_ref(&state.db.conn(), message_id)?;
    if let Ok(gmail) = state.gmail_for(account) {
        // Without it, the snippet stands in.
        let gmail = gmail.interactive();
        let body = mail_core::sync::fetch_body(&state.db, &gmail, message_id);
        let _ = tokio::time::timeout(TEXT_WAIT, body).await;
    }
    Ok(core::start(&state.db, message_id)?)
}

/// Saves the form's event. `email_event_send` takes it to the calendar, once
/// it can no longer be undone. `replaces`: the refused event whose form it is.
#[tauri::command]
#[specta::specta]
pub fn email_event_add(
    state: State<'_, AppState>,
    event: NewEmailEvent,
    replaces: Option<EmailEventId>,
) -> CmdResult<EmailEvent> {
    Ok(core::add(&state.db.conn(), &event, replaces)?)
}

/// Undo: false when the event has already gone.
#[tauri::command]
#[specta::specta]
pub fn email_event_undo(state: State<'_, AppState>, id: EmailEventId) -> CmdResult<bool> {
    Ok(core::undo(&state.db.conn(), id)?)
}

/// Takes a saved event to its account's calendar. When that fails,
/// `email_events_unsent` has it with the reason.
#[tauri::command]
#[specta::specta]
pub async fn email_event_send(state: State<'_, AppState>, id: EmailEventId) -> CmdResult<()> {
    let account = core::account_of(&state.db.conn(), id)?;
    let gmail = state.gmail_for(account).map(|g| g.interactive());
    Ok(core::send(&state.db, gmail, id).await?)
}

/// The events made from an email, for the line above it.
#[tauri::command]
#[specta::specta]
pub fn email_events(
    state: State<'_, AppState>,
    message_id: MessageId,
) -> CmdResult<Vec<EmailEvent>> {
    Ok(core::for_message(&state.db.conn(), message_id)?)
}

/// The events still to send, and the ones to ask the person about.
#[tauri::command]
#[specta::specta]
pub fn email_events_unsent(state: State<'_, AppState>) -> CmdResult<UnsentEmailEvents> {
    Ok(core::unsent(&state.db.conn())?)
}

/// Forgets a refused event: its form was closed.
#[tauri::command]
#[specta::specta]
pub fn email_event_forget(state: State<'_, AppState>, id: EmailEventId) -> CmdResult<()> {
    Ok(core::forget(&state.db.conn(), id)?)
}

/// Opens an event in Google Calendar, in the browser.
#[tauri::command]
#[specta::specta]
pub fn email_event_open(state: State<'_, AppState>, id: EmailEventId) -> CmdResult<()> {
    if state.demo.is_some() {
        return Err(CoreError::Invalid(
            "The demo’s calendar is made up, so there’s no event to open.".into(),
        )
        .into());
    }
    let url = core::url(&state.db.conn(), id)?;
    open::that_detached(&url)
        .map_err(|e| CoreError::Other(format!("could not open the event: {e}")))?;
    Ok(())
}
