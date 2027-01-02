//! The macOS menu bar: Tauri's standard menu plus the app → Settings… (⌘,),
//! as in MonoCode's `menu.rs` and every Mac app, and the app's own
//! commands. The window decides those (`features/commands`: one list for
//! the menu bar, the right-click menu and ⌘K) and sends them here with
//! `menu_bar_set`; their names and whether they're on follow with
//! `menu_bar_update`. Choosing one sends `MenuCommandEvent` back.
//!
//! The Mac has one menu bar for every window, so it's about the one in
//! front: each window says its own commands' names and on/off states, the
//! menu bar shows those of the window in front, and a command chosen goes
//! to that window only. One that a conversation's own window doesn't run
//! itself (New message) it hands to the main window
//! (`conversation_windows::main_window_command`).

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::menu::MenuItem;
use tauri::AppHandle;

#[cfg(target_os = "macos")]
use crate::app_window::MAIN;

#[cfg(target_os = "macos")]
const OPEN_SETTINGS: &str = "open_settings";
/// The window's commands' menu IDs start with this.
#[cfg(target_os = "macos")]
const COMMAND_PREFIX: &str = "cmd:";

/// One of the window's menus: joins macOS's own of that name (File,
/// View), or is added before Window.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MenuSpec {
    pub title: String,
    pub items: Vec<MenuEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum MenuEntry {
    Item {
        id: String,
        title: String,
        /// Tauri's accelerator form, e.g. "Shift+Cmd+R".
        accel: Option<String>,
        enabled: bool,
    },
    Separator,
}

/// A command's current name and whether it can be chosen.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MenuItemState {
    pub id: String,
    pub title: String,
    pub enabled: bool,
}

/// The menu bar set at launch and what the window added to it (macOS
/// only: elsewhere there's no menu bar).
#[derive(Default)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct MenuBar(Mutex<Bar>);

#[derive(Default)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct Bar {
    /// The bar `install` set. It stays the app's menu bar: the window's
    /// menus are added to it rather than swapped in as a new bar (issue
    /// #432 reports the old bar's titles left drawn under a swapped-in one).
    menu: Option<tauri::menu::Menu<tauri::Wry>>,
    /// What `set` added, so a second call takes it out first.
    added: Vec<Added>,
    /// The window's menu items, by command ID, for updates.
    items: HashMap<String, MenuItem<tauri::Wry>>,
    /// Each window's own names and states for them, by its name.
    states: HashMap<String, Vec<MenuItemState>>,
    /// The conversation window in front, or None for the main one (also
    /// when it's hidden and no other window is open).
    front: Option<String>,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Added {
    /// One of the window's own menus (Go, Mailbox…).
    Menu(tauri::menu::Submenu<tauri::Wry>),
    /// Items put at the top of one of macOS's menus (File, View).
    Items(
        tauri::menu::Submenu<tauri::Wry>,
        Vec<tauri::menu::MenuItemKind<tauri::Wry>>,
    ),
}

/// Adds Settings… to the standard menu bar Tauri sets on macOS before
/// setup, and keeps that bar: the window's commands are added to it later.
/// Other platforms keep no menu bar (Settings opens from the sidebar's gear
/// there).
#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    use tauri::Manager;
    use tauri_specta::Event;

    // Tauri sets its default bar before setup. If it ever doesn't, set one.
    let menu = match app.menu() {
        Some(menu) => menu,
        None => {
            let menu = tauri::menu::Menu::default(app)?;
            app.set_menu(menu.clone())?;
            menu
        }
    };
    add_settings(app, &menu)?;
    app.state::<MenuBar>().0.lock().unwrap().menu = Some(menu);
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if id == OPEN_SETTINGS {
            crate::keep_running::show_window(app);
            let _ = crate::events::OpenSettingsEvent.emit(app);
        } else if let Some(command) = id.strip_prefix(COMMAND_PREFIX) {
            let front = app.state::<MenuBar>().0.lock().unwrap().front.clone();
            // With its window closed (keep_running.rs) or minimized, a
            // command from the menu bar would act out of sight: bring the
            // window back first.
            let window = match front.filter(|label| app.get_webview_window(label).is_some()) {
                Some(label) => {
                    crate::conversation_windows::bring_forward(app, &label);
                    label
                }
                None => {
                    crate::keep_running::show_window(app);
                    MAIN.to_string()
                }
            };
            let _ = crate::events::MenuCommandEvent(command.to_string()).emit_to(app, window);
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
fn add_settings(app: &AppHandle, menu: &tauri::menu::Menu<tauri::Wry>) -> tauri::Result<()> {
    use tauri::menu::{MenuItemBuilder, MenuItemKind, PredefinedMenuItem};

    // The app menu comes first: About the app, a separator, then Services…
    // Settings goes after the separator, with its own below it.
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        let settings = MenuItemBuilder::with_id(OPEN_SETTINGS, "Settings…")
            .accelerator("CmdOrCtrl+,")
            .build(app)?;
        app_menu.insert_items(&[&settings, &PredefinedMenuItem::separator(app)?], 2)?;
    }
    Ok(())
}

/// Adds the window's menus to the bar `install` set (safe to call again:
/// what an earlier call added is taken out first).
#[cfg(target_os = "macos")]
pub fn set(window: &tauri::WebviewWindow, specs: &[MenuSpec]) -> tauri::Result<()> {
    use tauri::Manager;

    // Its menus are the menu bar's; a conversation's window only says which
    // of them it can do.
    if window.label() != MAIN {
        return Ok(());
    }
    let app = window.app_handle();

    // The lock isn't held while the menus change: take what's needed, put
    // the result back at the end.
    let state = app.state::<MenuBar>();
    let (menu, earlier) = {
        let mut bar = state.0.lock().unwrap();
        bar.items.clear();
        (bar.menu.clone(), std::mem::take(&mut bar.added))
    };
    let Some(menu) = menu else {
        // `install` runs at setup, before any window can call this.
        return Ok(());
    };
    // An entry that isn't in its menu (a step that failed before it was
    // inserted) is already out: muda's error for that is ignored.
    for added in earlier {
        match added {
            Added::Menu(submenu) => {
                let _ = menu.remove(&submenu);
            }
            Added::Items(submenu, items) => {
                for item in &items {
                    let _ = submenu.remove(item);
                }
            }
        }
    }

    let mut made = HashMap::new();
    let mut added = Vec::new();
    // What was added is kept even if a step fails, so the next call can
    // still take it out.
    let result = add(app, &menu, specs, &mut made, &mut added);
    let mut bar = state.0.lock().unwrap();
    bar.added = added;
    bar.items = made;
    bar.states.insert(MAIN.into(), states_in(specs));
    let front = bar.front.clone();
    drop(bar);
    if let Some(front) = front {
        show_states(app, &front)?;
    }
    result
}

/// The names and states the menus were built with.
#[cfg(target_os = "macos")]
fn states_in(specs: &[MenuSpec]) -> Vec<MenuItemState> {
    specs
        .iter()
        .flat_map(|spec| &spec.items)
        .filter_map(|entry| match entry {
            MenuEntry::Item {
                id, title, enabled, ..
            } => Some(MenuItemState {
                id: id.clone(),
                title: title.clone(),
                enabled: *enabled,
            }),
            MenuEntry::Separator => None,
        })
        .collect()
}

/// Adds the window's menus to `menu`, noting each in `added` as it goes.
#[cfg(target_os = "macos")]
fn add(
    app: &AppHandle,
    menu: &tauri::menu::Menu<tauri::Wry>,
    specs: &[MenuSpec],
    made: &mut HashMap<String, MenuItem<tauri::Wry>>,
    added: &mut Vec<Added>,
) -> tauri::Result<()> {
    use tauri::menu::{
        IsMenuItem, MenuItemBuilder, MenuItemKind, PredefinedMenuItem, Submenu, SubmenuBuilder,
    };

    for spec in specs {
        let mut items: Vec<MenuItemKind<tauri::Wry>> = Vec::new();
        for entry in &spec.items {
            match entry {
                MenuEntry::Separator => items.push(MenuItemKind::Predefined(
                    PredefinedMenuItem::separator(app)?,
                )),
                MenuEntry::Item {
                    id,
                    title,
                    accel,
                    enabled,
                } => {
                    let mut builder =
                        MenuItemBuilder::with_id(format!("{COMMAND_PREFIX}{id}"), title)
                            .enabled(*enabled);
                    if let Some(accel) = accel {
                        builder = builder.accelerator(accel);
                    }
                    let item = builder.build(app)?;
                    made.insert(id.clone(), item.clone());
                    items.push(MenuItemKind::MenuItem(item));
                }
            }
        }
        let refs: Vec<&dyn IsMenuItem<tauri::Wry>> = items
            .iter()
            .map(|i| i as &dyn IsMenuItem<tauri::Wry>)
            .collect();
        // Bind before matching: the list is read once, not held.
        let existing: Vec<MenuItemKind<tauri::Wry>> = menu.items()?;
        let same_name = existing.iter().find_map(|kind| match kind {
            MenuItemKind::Submenu(s) if s.text().ok().as_deref() == Some(spec.title.as_str()) => {
                Some(s.clone())
            }
            _ => None,
        });
        match same_name {
            // macOS's own File and View: ours first, then a separator.
            Some(submenu) => {
                let has_own = !submenu.items()?.is_empty();
                let separator = PredefinedMenuItem::separator(app)?;
                // Noted before it's inserted, so a failure part way still
                // leaves it to take out.
                let mut noted = items.clone();
                if has_own {
                    noted.push(MenuItemKind::Predefined(separator.clone()));
                }
                added.push(Added::Items(submenu.clone(), noted));
                submenu.insert_items(&refs, 0)?;
                if has_own {
                    submenu.insert(&separator, refs.len())?;
                }
            }
            // A new menu, before Window (second to last, before Help).
            None => {
                let submenu: Submenu<tauri::Wry> =
                    SubmenuBuilder::new(app, &spec.title).items(&refs).build()?;
                let at = existing.len().saturating_sub(2);
                added.push(Added::Menu(submenu.clone()));
                menu.insert(&submenu, at)?;
            }
        }
    }
    Ok(())
}

/// New names and on/off states for a window's commands, shown while it's
/// the one in front.
#[cfg(target_os = "macos")]
pub fn update(window: &tauri::WebviewWindow, states: Vec<MenuItemState>) -> tauri::Result<()> {
    use tauri::Manager;

    let app = window.app_handle();
    let label = window.label();
    let in_front = {
        let state = app.state::<MenuBar>();
        let mut bar = state.0.lock().unwrap();
        bar.states.insert(label.into(), states);
        bar.front.as_deref().unwrap_or(MAIN) == label
    };
    if in_front {
        show_states(app, label)?;
    }
    Ok(())
}

/// Gives the menu bar a window's names and states.
#[cfg(target_os = "macos")]
fn show_states(app: &AppHandle, window: &str) -> tauri::Result<()> {
    use tauri::Manager;

    // The lock isn't held while the items change.
    let (items, states) = {
        let state = app.state::<MenuBar>();
        let bar = state.0.lock().unwrap();
        let states = bar.states.get(window).cloned().unwrap_or_default();
        (bar.items.clone(), states)
    };
    for state in states {
        if let Some(item) = items.get(&state.id) {
            item.set_text(&state.title)?;
            item.set_enabled(state.enabled)?;
        }
    }
    Ok(())
}

/// A window came to the front: the menu bar is about it now.
#[cfg(target_os = "macos")]
pub fn focused(app: &AppHandle, window: &str) {
    use tauri::Manager;

    app.state::<MenuBar>().0.lock().unwrap().front = (window != MAIN).then(|| window.into());
    let _ = show_states(app, window);
}

/// A conversation's window is gone: the menu bar is about the main one until
/// another comes to the front.
#[cfg(target_os = "macos")]
pub fn closed(app: &AppHandle, window: &str) {
    use tauri::Manager;

    let was_front = {
        let state = app.state::<MenuBar>();
        let mut bar = state.0.lock().unwrap();
        bar.states.remove(window);
        let was_front = bar.front.as_deref() == Some(window);
        if was_front {
            bar.front = None;
        }
        was_front
    };
    if was_front {
        let _ = show_states(app, MAIN);
    }
}

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn set(_window: &tauri::WebviewWindow, _specs: &[MenuSpec]) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn update(_window: &tauri::WebviewWindow, _states: Vec<MenuItemState>) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn focused(_app: &AppHandle, _window: &str) {}

#[cfg(not(target_os = "macos"))]
pub fn closed(_app: &AppHandle, _window: &str) {}
