//! Keeps the paid option's license checked (`mail_core::license`): every
//! few minutes it looks whether a check with Polar is due (once a day, or an
//! hour after one that couldn't reach Polar), so a computer that slept
//! through a check makes it soon after waking. Started only in a build that has
//! the paid client and a Polar organization; without a license on this
//! computer it asks Polar nothing.

//!
//! The commands the license screens call live here too. In a build without
//! the paid option they report it unavailable and change nothing.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use mail_core::auth::pinned;
use mail_core::auth::tokens::SecretStore;
use mail_core::db::{now_millis, Db};
use mail_core::error::CoreError;
use mail_core::license::{self, Endpoint, Status};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, State};
use tauri_specta::Event;

use crate::error::CmdResult;
use crate::state::AppState;

/// Where this computer's license stands, for the screens.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LicenseInfo {
    /// Whether this copy of the app has the paid option at all. When it
    /// doesn't, the screens show nothing about it.
    pub available: bool,
    pub state: LicenseState,
    /// Until when the paid client is used (milliseconds since 1970), while
    /// the state is active, unverified or refused.
    pub until: Option<i64>,
    /// The key as Polar shows it, partly hidden.
    pub display_key: Option<String>,
    /// When Polar was last asked (milliseconds since 1970).
    pub checked_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LicenseState {
    /// No license on this computer.
    None,
    /// Polar's last answer was yes.
    Active,
    /// Polar couldn't be reached since its last yes; the paid client is
    /// still used until `until`.
    Unverified,
    /// Polar stopped accepting the key or this computer; the paid client is
    /// still used until `until`.
    Refused,
    /// 7 days after Polar's last yes, without a no from Polar: it couldn't
    /// be reached, or wasn't asked (a computer that slept through the
    /// days).
    Ended,
    /// 7 days after Polar's last yes, and Polar said no.
    EndedRefused,
}

/// The license changed: activated, removed, or a check's answer. Re-read
/// it with `license_status`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct LicenseChangedEvent;

/// `status` and the record behind it, as the screens get them.
fn describe(available: bool, status: Status, record: Option<&license::Record>) -> LicenseInfo {
    let (state, until) = match status {
        Status::None => (LicenseState::None, None),
        Status::Active { until } => (LicenseState::Active, Some(until)),
        Status::Unverified { until } => (LicenseState::Unverified, Some(until)),
        Status::Refused { until } => (LicenseState::Refused, Some(until)),
        Status::Ended { refused: false } => (LicenseState::Ended, None),
        Status::Ended { refused: true } => (LicenseState::EndedRefused, None),
    };
    let record = record.filter(|_| state != LicenseState::None);
    LicenseInfo {
        available,
        state,
        until,
        display_key: record.map(|r| r.display_key.clone()),
        checked_at: record.map(|r| r.checked_at),
    }
}

/// Where the license stands now with `endpoint` (none: a build without the
/// paid option). Reading it records the time, as asking before a refresh
/// does, so a clock set back after the 7 days doesn't bring it back.
fn info_with(db: &Db, endpoint: Option<&Endpoint>) -> mail_core::Result<LicenseInfo> {
    let Some(endpoint) = endpoint else {
        return Ok(describe(false, Status::None, None));
    };
    license::allows_paid_client(db, Some(endpoint));
    let record = license::record_for(&db.conn(), endpoint)?;
    let status = license::status(record.as_ref(), now_millis());
    Ok(describe(true, status, record.as_ref()))
}

fn info(db: &Db) -> mail_core::Result<LicenseInfo> {
    info_with(db, Endpoint::built_in().as_ref())
}

fn unavailable() -> CoreError {
    CoreError::Config("This copy of the app doesn't include the paid option.".into())
}

/// What the window was last told about the license, shared by the commands
/// and the watcher, so neither repeats nor misses a change the other made.
static TOLD: Mutex<Option<LicenseInfo>> = Mutex::new(None);

/// Whether to tell the window about `now`: always after a command (`force`),
/// otherwise when it differs from what the window was last told. Remembers
/// `now` either way.
fn should_tell(told: &Mutex<Option<LicenseInfo>>, now: &LicenseInfo, force: bool) -> bool {
    let mut told = told.lock().unwrap();
    let tell = force || changed(told.as_ref(), Some(now));
    *told = Some(now.clone());
    tell
}

/// Reads the license and tells the window if it should re-read it.
fn publish(app: &AppHandle, db: &Db, force: bool) {
    if let Ok(now) = info(db) {
        if should_tell(&TOLD, &now, force) {
            let _ = LicenseChangedEvent.emit(app);
        }
    }
}

async fn activate_with(
    db: &Db,
    secrets: &dyn SecretStore,
    endpoint: Option<&Endpoint>,
    key: &str,
) -> mail_core::Result<()> {
    let endpoint = endpoint.ok_or_else(unavailable)?;
    let http = pinned::client()?;
    license::activate(db, secrets, &http, endpoint, key).await?;
    Ok(())
}

async fn deactivate_with(
    db: &Db,
    secrets: &dyn SecretStore,
    endpoint: Option<&Endpoint>,
) -> mail_core::Result<()> {
    let endpoint = endpoint.ok_or_else(unavailable)?;
    let http = pinned::client()?;
    license::deactivate(db, secrets, &http, endpoint).await
}

#[tauri::command]
#[specta::specta]
pub fn license_status(state: State<'_, AppState>) -> CmdResult<LicenseInfo> {
    Ok(info(&state.db)?)
}

/// Activates `key` on this computer. Polar's refusal comes back as a
/// "license" error that never repeats the key. The window is told to
/// re-read the license even then: entering the license's own key again
/// records Polar's answer before trying again.
#[tauri::command]
#[specta::specta]
pub async fn license_activate(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> CmdResult<LicenseInfo> {
    let endpoint = Endpoint::built_in();
    let done = activate_with(&state.db, state.secrets.as_ref(), endpoint.as_ref(), &key).await;
    if endpoint.is_some() {
        publish(&app, &state.db, true);
    }
    done?;
    Ok(info(&state.db)?)
}

/// Frees this computer's place on the license with Polar, then forgets the
/// license here. If Polar can't be reached, the license stays and the
/// error says so.
#[tauri::command]
#[specta::specta]
pub async fn license_deactivate(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<LicenseInfo> {
    let endpoint = Endpoint::built_in();
    let done = deactivate_with(&state.db, state.secrets.as_ref(), endpoint.as_ref()).await;
    if endpoint.is_some() {
        publish(&app, &state.db, true);
    }
    done?;
    Ok(info(&state.db)?)
}

pub fn watch(app: AppHandle, db: Arc<Db>, secrets: Arc<dyn SecretStore>) {
    let Some(endpoint) = Endpoint::built_in() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5 * 60));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if matches!(license::has_record(&db), Ok(true)) {
                // Built per look: none is needed without a license, and a
                // client that couldn't be made is tried again at the next
                // one.
                if let Ok(http) = pinned::client() {
                    let _ = license::check_if_due(&db, secrets.as_ref(), &http, &endpoint).await;
                }
            }
            // Also tells when the 7 days run out with no check at all.
            publish(&app, &db, false);
        }
    });
}

/// Whether the screens should re-read the license: its state, its key or
/// how long it lasts changed. A check that only moved `checked_at` doesn't
/// count.
fn changed(before: Option<&LicenseInfo>, after: Option<&LicenseInfo>) -> bool {
    let key = |i: Option<&LicenseInfo>| i.map(|i| (i.state, i.until, i.display_key.clone()));
    key(before) != key(after)
}

/// "Delete all data": gives up this device's place on the license if Polar
/// can be reached, then forgets the license either way. A build without the
/// paid option, which never saves a license, doesn't touch the keychain;
/// one with it also removes a key left without its record (after the cache
/// was started over).
pub async fn forget(db: &Db, secrets: &dyn SecretStore) -> mail_core::error::Result<()> {
    let endpoint = Endpoint::built_in();
    if endpoint.is_none() && !license::has_record(db)? {
        return Ok(());
    }
    let http = pinned::client().ok();
    let polar = endpoint.as_ref().zip(http.as_ref()).map(|(e, h)| (h, e));
    license::erase(db, secrets, polar).await
}

/// Whether this device's license allows the paid client now (see
/// `mail_core::license::allows_paid_client`).
pub fn allows_paid_client(db: &Db) -> bool {
    license::allows_paid_client(db, Endpoint::built_in().as_ref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_core::license::LastAnswer;

    const DAY: i64 = 24 * 60 * 60 * 1000;

    fn endpoint() -> Endpoint {
        Endpoint {
            api: "https://sandbox-api.polar.sh".into(),
            organization_id: "00000000-0000-4000-8000-000000000000".into(),
        }
    }

    fn record(ago: i64, answer: LastAnswer) -> license::Record {
        let now = now_millis();
        let e = endpoint();
        license::Record {
            api: e.api,
            organization_id: e.organization_id,
            activation_id: "11111111-1111-4111-8111-111111111111".into(),
            display_key: "****-1111".into(),
            granted_at: now - ago,
            checked_at: now - ago,
            answer,
            seen_at: now - ago,
        }
    }

    fn save(db: &Db, r: &license::Record) {
        license::save(&db.conn(), r).unwrap();
    }

    #[test]
    fn a_build_without_the_paid_option_reports_it_unavailable() {
        let db = Db::open_in_memory().unwrap();
        let i = info_with(&db, None).unwrap();
        assert!(!i.available);
        assert_eq!(i.state, LicenseState::None);
        assert_eq!(i.display_key, None);
    }

    #[test]
    fn the_screens_get_the_state_how_long_it_lasts_and_the_hidden_key() {
        let db = Db::open_in_memory().unwrap();
        let e = endpoint();
        assert_eq!(
            info_with(&db, Some(&e)).unwrap(),
            LicenseInfo {
                available: true,
                state: LicenseState::None,
                until: None,
                display_key: None,
                checked_at: None,
            }
        );

        let r = record(DAY, LastAnswer::Granted);
        save(&db, &r);
        let i = info_with(&db, Some(&e)).unwrap();
        assert_eq!(i.state, LicenseState::Active);
        assert_eq!(i.until, Some(r.granted_at + license::GRACE));
        assert_eq!(i.display_key.as_deref(), Some("****-1111"));
        assert_eq!(i.checked_at, Some(r.checked_at));

        for (answer, state) in [
            (LastAnswer::Unreachable, LicenseState::Unverified),
            (LastAnswer::Refused, LicenseState::Refused),
        ] {
            save(&db, &record(DAY, answer));
            assert_eq!(info_with(&db, Some(&e)).unwrap().state, state);
        }
        for (answer, state) in [
            (LastAnswer::Unreachable, LicenseState::Ended),
            (LastAnswer::Refused, LicenseState::EndedRefused),
        ] {
            save(&db, &record(8 * DAY, answer));
            let i = info_with(&db, Some(&e)).unwrap();
            assert_eq!(i.state, state);
            assert_eq!(i.until, None);
            assert_eq!(i.display_key.as_deref(), Some("****-1111"));
        }
    }

    #[test]
    fn a_license_from_another_polar_store_shows_as_none() {
        let db = Db::open_in_memory().unwrap();
        save(&db, &record(DAY, LastAnswer::Granted));
        let other = Endpoint {
            api: "https://api.polar.sh".into(),
            organization_id: endpoint().organization_id,
        };
        let i = info_with(&db, Some(&other)).unwrap();
        assert!(i.available);
        assert_eq!(i.state, LicenseState::None);
        assert_eq!(i.display_key, None);
    }

    /// A keychain that fails the test if it's touched.
    struct Untouchable;

    impl SecretStore for Untouchable {
        fn get(&self, _: &str) -> mail_core::Result<Option<String>> {
            panic!("the keychain was read")
        }
        fn set(&self, _: &str, _: &str) -> mail_core::Result<()> {
            panic!("the keychain was written")
        }
        fn delete(&self, _: &str) -> mail_core::Result<()> {
            panic!("the keychain was written")
        }
    }

    #[tokio::test]
    async fn without_the_paid_option_the_commands_change_nothing() {
        let db = Db::open_in_memory().unwrap();
        let err = activate_with(&db, &Untouchable, None, "MADEUP-KEY")
            .await
            .unwrap_err();
        assert_eq!(err.kind(), "config");
        assert!(!err.to_string().contains("MADEUP-KEY"));
        let err = deactivate_with(&db, &Untouchable, None).await.unwrap_err();
        assert_eq!(err.kind(), "config");
        assert!(!license::has_record(&db).unwrap());
    }

    #[test]
    fn reading_the_license_records_the_time() {
        let db = Db::open_in_memory().unwrap();
        let e = endpoint();
        // Ended a day ago, with no check or refresh since.
        save(&db, &record(8 * DAY, LastAnswer::Refused));
        assert_eq!(
            info_with(&db, Some(&e)).unwrap().state,
            LicenseState::EndedRefused
        );
        let r = license::record_for(&db.conn(), &e).unwrap().unwrap();
        assert!(r.seen_at >= now_millis() - 60_000);
    }

    #[test]
    fn the_window_is_told_each_change_once_and_always_after_a_command() {
        let told = Mutex::new(None);
        let a = LicenseInfo {
            available: true,
            state: LicenseState::Active,
            until: Some(10),
            display_key: Some("****-1111".into()),
            checked_at: Some(1),
        };
        assert!(should_tell(&told, &a, false));
        assert!(!should_tell(&told, &a, false));
        // A command always tells, and what it told counts for the watcher.
        let ended = LicenseInfo {
            state: LicenseState::EndedRefused,
            until: None,
            ..a.clone()
        };
        assert!(should_tell(&told, &ended, true));
        assert!(!should_tell(&told, &ended, false));
        assert!(should_tell(&told, &a, true));
        assert!(should_tell(&told, &ended, false));
    }

    #[test]
    fn only_a_change_the_screens_show_is_told() {
        let a = LicenseInfo {
            available: true,
            state: LicenseState::Active,
            until: Some(10),
            display_key: Some("****-1111".into()),
            checked_at: Some(1),
        };
        let checked_again = LicenseInfo {
            checked_at: Some(2),
            ..a.clone()
        };
        assert!(!changed(Some(&a), Some(&checked_again)));
        let longer = LicenseInfo {
            until: Some(20),
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&longer)));
        let ended = LicenseInfo {
            state: LicenseState::Ended,
            until: None,
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&ended)));
        assert!(changed(None, Some(&a)));
        // Each of the three alone.
        let other_key = LicenseInfo {
            display_key: Some("****-2222".into()),
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&other_key)));
        let refused = LicenseInfo {
            state: LicenseState::Refused,
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&refused)));
    }
}
