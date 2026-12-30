//! The unread count on the Dock icon, for the accounts in All accounts, and
//! the dot on Windows' notification-area icon (`tray`).
//! What it counts is a setting (`AppSettings::dock_badge`).
//!
//! Mail changes in many places (sync, actions, another copy of the app), so
//! rather than hook each one, a watcher checks once a second whether the
//! database was written to (two cheap SQLite counters) and recounts only
//! then. Saving the setting is a write too, so it shows within a second.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use mail_core::db::{query, Db};
use mail_core::settings::{self, DockBadge};
use tauri::{AppHandle, Manager};

/// Set when macOS answers the app's notification permission request
/// (`notifications::install`). A count set before then may not show,
/// since the Dock shows a badge only once it's allowed, so the watcher
/// sets it again.
static RESEND: AtomicBool = AtomicBool::new(false);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn resend() {
    RESEND.store(true, Ordering::Relaxed);
}

pub fn watch(app: AppHandle, db: Arc<Db>) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        let mut seen = None;
        let mut shown = None;
        loop {
            tick.tick().await;
            #[cfg(windows)]
            crate::tray::update(&app);
            let resend = RESEND.load(Ordering::Relaxed);
            let Ok(version) = write_version(&db) else {
                continue;
            };
            if seen == Some(version) && !resend {
                continue;
            }
            seen = Some(version);
            let Ok(badge) = badge(&db) else {
                continue;
            };
            if shown == Some(badge) && !resend {
                continue;
            }
            #[cfg(windows)]
            crate::tray::set_unread(&app, badge.is_some());
            if let Some(window) = app.get_webview_window("main") {
                if resend {
                    // Cleared first, as the same count again may change
                    // nothing.
                    let _ = window.set_badge_count(None);
                }
                if window.set_badge_count(badge).is_ok() {
                    shown = Some(badge);
                    if resend {
                        RESEND.store(false, Ordering::Relaxed);
                    }
                }
            }
        }
    });
}

/// Moves whenever this copy (`total_changes`) or another copy
/// (`data_version`) writes to the database.
fn write_version(db: &Db) -> mail_core::Result<(u64, i64)> {
    let conn = db.conn();
    let elsewhere: i64 = conn.query_row("PRAGMA data_version", [], |r| r.get(0))?;
    Ok((conn.total_changes(), elsewhere))
}

/// The number to show, or `None` for no badge (nothing unread, or off).
fn badge(db: &Db) -> mail_core::Result<Option<i64>> {
    let conn = db.conn();
    let settings = settings::load(&conn)?;
    // With Inbox categories on for an account, its Inbox count is Primary's.
    let split = settings.category_split();
    let unread = match settings.dock_badge {
        DockBadge::Off => return Ok(None),
        DockBadge::Inbox => query::unread_threads(&conn, true, &split)?,
        DockBadge::Unread => query::unread_threads(&conn, false, &split)?,
    };
    Ok((unread > 0).then_some(i64::from(unread)))
}
