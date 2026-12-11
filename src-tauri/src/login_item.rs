//! Open at login (Settings → General): the system starts the app when the
//! person logs in, so mail syncs and notifies from the start.
//!
//! The choice lives in the system, not in the app's settings, because the
//! person can also change it there (macOS: System Settings → General →
//! Login Items; Windows: Task Manager → Startup apps), and a copy kept by
//! the app would disagree. So Settings reads it fresh each time.
//!
//! - macOS 13 and later: `SMAppService.mainAppService`, Apple's API for an
//!   app that opens itself at login. Older macOS has no such API that
//!   leaves the item in Login Items for the person to see, so the switch
//!   isn't offered there.
//! - Windows: a value named after the app under the current user's `Run`
//!   key, the usual place for an app that isn't a service. Task Manager
//!   turns it off by marking it under `StartupApproved\Run`, and turning it
//!   on here clears that mark.
//! - Outside the normal mode (demo, clean start) it isn't offered: a copy
//!   started at login would be one of those.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Whether the app opens at login.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum OpenAtLogin {
    On,
    Off,
    /// Turned on, but macOS waits for the person to allow it in System
    /// Settings → General → Login Items.
    NeedsApproval,
    /// Not on this system or in this mode.
    Unsupported,
}

/// Whether this copy may offer the switch: the normal mode only.
pub struct Offered(pub bool);

#[cfg(target_os = "macos")]
mod imp {
    use super::OpenAtLogin;
    use objc2::rc::Retained;
    use objc2::runtime::AnyClass;
    use objc2_service_management::{SMAppService, SMAppServiceStatus};

    /// The app's own login item, on macOS 13 and later.
    fn service() -> Option<Retained<SMAppService>> {
        // The class arrived in macOS 13; asking for it first keeps older
        // systems from stopping on a missing class.
        AnyClass::get(c"SMAppService")?;
        // SAFETY: the class exists (checked above), and `mainAppService`
        // takes nothing and returns the app's own service.
        Some(unsafe { SMAppService::mainAppService() })
    }

    pub fn status() -> OpenAtLogin {
        let Some(service) = service() else {
            return OpenAtLogin::Unsupported;
        };
        // SAFETY: a live service; `status` takes nothing.
        match unsafe { service.status() } {
            SMAppServiceStatus::Enabled => OpenAtLogin::On,
            SMAppServiceStatus::RequiresApproval => OpenAtLogin::NeedsApproval,
            _ => OpenAtLogin::Off,
        }
    }

    pub fn set(on: bool) -> Result<(), String> {
        let service = service().ok_or("Needs macOS 13 or later.")?;
        // SAFETY: a live service; both calls take nothing and report
        // failure as an NSError.
        let result = unsafe {
            if on {
                service.registerAndReturnError()
            } else {
                service.unregisterAndReturnError()
            }
        };
        result.map_err(|e| e.localizedDescription().to_string())
    }

    pub fn open_system_settings() {
        if service().is_some() {
            // SAFETY: the class exists (checked in `service`); the call
            // takes nothing and opens System Settings.
            unsafe { SMAppService::openSystemSettingsLoginItems() };
        }
    }
}

#[cfg(windows)]
mod imp {
    use super::OpenAtLogin;
    use windows_registry::CURRENT_USER;

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    fn name() -> &'static str {
        mail_core::brand::NAME
    }

    pub fn status() -> OpenAtLogin {
        let run = CURRENT_USER
            .open(RUN)
            .and_then(|k| k.get_string(name()))
            .ok();
        let approved = CURRENT_USER
            .open(APPROVED)
            .and_then(|k| k.get_bytes(name()))
            .ok();
        let exe = std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        super::windows_state(run.as_deref(), approved.as_deref(), &exe)
    }

    /// Deletes the value named after the app under `path`. A key or value
    /// that isn't there counts as deleted, even one gone between opening
    /// and deleting; any other failure (no write access) is an error.
    /// `Key::open` asks only to read, which can't delete, so the key is
    /// opened to write too.
    fn remove(path: &str) -> Result<(), String> {
        let key = match CURRENT_USER.options().read().write().open(path) {
            Ok(key) => key,
            Err(e) if super::is_not_found(e.code().0) => return Ok(()),
            Err(e) => return Err(e.message()),
        };
        match key.remove_value(name()) {
            Err(e) if !super::is_not_found(e.code().0) => Err(e.message()),
            _ => Ok(()),
        }
    }

    pub fn set(on: bool) -> Result<(), String> {
        if on {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let run = CURRENT_USER.create(RUN).map_err(|e| e.message())?;
            run.set_string(name(), format!("\"{}\"", exe.display()))
                .map_err(|e| e.message())?;
            // Task Manager's "Disabled" mark would keep it off.
            remove(APPROVED)
        } else {
            remove(RUN)
        }
    }

    pub fn open_system_settings() {}
}

#[cfg(not(any(target_os = "macos", windows)))]
mod imp {
    use super::OpenAtLogin;

    pub fn status() -> OpenAtLogin {
        OpenAtLogin::Unsupported
    }

    pub fn set(_on: bool) -> Result<(), String> {
        Err("Not available on this system yet.".into())
    }

    pub fn open_system_settings() {}
}

/// Whether the app opens at login, read from the system.
pub fn status(offered: &Offered) -> OpenAtLogin {
    if !offered.0 {
        return OpenAtLogin::Unsupported;
    }
    imp::status()
}

/// Turns opening at login on or off, and returns the system's state after.
pub fn set(offered: &Offered, on: bool) -> Result<OpenAtLogin, String> {
    if !offered.0 {
        return Err("Not available in this mode.".into());
    }
    imp::set(on)?;
    Ok(imp::status())
}

/// Opens System Settings → General → Login Items (macOS).
pub fn open_system_settings() {
    imp::open_system_settings();
}

/// Whether a Windows registry error (its HRESULT) means the key or value
/// isn't there: `ERROR_FILE_NOT_FOUND` (2), as Windows reports both.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_not_found(hresult: i32) -> bool {
    hresult == 0x8007_0002_u32 as i32
}

/// Windows' state from the `Run` value (`run`), Task Manager's mark for it
/// (`approved`) and this copy's program (`exe`). On only when the value
/// starts this copy and Task Manager hasn't turned it off: its mark's
/// first byte is even when on (2, or 6), odd when turned off (3).
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_state(run: Option<&str>, approved: Option<&[u8]>, exe: &str) -> OpenAtLogin {
    let starts_this_copy = run
        .and_then(crate::mail_handler::program_in_command)
        .is_some_and(|program| program.eq_ignore_ascii_case(exe));
    let turned_off = approved
        .and_then(|bytes| bytes.first())
        .is_some_and(|first| first % 2 == 1);
    if starts_this_copy && !turned_off {
        OpenAtLogin::On
    } else {
        OpenAtLogin::Off
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXE: &str = r"C:\Program Files\App\app.exe";

    #[test]
    fn windows_on_when_the_value_starts_this_copy() {
        let run = format!("\"{EXE}\"");
        assert_eq!(windows_state(Some(&run), None, EXE), OpenAtLogin::On);
        // Case differs in paths Windows writes back.
        let upper = run.to_uppercase();
        assert_eq!(windows_state(Some(&upper), None, EXE), OpenAtLogin::On);
    }

    #[test]
    fn windows_off_without_the_value_or_for_another_copy() {
        assert_eq!(windows_state(None, None, EXE), OpenAtLogin::Off);
        let other = r#""D:\Other\app.exe""#;
        assert_eq!(windows_state(Some(other), None, EXE), OpenAtLogin::Off);
    }

    #[test]
    fn windows_off_when_task_manager_turned_it_off() {
        let run = format!("\"{EXE}\"");
        let disabled = [3u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(
            windows_state(Some(&run), Some(&disabled), EXE),
            OpenAtLogin::Off
        );
        for first in [2u8, 6] {
            let enabled = [first, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
            assert_eq!(
                windows_state(Some(&run), Some(&enabled), EXE),
                OpenAtLogin::On
            );
        }
    }

    #[test]
    fn only_a_missing_key_or_value_counts_as_deleted() {
        assert!(is_not_found(0x8007_0002_u32 as i32));
        // Access denied (5) must reach the person.
        assert!(!is_not_found(0x8007_0005_u32 as i32));
    }

    #[test]
    fn not_offered_outside_the_normal_mode() {
        assert_eq!(status(&Offered(false)), OpenAtLogin::Unsupported);
        assert!(set(&Offered(false), true).is_err());
    }
}
