//! On macOS, closing the window keeps the app running, as Apple Mail does:
//! sync, notifications and the Dock badge go on, and clicking the Dock icon
//! (or a notification) opens the window again. Quit (⌘Q, or the Dock
//! icon's menu) ends the app. Elsewhere, closing the window still quits
//! (Windows' choice waits on a mockup: docs/ROADMAP.md, 0.6.0).
//!
//! The window is hidden rather than closed, so it opens again as it was. A
//! window in full screen leaves full screen first and hides once it has:
//! hidden mid-way, it would leave an empty desktop behind. AppKit says when
//! it has with `NSWindowDidExitFullScreenNotification`. While that hide is
//! pending, another close (⌘W held down) only waits for it, since the
//! runtime already reports the window as out of full screen. The pending
//! hide is dropped when the window enters full screen again (the green
//! button during the exit), and when the person brings the window back
//! (the Dock icon, a notification, a link, a menu command). It also lapses
//! after a few seconds, far longer than the exit takes, so a transition
//! macOS gave up on can't leave the close button doing nothing or hide the
//! window at some later, unrelated exit.

#[cfg(target_os = "macos")]
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Window, WindowEvent};

/// When the window was closed in full screen, to hide once it has left it.
#[cfg(target_os = "macos")]
static PENDING_HIDE: Mutex<Option<Instant>> = Mutex::new(None);

/// How long a pending hide waits for the exit from full screen.
#[cfg(target_os = "macos")]
const PENDING_FOR: Duration = Duration::from_secs(5);

/// Whether a hide is pending and still within `PENDING_FOR`; with `take`,
/// it's dropped too.
#[cfg(target_os = "macos")]
fn pending(take: bool) -> bool {
    let mut since = PENDING_HIDE.lock().unwrap();
    let live = since.is_some_and(|t| t.elapsed() < PENDING_FOR);
    if take || !live {
        *since = None;
    }
    live
}

/// The main window's close button, ⌘W or File → Close Window: hides it on
/// macOS instead of closing it.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    #[cfg(target_os = "macos")]
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() != "main" {
            return;
        }
        api.prevent_close();
        if pending(false) {
            return;
        }
        if window.is_fullscreen().unwrap_or(false) {
            *PENDING_HIDE.lock().unwrap() = Some(Instant::now());
            let _ = window.set_fullscreen(false);
        } else {
            let _ = window.hide();
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, event);
}

/// The Dock icon clicked while the window is still on screen, such as
/// during the exit from full screen after a close: the person wants it
/// back, so a pending hide is dropped.
#[cfg(target_os = "macos")]
pub fn keep_shown() {
    pending(true);
}

/// Brings the main window back: shown, out of the Dock, in front.
pub fn show_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    keep_shown();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Hides the window once it has left full screen, when it was closed
/// there, and drops that hide when it enters full screen again. Call once,
/// on the main thread, at startup.
#[cfg(target_os = "macos")]
pub fn watch_full_screen_exit(app: &AppHandle) {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSWindowDidExitFullScreenNotification, NSWindowWillEnterFullScreenNotification,
    };
    use objc2_foundation::{NSNotification, NSNotificationCenter};
    use std::ptr::NonNull;

    if MainThreadMarker::new().is_none() {
        return;
    }
    // Whether a notification is about the main window, not another one.
    fn is_main(app: &AppHandle, note: NonNull<NSNotification>) -> bool {
        let Some(main) = app
            .get_webview_window("main")
            .and_then(|w| w.ns_window().ok())
        else {
            return false;
        };
        // SAFETY: AppKit passes a live notification to the block.
        let object = unsafe { note.as_ref() }.object();
        object.is_some_and(|o| std::ptr::eq(objc2::rc::Retained::as_ptr(&o).cast(), main))
    }
    let exited = {
        let app = app.clone();
        RcBlock::new(move |note: NonNull<NSNotification>| {
            if !is_main(&app, note) || !pending(true) {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
        })
    };
    let entering = {
        let app = app.clone();
        RcBlock::new(move |note: NonNull<NSNotification>| {
            if is_main(&app, note) {
                pending(true);
            }
        })
    };
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: the names are AppKit's constants, any window may post them
    // (each block checks it's the main window), and with no queue a block
    // runs on the posting thread, the main thread for window
    // notifications. The observers live as long as the app, so they're
    // never removed.
    unsafe {
        for (name, block) in [
            (NSWindowDidExitFullScreenNotification, &exited),
            (NSWindowWillEnterFullScreenNotification, &entering),
        ] {
            let observer =
                center.addObserverForName_object_queue_usingBlock(Some(name), None, None, block);
            std::mem::forget(observer);
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn watch_full_screen_exit(_app: &AppHandle) {}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn a_pending_hide_waits_once_and_lapses() {
        *PENDING_HIDE.lock().unwrap() = Some(Instant::now());
        // Another close waits for it, and doesn't use it up.
        assert!(pending(false));
        assert!(pending(false));
        // The exit (or the window brought back) uses it up.
        assert!(pending(true));
        assert!(!pending(false));
        // One macOS gave up on lapses, so a close hides again.
        *PENDING_HIDE.lock().unwrap() = Some(Instant::now() - PENDING_FOR);
        assert!(!pending(false));
        assert!(PENDING_HIDE.lock().unwrap().is_none());
    }
}
