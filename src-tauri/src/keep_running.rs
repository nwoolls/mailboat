//! On macOS, closing the window keeps the app running, as Apple Mail does:
//! sync, notifications and the Dock badge go on, and clicking the Dock icon
//! (or a notification) opens the window again. Quit (⌘Q, or the Dock
//! icon's menu) ends the app. On Windows it's a setting, off by default,
//! with an icon in the notification area to open the window again (`tray`).
//! Otherwise, and on Linux, closing the window quits.
//!
//! The window is hidden rather than closed, so it opens again as it was. A
//! window in full screen leaves full screen first and hides once it has:
//! hidden mid-way, it would leave an empty desktop behind. AppKit says when
//! it has with `NSWindowDidExitFullScreenNotification`. Two things are kept
//! apart (`Exit`): that the window is leaving full screen, and whether it
//! should hide when it's done. While it's leaving, a close only asks for the
//! hide, since the runtime already reports the window as out of full screen;
//! bringing the window back (the Dock icon, a notification, a link, a menu
//! command) drops the hide, and a close after that asks for it again. The
//! window entering full screen again (the green button during the exit)
//! forgets the exit. A close stops treating it as under way after a few
//! seconds, far longer than the exit takes, so a transition macOS gave up
//! on (it says nothing then) can't leave the close button doing nothing.

#[cfg(target_os = "macos")]
use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Window, WindowEvent};

/// The window leaving full screen after a close: since when, and whether
/// to hide it when it's done.
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy)]
struct Exit {
    since: Instant,
    hide: bool,
}

/// The exit under way, if any.
#[cfg(target_os = "macos")]
static EXIT: Mutex<Option<Exit>> = Mutex::new(None);

/// How long a close treats an exit as under way.
#[cfg(target_os = "macos")]
const EXIT_TAKES_AT_MOST: Duration = Duration::from_secs(10);

/// What a close does.
#[cfg(target_os = "macos")]
#[derive(Debug, PartialEq, Eq)]
enum OnClose {
    /// The window is leaving full screen: hide it when that's done.
    HideAfterExit,
    /// Leave full screen, then hide.
    LeaveFullScreen,
    Hide,
}

#[cfg(target_os = "macos")]
fn on_close(exit: &mut Option<Exit>, full_screen: bool, now: Instant) -> OnClose {
    if let Some(e) = exit.as_mut() {
        if now.duration_since(e.since) < EXIT_TAKES_AT_MOST {
            e.hide = true;
            return OnClose::HideAfterExit;
        }
        *exit = None;
    }
    if full_screen {
        *exit = Some(Exit {
            since: now,
            hide: true,
        });
        OnClose::LeaveFullScreen
    } else {
        OnClose::Hide
    }
}

/// The window brought back: an exit under way goes on, without the hide.
#[cfg(target_os = "macos")]
fn on_brought_back(exit: &mut Option<Exit>) {
    if let Some(e) = exit.as_mut() {
        e.hide = false;
    }
}

/// Full screen has ended: whether to hide the window now.
#[cfg(target_os = "macos")]
fn on_exited(exit: &mut Option<Exit>) -> bool {
    exit.take().is_some_and(|e| e.hide)
}

/// The main window's close button, ⌘W or File → Close Window: hides it on
/// macOS, and on Windows while the app has its icon in the notification
/// area, instead of closing it.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    #[cfg(target_os = "macos")]
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() != "main" {
            return;
        }
        api.prevent_close();
        let full_screen = window.is_fullscreen().unwrap_or(false);
        let action = on_close(&mut EXIT.lock().unwrap(), full_screen, Instant::now());
        match action {
            OnClose::HideAfterExit => {}
            OnClose::LeaveFullScreen => {
                let _ = window.set_fullscreen(false);
            }
            OnClose::Hide => {
                let _ = window.hide();
            }
        }
    }
    #[cfg(windows)]
    if let WindowEvent::CloseRequested { api, .. } = event {
        let app = window.app_handle();
        if window.label() != "main" || !crate::tray::is_there(app) {
            return;
        }
        api.prevent_close();
        let _ = window.hide();
        crate::tray::say_still_running(app);
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (window, event);
}

/// The Dock icon clicked. The main window still on screen, such as during
/// the exit from full screen after a close: the person wants it back, so it
/// won't hide when the exit ends. Otherwise it's brought back, also when a
/// conversation's own window is on screen, which is all macOS's own "has
/// visible windows" says.
#[cfg(target_os = "macos")]
pub fn dock_clicked(app: &AppHandle) {
    let shown = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if shown {
        keep_shown();
    } else {
        show_window(app);
    }
}

#[cfg(target_os = "macos")]
fn keep_shown() {
    on_brought_back(&mut EXIT.lock().unwrap());
}

/// Brings the main window back: shown, out of the Dock or taskbar, in front.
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
            if !is_main(&app, note) || !on_exited(&mut EXIT.lock().unwrap()) {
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
                *EXIT.lock().unwrap() = None;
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
    fn a_close_in_full_screen_hides_after_the_exit() {
        let now = Instant::now();
        let mut exit = None;
        assert_eq!(on_close(&mut exit, true, now), OnClose::LeaveFullScreen);
        // ⌘W held down: the runtime already says it's out of full screen.
        assert_eq!(on_close(&mut exit, false, now), OnClose::HideAfterExit);
        assert!(on_exited(&mut exit));
        assert!(exit.is_none());
        assert_eq!(on_close(&mut exit, false, now), OnClose::Hide);
    }

    #[test]
    fn brought_back_during_the_exit_it_stays_until_closed_again() {
        let now = Instant::now();
        let mut exit = None;
        on_close(&mut exit, true, now);
        on_brought_back(&mut exit);
        // Closed again before the exit ends: still waits for it.
        assert_eq!(on_close(&mut exit, false, now), OnClose::HideAfterExit);
        assert!(on_exited(&mut exit));
        // Brought back and left open: the exit ends without a hide.
        on_close(&mut exit, true, now);
        on_brought_back(&mut exit);
        assert!(!on_exited(&mut exit));
    }

    #[test]
    fn an_exit_macos_gave_up_on_stops_holding_closes() {
        let start = Instant::now();
        let mut exit = None;
        on_close(&mut exit, true, start);
        let later = start + EXIT_TAKES_AT_MOST;
        assert_eq!(on_close(&mut exit, false, later), OnClose::Hide);
        assert!(exit.is_none());
    }
}
