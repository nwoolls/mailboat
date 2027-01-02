//! Conversations in windows of their own (`mail_core::conversation_window`
//! names them and decides whether one opens). Each window runs its own copy
//! of the page, made by the same builder as the main window
//! (`app_window`), so mail in it is held to the same rules.
//!
//! What the windows have to share goes through here: the settings a page
//! keeps in its own storage (text size, transparency…), since a demo's or a
//! clean start's windows each have storage of their own, and commands a
//! conversation window hands to the main one (New message, Reply).

use std::collections::BTreeMap;
use std::sync::Mutex;

use mail_core::conversation_window::{self, Opening};
use mail_core::model::ThreadId;
use mail_core::CoreError;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_specta::Event;

use crate::app_window;
use crate::error::CmdResult;
use crate::events::{AccountsChangedEvent, MailChangedEvent};
use crate::state::AppState;

/// A new window's size: enough for an email's usual width.
const SIZE: (f64, f64) = (760.0, 720.0);
/// How far a new window is from the last one, down and to the right.
const STEP: f64 = 28.0;

/// A command a conversation window handed to the main one, which has just
/// been brought forward: about the window's conversation, or none (New
/// message, Search…).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowCommandEvent {
    /// Its ID in `features/commands`, or `settings`.
    pub command: String,
    pub thread_id: Option<ThreadId>,
}

/// A setting a page keeps in its own storage changed in one window; the
/// others take it on.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct PageSettingEvent {
    /// The window it changed in, which has it already.
    pub window: String,
    pub key: String,
    pub value: String,
}

/// A setting or a sender's choice kept in Rust changed in one window, so
/// the others read theirs again.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SettingsChangedEvent {
    pub window: String,
}

/// The page settings changed since the app started, for a window opened
/// later. In memory only: each page also keeps its own.
#[derive(Default)]
pub struct PageSettings(Mutex<BTreeMap<String, String>>);

impl PageSettings {
    /// Deleting all data starts the settings over.
    pub fn forget(&self) {
        self.0.lock().unwrap().clear();
    }
}

/// Opens a conversation in its own window, or brings that window forward.
// Async: on Windows, building a window in a command that runs on the main
// thread never finishes.
#[tauri::command]
#[specta::specta]
pub async fn conversation_window_open(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: ThreadId,
) -> CmdResult<()> {
    let open = app.webview_windows();
    let opening =
        conversation_window::opening(&state.db.conn(), open.keys().map(String::as_str), thread_id)?;
    let (label, title) = match opening {
        Opening::Show(label) => {
            bring_forward(&app, &label);
            return Ok(());
        }
        Opening::New { label, title } => (label, title),
    };
    let beside = last_opened(&app);
    let window = app_window::builder(&app, |config| {
        config.label.clone_from(&label);
        config.title = title;
        (config.width, config.height) = SIZE;
    })
    .and_then(|builder| builder.build());
    let window = match window {
        Ok(window) => window,
        // Asked for twice at once: the other one opened it.
        Err(tauri::Error::WindowLabelAlreadyExists(_)) => {
            bring_forward(&app, &label);
            return Ok(());
        }
        Err(e) => return Err(CoreError::Other(format!("open the window: {e}")).into()),
    };
    // The conversation can have gone, or been given another subject, while
    // the window was being built.
    retitle_soon(&app);
    if let Some(beside) = beside {
        let _ = place_after(&window, &beside);
    }
    // It can have come to the front while it was being built, before its
    // events were listened to.
    if window.is_focused().unwrap_or(false) {
        crate::menu::focused(&app, &label);
    }
    *app.state::<LastOpened>().0.lock().unwrap() = Some(label);
    Ok(())
}

/// The newest conversation window still open, which the next one is placed
/// after.
fn last_opened(app: &AppHandle) -> Option<WebviewWindow> {
    let last = app.state::<LastOpened>().0.lock().unwrap().clone();
    last.and_then(|label| app.get_webview_window(&label))
}

/// The name of the conversation window opened last.
#[derive(Default)]
pub struct LastOpened(Mutex<Option<String>>);

/// Down and to the right of `beside`, as the system's own apps place a
/// second window, and still on the screen.
fn place_after(window: &WebviewWindow, beside: &WebviewWindow) -> tauri::Result<()> {
    if beside.is_minimized()? || beside.is_fullscreen()? || beside.is_maximized()? {
        return Ok(());
    }
    let at = beside.outer_position()?;
    let step = (STEP * beside.scale_factor()?).round() as i32;
    window.set_position(tauri::PhysicalPosition::new(at.x + step, at.y + step))?;
    crate::window_place::keep_on_screen(window)
}

/// Shown, out of the Dock or taskbar, in front.
pub fn bring_forward(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Closes the conversation window that asks (its Close window button, and
/// Ctrl+W where there's no menu bar). Never the main window, which has its
/// own rules (`keep_running`).
#[tauri::command]
#[specta::specta]
pub fn conversation_window_close(window: WebviewWindow) -> CmdResult<()> {
    if conversation_window::thread_of(window.label()).is_some() {
        window
            .close()
            .map_err(|e| CoreError::Other(format!("close the window: {e}")))?;
    }
    Ok(())
}

/// Brings the main window forward to run a command a conversation window
/// doesn't run itself. `about_conversation`: on that window's conversation.
#[tauri::command]
#[specta::specta]
pub fn main_window_command(
    app: AppHandle,
    window: WebviewWindow,
    command: String,
    about_conversation: bool,
) -> CmdResult<()> {
    let thread_id = about_conversation
        .then(|| conversation_window::thread_of(window.label()))
        .flatten();
    crate::keep_running::show_window(&app);
    let _ = MainWindowCommandEvent { command, thread_id }.emit_to(&app, app_window::MAIN);
    Ok(())
}

/// A page's own setting changed: the other windows take it on.
#[tauri::command]
#[specta::specta]
pub fn page_setting_share(
    app: AppHandle,
    window: WebviewWindow,
    shared: State<'_, PageSettings>,
    key: String,
    value: String,
) -> CmdResult<()> {
    shared.0.lock().unwrap().insert(key.clone(), value.clone());
    let _ = PageSettingEvent {
        window: window.label().into(),
        key,
        value,
    }
    .emit(&app);
    Ok(())
}

/// The page settings changed since the app started, by key.
#[tauri::command]
#[specta::specta]
pub fn page_settings_shared(shared: State<'_, PageSettings>) -> BTreeMap<String, String> {
    shared.0.lock().unwrap().clone()
}

/// Keeps the windows' titles to their conversations' subjects: when one is
/// gone, its subject goes from the title at once (and from the Window menu
/// and the taskbar, which show it), whether or not its page is running.
pub fn follow_mail(app: &AppHandle) {
    let handle = app.clone();
    MailChangedEvent::listen_any(app, move |_| retitle_soon(&handle));
    let handle = app.clone();
    AccountsChangedEvent::listen_any(app, move |_| retitle_soon(&handle));
}

/// The open conversation windows, with the conversation each is for.
fn open_now(app: &AppHandle) -> Vec<(ThreadId, WebviewWindow)> {
    app.webview_windows()
        .into_iter()
        .filter_map(|(label, window)| Some((conversation_window::thread_of(&label)?, window)))
        .collect()
}

/// On a thread of its own: a listener runs where its event was sent from,
/// which may hold the database. One at a time, so a subject read earlier
/// can't replace one read later.
fn retitle_soon(app: &AppHandle) {
    let open = open_now(app);
    if open.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let _turn = ONE_AT_A_TIME.lock().unwrap();
        for (id, window) in open {
            let title = conversation_window::title(&state.db.conn(), id);
            let title = match title {
                Ok(title) => title,
                Err(CoreError::NotFound(_)) => mail_core::brand::NAME.into(),
                // The cache couldn't be read just now: that says nothing.
                Err(_) => continue,
            };
            if window.title().ok().as_deref() != Some(title.as_str()) {
                let _ = window.set_title(&title);
            }
        }
    });
}

/// What a window's events mean for the conversation windows: with the main
/// window closed for good, which quits the app, they close too. (Where
/// closing it only hides it, they stay.)
pub fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    let app = window.app_handle();
    match event {
        tauri::WindowEvent::Focused(true) => crate::menu::focused(app, window.label()),
        tauri::WindowEvent::Destroyed if window.label() == app_window::MAIN => {
            for (_, open) in open_now(app) {
                let _ = open.close();
            }
        }
        tauri::WindowEvent::Destroyed => {
            crate::menu::closed(app, window.label());
            crate::email_menu::closed(window.label());
        }
        _ => {}
    }
}
