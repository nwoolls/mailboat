//! Windows: the app's icon in the notification area, while Settings →
//! General → "Keep running when the window closes" is on. Closing the
//! window then hides it (`keep_running`), and the icon is the way back: a
//! click opens the window, and its menu has Open and Quit. The taskbar
//! icon's menu (`jump_list`) has the rest (owner, 2026-12-29). A dot on the
//! icon says there's unread mail, counted as the Dock's badge is (`badge`).
//!
//! The icon being there is what `keep_running` goes by, so if Windows
//! refuses it, closing the window quits. Should the icon go later (Explorer
//! ended), starting the app again shows the window.

// Off Windows only the tests use this module.
#![cfg_attr(not(windows), allow(dead_code))]

/// The app's blue, of the icon in the mockup.
const DOT: [u8; 3] = [0x4f, 0x9b, 0xff];

/// The icon with the unread dot in its top right corner, and a clear ring
/// around it that sets it off from the picture. `rgba` is a square, `size`
/// pixels wide.
fn with_dot(rgba: &[u8], size: u32) -> Vec<u8> {
    let mut out = rgba.to_vec();
    let size_f = size as f32;
    let radius = size_f * 0.21;
    let ring = size_f / 16.0;
    let (x0, y0) = (size_f - radius, radius);
    for (i, pixel) in out.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (i as u32 % size, i as u32 / size);
        let away = (x as f32 + 0.5 - x0).hypot(y as f32 + 0.5 - y0);
        // How much of the pixel the circle covers, for a smooth edge.
        let inside = |radius: f32| (radius - away + 0.5).clamp(0.0, 1.0);
        let (dot, cleared) = (inside(radius), inside(radius + ring));
        let under = f32::from(pixel[3]) / 255.0 * (1.0 - cleared);
        let alpha = dot + under * (1.0 - dot);
        if alpha > 0.0 {
            for (c, blue) in pixel.iter_mut().zip(DOT) {
                let mixed = f32::from(blue) * dot + f32::from(*c) * under * (1.0 - dot);
                *c = (mixed / alpha).round() as u8;
            }
        }
        pixel[3] = (alpha * 255.0).round() as u8;
    }
    out
}

#[cfg(windows)]
pub use icon::{follow, is_there, say_still_running, set_unread, update};

#[cfg(windows)]
mod icon {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Once;

    use mail_core::brand;
    use mail_core::mail::notify::Notice;
    use tauri::image::Image;
    use tauri::menu::{ContextMenu, Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager};

    use crate::keep_running::show_window;
    use crate::state::AppState;
    // Turns on Tauri's `tray-icon` feature.
    use windows_tray as _;

    const ID: &str = "main";
    const OPEN: &str = "tray-open";
    const QUIT: &str = "tray-quit";
    const ICON: Image<'_> = tauri::include_image!("icons/32x32.png");

    /// Whether there's unread mail, for an icon that comes later.
    static UNREAD: AtomicBool = AtomicBool::new(false);
    /// Whether the icon was last drawn with the dot. Windows can refuse a
    /// change (while Explorer starts again, say), so the two can differ.
    static DOTTED: AtomicBool = AtomicBool::new(false);

    fn picture(unread: bool) -> Image<'static> {
        if unread {
            Image::new_owned(
                super::with_dot(ICON.rgba(), ICON.width()),
                ICON.width(),
                ICON.height(),
            )
        } else {
            ICON
        }
    }

    /// Draws the icon as it should be. False when Windows has no such icon:
    /// Tauri's own stays even when Windows refused to add it, and changing
    /// it is what tells. On the main thread.
    fn draw(app: &AppHandle) -> bool {
        let Some(tray) = app.tray_by_id(ID) else {
            return false;
        };
        let unread = UNREAD.load(Ordering::Relaxed);
        let drawn = tray.set_icon(Some(picture(unread))).is_ok();
        if drawn {
            DOTTED.store(unread, Ordering::Relaxed);
        }
        drawn
    }

    /// Whether Windows has the icon, so the window can go. On the main
    /// thread.
    pub fn is_there(app: &AppHandle) -> bool {
        draw(app)
    }

    /// Shows the icon or takes it away, as the setting says. Best effort.
    pub fn follow(app: &AppHandle, on: bool) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if !on {
                handle.remove_tray_by_id(ID);
                // Turned off by "Delete all data" after the window closed: the
                // icon can't bring it back any more.
                if let Some(window) = handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        show_window(&handle);
                    }
                }
            } else if handle.tray_by_id(ID).is_none() {
                if let Err(e) = add(&handle) {
                    eprintln!("no icon in the notification area: {e}");
                }
            }
        });
    }

    fn add(app: &AppHandle) -> tauri::Result<()> {
        let open = MenuItem::with_id(
            app,
            OPEN,
            format!("Open {}", brand::NAME),
            true,
            None::<&str>,
        )?;
        let quit = MenuItem::with_id(app, QUIT, "Quit", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;
        make_first_bold(&menu);
        // Once: Tauri keeps a menu's listener when its icon goes.
        static LISTEN: Once = Once::new();
        LISTEN.call_once(|| {
            app.on_menu_event(|app, event| match event.id().as_ref() {
                OPEN => show_window(app),
                QUIT => app.exit(0),
                _ => {}
            });
        });
        let unread = UNREAD.load(Ordering::Relaxed);
        TrayIconBuilder::with_id(ID)
            .icon(picture(unread))
            .tooltip(brand::NAME)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_window(tray.app_handle());
                }
            })
            .build(app)?;
        DOTTED.store(unread, Ordering::Relaxed);
        Ok(())
    }

    /// Bold is how Windows marks what a click on the icon itself does.
    fn make_first_bold(menu: &Menu<tauri::Wry>) {
        use windows::Win32::UI::WindowsAndMessaging::{SetMenuDefaultItem, HMENU};
        if let Ok(handle) = menu.hpopupmenu() {
            // SAFETY: the handle belongs to `menu`, which is alive here; the
            // item is given by its position.
            let _ = unsafe { SetMenuDefaultItem(HMENU(handle as *mut _), 0, 1) };
        }
    }

    pub fn set_unread(app: &AppHandle, unread: bool) {
        UNREAD.store(unread, Ordering::Relaxed);
        update(app);
    }

    /// Adds or takes away the dot if it isn't as it should be. Called every
    /// second, so a change Windows refused is tried again.
    pub fn update(app: &AppHandle) {
        if UNREAD.load(Ordering::Relaxed) == DOTTED.load(Ordering::Relaxed)
            || app.tray_by_id(ID).is_none()
        {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            draw(&handle);
        });
    }

    /// The first time the window closes into the icon, a notification says
    /// where the app went.
    pub fn say_still_running(app: &AppHandle) {
        let app = app.clone();
        // The database can be busy, so not on the caller's thread, which
        // draws the window.
        std::thread::spawn(move || {
            let Some(state) = app.try_state::<AppState>() else {
                return;
            };
            let first = mail_core::settings::first_close(&state.db.conn()).unwrap_or(false);
            if first {
                let notice = Notice {
                    title: format!("{} is still running", brand::NAME),
                    body: "To quit it, right-click its icon in the notification area.".into(),
                    thread: None,
                };
                crate::notifications::show(&app, vec![notice]);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_unread_dot_sits_in_the_corner_and_leaves_the_rest_alone() {
        let icon = tauri::include_image!("icons/32x32.png");
        assert_eq!((icon.width(), icon.height()), (32, 32));
        let dotted = with_dot(icon.rgba(), 32);
        assert_eq!(dotted.len(), icon.rgba().len());
        let pixel = |of: &[u8], x: usize, y: usize| -> [u8; 4] {
            of[(y * 32 + x) * 4..][..4].try_into().unwrap()
        };
        let [r, g, b] = DOT;
        assert_eq!(pixel(&dotted, 25, 6), [r, g, b, 255]);
        // The ring around it is clear.
        assert_eq!(pixel(&dotted, 17, 6)[3], 0);
        for (x, y) in [(5, 5), (16, 20), (30, 30), (2, 28)] {
            assert_eq!(pixel(&dotted, x, y), pixel(icon.rgba(), x, y), "{x},{y}");
        }
    }
}
