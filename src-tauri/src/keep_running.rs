//! On macOS, closing the window keeps the app running, as Apple Mail does:
//! sync, notifications and the Dock badge go on, and clicking the Dock icon
//! (or a notification) opens the window again. Quit (⌘Q, or the Dock
//! icon's menu) ends the app. Elsewhere, closing the window still quits
//! (Windows' choice waits on a mockup: docs/ROADMAP.md, 0.6.0).
//!
//! The window is hidden rather than closed, so it opens again as it was. A
//! window in full screen leaves full screen first and hides once it has:
//! hidden mid-way, it would leave an empty desktop behind. AppKit says when
//! it has with `NSWindowDidExitFullScreenNotification`.

#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Manager, Window, WindowEvent};

/// The window was closed in full screen and hides once it has left it.
#[cfg(target_os = "macos")]
static HIDE_AFTER_FULL_SCREEN: AtomicBool = AtomicBool::new(false);

/// The main window's close button, ⌘W or File → Close Window: hides it on
/// macOS instead of closing it.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    #[cfg(target_os = "macos")]
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() != "main" {
            return;
        }
        api.prevent_close();
        if window.is_fullscreen().unwrap_or(false) {
            HIDE_AFTER_FULL_SCREEN.store(true, Ordering::SeqCst);
            let _ = window.set_fullscreen(false);
        } else {
            let _ = window.hide();
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, event);
}

/// Brings the main window back: shown, out of the Dock, in front.
pub fn show_window(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    HIDE_AFTER_FULL_SCREEN.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Hides the window once it has left full screen, when it was closed
/// there. Call once, on the main thread, at startup.
#[cfg(target_os = "macos")]
pub fn watch_full_screen_exit(app: &AppHandle) {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSWindowDidExitFullScreenNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter};
    use std::ptr::NonNull;

    if MainThreadMarker::new().is_none() {
        return;
    }
    let app = app.clone();
    let block = RcBlock::new(move |_note: NonNull<NSNotification>| {
        if !HIDE_AFTER_FULL_SCREEN.swap(false, Ordering::SeqCst) {
            return;
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
    });
    let center = NSNotificationCenter::defaultCenter();
    // SAFETY: the name is AppKit's constant, any window may post it (the
    // app has one; the flag says whether to act), and with no queue the
    // block runs on the posting thread, the main thread for window
    // notifications. The observer lives as long as the app, so it's never
    // removed.
    let observer = unsafe {
        center.addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidExitFullScreenNotification),
            None,
            None,
            &block,
        )
    };
    std::mem::forget(observer);
}

#[cfg(not(target_os = "macos"))]
pub fn watch_full_screen_exit(_app: &AppHandle) {}
