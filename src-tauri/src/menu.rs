//! The macOS menu bar: Tauri's standard menu plus the app → Settings… (⌘,),
//! as in MonoCode's `menu.rs` and every Mac app, and the app's own
//! commands. The window decides those (`features/commands`: one list for
//! the menu bar, the right-click menu and ⌘K) and sends them here with
//! `menu_bar_set`; their names and whether they're on follow with
//! `menu_bar_update`. Choosing one sends `MenuCommandEvent` back.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::menu::MenuItem;
use tauri::AppHandle;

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
        // With the window closed (keep_running.rs), a command from the menu
        // bar would act out of sight: bring the window back first.
        if id == OPEN_SETTINGS || id.starts_with(COMMAND_PREFIX) {
            crate::keep_running::show_window(app);
        }
        if id == OPEN_SETTINGS {
            let _ = crate::events::OpenSettingsEvent.emit(app);
        } else if let Some(command) = id.strip_prefix(COMMAND_PREFIX) {
            let _ = crate::events::MenuCommandEvent(command.to_string()).emit(app);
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
pub fn set(app: &AppHandle, specs: &[MenuSpec]) -> tauri::Result<()> {
    use tauri::Manager;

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
    result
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

/// New names and on/off states for the window's commands.
#[cfg(target_os = "macos")]
pub fn update(app: &AppHandle, states: &[MenuItemState]) -> tauri::Result<()> {
    use tauri::Manager;

    let items = app.state::<MenuBar>().0.lock().unwrap().items.clone();
    for state in states {
        if let Some(item) = items.get(&state.id) {
            item.set_text(&state.title)?;
            item.set_enabled(state.enabled)?;
        }
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn install(_app: &AppHandle) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn set(_app: &AppHandle, _specs: &[MenuSpec]) -> tauri::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn update(_app: &AppHandle, _states: &[MenuItemState]) -> tauri::Result<()> {
    Ok(())
}
