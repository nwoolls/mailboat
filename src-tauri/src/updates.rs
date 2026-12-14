//! The app updating itself, through Tauri's updater plugin.
//!
//! Rust only: the web side gets no permission for the plugin, so the two
//! commands below are all it can do. The plugin reads the update address and
//! the public key from `tauri.conf.json` (`plugins.updater`). The address is
//! one the project controls, which redirects to the newest release's
//! manifest, and the plugin installs only an update signed by the private key
//! that matches the public one built in (kept off the repository, in the
//! release environment's secrets).
//!
//! Looking is automatic unless the person turns it off (Settings → About),
//! installing never is: it takes their click. A look fetches one static file
//! from the update server, which passes it on to GitHub, so both see the
//! person's IP address and the updater's own user agent. The app's version and
//! the kind of computer are not sent: the address has no placeholders for them.
//! Downloading an update tells GitHub which kind of computer it was for. The
//! README's privacy section says so.
//!
//! The manifest the plugin fetches is not signed, only the downloaded update
//! is, so nothing from the manifest but the version is ever shown (no release
//! notes), and `requireSignedVersion` in `tauri.conf.json` has the plugin
//! refuse an update whose signature wasn't made for the version announced.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use mail_core::settings::UpdateChannel;
use mail_core::CoreError;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_specta::Event;

use crate::error::CmdResult;
use crate::state::AppState;

/// An update that can be installed.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
}

/// A look that nobody asked for found an update. Told once per version.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct UpdateAvailableEvent(pub UpdateInfo);

/// How far the download has got.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub downloaded: u64,
    pub total: Option<u64>,
}

/// Whether this copy of the app looks for updates at all. Only a release
/// build run normally does: nothing is published for a development build,
/// and the demo and a clean start leave the real update server alone.
pub struct UpdatesEnabled(pub bool);

const FIRST_LOOK_AFTER: Duration = Duration::from_secs(30);
const LOOK_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

fn enabled(app: &AppHandle) -> bool {
    app.try_state::<UpdatesEnabled>().is_some_and(|e| e.0)
}

fn ensure_enabled(app: &AppHandle) -> Result<(), CoreError> {
    if enabled(app) {
        Ok(())
    } else {
        Err(CoreError::Other(
            "This copy of the app doesn't check for updates (a development build, the demo \
             or a clean start)."
                .into(),
        ))
    }
}

/// What to tell a person about a failed look or install. Fixed words, so
/// nothing the network said is shown as an explanation. The one exception is
/// the folder the previous version was left in when it couldn't be put back:
/// it is this computer's own path, shown only here on its screen, and the
/// person needs it to recover the app.
fn friendly(e: tauri_plugin_updater::Error) -> CoreError {
    use tauri_plugin_updater::Error as E;
    let words = match e {
        E::Reqwest(_) | E::Network(_) | E::ReleaseNotFound => {
            "Couldn't reach the update server. Check your connection and try again.".to_string()
        }
        E::Minisign(_) | E::Base64(_) | E::SignatureUtf8(_) => {
            "The update's signature didn't check out, so it wasn't installed.".to_string()
        }
        E::TargetNotFound(_) | E::TargetsNotFound(_) | E::UnsupportedArch | E::UnsupportedOs => {
            "There is no update for this kind of computer yet.".to_string()
        }
        E::PreviousAppNotRestored(path) => format!(
            "The update failed, and the previous version couldn't be put back: it is at {}.",
            path.display()
        ),
        _ => "The update failed.".to_string(),
    };
    CoreError::Other(words)
}

/// The address of the manifest the Beta channel reads: the Stable one in
/// `tauri.conf.json` with `beta/` before the file name. Like it, a redirect
/// rule on the project's own domain, to a file the release workflow keeps
/// current (`update-channel.yml`): the newest published release, test
/// versions included.
fn beta_endpoint(stable: &str) -> Option<String> {
    let (folder, file) = stable.rsplit_once('/')?;
    stable
        .starts_with("https://")
        .then(|| format!("{folder}/beta/{file}"))
}

/// The Stable address, as configured for the updater plugin.
fn stable_endpoint() -> Option<String> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).ok()?;
    Some(
        conf["plugins"]["updater"]["endpoints"][0]
            .as_str()?
            .to_string(),
    )
}

/// The channel the person chose. A settings problem means Stable, the one
/// that can't surprise anybody.
fn channel(app: &AppHandle) -> UpdateChannel {
    let Some(state) = app.try_state::<AppState>() else {
        return UpdateChannel::Stable;
    };
    let settings = mail_core::settings::load(&state.db.conn());
    settings.map(|s| s.update_channel).unwrap_or_default()
}

/// The update the last look found, and on which channel, so Install uses it
/// instead of fetching the manifest a second time: each fetch counts as a
/// check in the download numbers, and Install nearly always follows a look
/// that found something (the notice, or "Check for updates"). It is the
/// version the notice shows, so that is the one installed.
struct Found<T> {
    channel: UpdateChannel,
    update: T,
}

/// What looks leave for Install. Looks can overlap (the one after launch and
/// a press of "Check for updates"), so each takes a ticket when it starts and
/// only stores its answer if no later ticket has stored one: an older look
/// can't undo a newer one. Install retires every ticket handed out so far,
/// so a look that was under way during an install can't store the update
/// again after it, and a retry after a failed install fetches afresh.
struct Slot<T> {
    issued: u64,
    applied: u64,
    found: Option<Found<T>>,
}

impl<T> Slot<T> {
    const fn new() -> Self {
        Self {
            issued: 0,
            applied: 0,
            found: None,
        }
    }
}

static FOUND: Mutex<Slot<Update>> = Mutex::new(Slot::new());

/// A look starting: its ticket.
fn ticket<T>(slot: &Mutex<Slot<T>>) -> u64 {
    let mut slot = slot.lock().unwrap();
    slot.issued += 1;
    slot.issued
}

/// A look's answer, kept unless a later look (or an install) came first. A
/// look that finds nothing clears what was kept (a release taken back).
fn remember<T>(slot: &Mutex<Slot<T>>, ticket: u64, channel: UpdateChannel, update: Option<T>) {
    let mut slot = slot.lock().unwrap();
    if ticket > slot.applied {
        slot.applied = ticket;
        slot.found = update.map(|update| Found { channel, update });
    }
}

/// The kept update, if it was found on the channel now chosen. Taken, not
/// copied, and every look still under way is retired: an install that fails
/// fetches again on the next try, rather than retrying a download that may
/// be what failed.
fn take_found<T>(slot: &Mutex<Slot<T>>, channel: UpdateChannel) -> Option<T> {
    let mut slot = slot.lock().unwrap();
    slot.applied = slot.issued;
    match slot.found.take() {
        Some(found) if found.channel == channel => Some(found.update),
        _ => None,
    }
}

/// What Install installs: the kept update for this channel, or else what a
/// fetch finds now (nothing kept, the channel changed, or the last install
/// failed). The fetch's answer isn't kept: this install uses it.
async fn to_install<T, F, Fut>(
    slot: &Mutex<Slot<T>>,
    channel: UpdateChannel,
    fetch: F,
) -> Result<T, CoreError>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Option<T>, CoreError>>,
{
    if let Some(update) = take_found(slot, channel) {
        return Ok(update);
    }
    fetch()
        .await?
        .ok_or_else(|| CoreError::Other("The app is already up to date.".into()))
}

async fn look(app: &AppHandle) -> Result<Option<Update>, CoreError> {
    ensure_enabled(app)?;
    let channel = channel(app);
    let ticket = ticket(&FOUND);
    let update = fetch(app, channel).await?;
    remember(&FOUND, ticket, channel, update.clone());
    Ok(update)
}

async fn fetch(app: &AppHandle, channel: UpdateChannel) -> Result<Option<Update>, CoreError> {
    let mut builder = app.updater_builder().timeout(REQUEST_TIMEOUT);
    // Stable uses the address in `tauri.conf.json`.
    if channel == UpdateChannel::Beta {
        let url = stable_endpoint()
            .and_then(|stable| beta_endpoint(&stable))
            .and_then(|beta| beta.parse().ok())
            .ok_or_else(|| CoreError::Other("The update failed.".into()))?;
        builder = builder.endpoints(vec![url]).map_err(friendly)?;
    }
    let updater = builder.build().map_err(friendly)?;
    updater.check().await.map_err(friendly)
}

fn info(update: &Update) -> UpdateInfo {
    UpdateInfo {
        version: update.version.clone(),
    }
}

/// Set while an update is being installed, so a second request (the window
/// can't make one, but nothing else stops it) fails instead of running a second
/// download and swap of the app.
static INSTALLING: AtomicBool = AtomicBool::new(false);

struct InstallGuard;

impl InstallGuard {
    fn take() -> Option<Self> {
        INSTALLING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
}

/// Looks for a newer version now ("Check for updates").
#[tauri::command]
#[specta::specta]
pub async fn update_check(app: AppHandle) -> CmdResult<Option<UpdateInfo>> {
    if is_demo(&app) {
        DEMO_OFFERED.store(true, Ordering::SeqCst);
        return Ok(Some(demo_update()));
    }
    Ok(look(&app).await?.as_ref().map(info))
}

/// Downloads the newer version, checks its signature, installs it and
/// starts it. Progress goes to the window as events.
#[tauri::command]
#[specta::specta]
pub async fn update_install(app: AppHandle) -> CmdResult<()> {
    let Some(_installing) = InstallGuard::take() else {
        return Err(CoreError::Other("An update is already being installed.".into()).into());
    };
    if is_demo(&app) {
        return Err(demo_install(&app).await.into());
    }
    ensure_enabled(&app)?;
    let channel = channel(&app);
    let update = to_install(&FOUND, channel, || fetch(&app, channel)).await?;
    let mut downloaded: u64 = 0;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk as u64;
                let _ = UpdateProgressEvent { downloaded, total }.emit(&app);
            },
            || {},
        )
        .await
        .map_err(friendly)?;
    // The new version is in place. On Windows the installer has already
    // ended this process; on the Mac it is started here.
    relaunch(&app).await
}

/// Quits and starts the new version. On the Mac a helper opens the app once
/// this process has ended (`mail_core::relaunch`), so it opens as the app
/// kept in the Dock rather than as a second copy beside it, which Tauri's
/// restart made. On Linux a helper likewise starts the program once this
/// process has ended (a copy beside it would hand over and quit). Where the helper can't be started (or outside a bundle, as
/// in development), Tauri's restart. Either way the command never answers:
/// the app is quitting, and the window keeps showing the install until then.
pub(crate) async fn relaunch(app: &AppHandle) -> CmdResult<()> {
    #[cfg(target_os = "macos")]
    if let Some((exe, bundle)) = tauri::process::current_binary(&app.env())
        .ok()
        .and_then(|exe| mail_core::relaunch::bundle_of(&exe).map(|bundle| (exe, bundle)))
    {
        match mail_core::relaunch::after_exit(&bundle, &exe) {
            Ok(()) => {
                app.exit(0);
                return std::future::pending().await;
            }
            Err(e) => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.sync_log.write(
                        mail_core::model::AccountId(0),
                        &format!(
                            "Update: couldn't start the relaunch helper ({:?}), restarting instead",
                            e.kind()
                        ),
                    );
                }
            }
        }
    }
    // Linux: the new copy starts only once this one has ended, or it would
    // hand over to this one (single instance) and quit with it.
    #[cfg(target_os = "linux")]
    if let Ok(exe) = tauri::process::current_binary(&app.env()) {
        match mail_core::relaunch::program_after_exit(&exe) {
            Ok(()) => {
                app.exit(0);
                return std::future::pending().await;
            }
            Err(e) => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.sync_log.write(
                        mail_core::model::AccountId(0),
                        &format!(
                            "Update: couldn't start the relaunch helper ({:?}), restarting instead",
                            e.kind()
                        ),
                    );
                }
            }
        }
    }
    app.restart()
}

/// Whether a look nobody asked for should happen: the setting is on.
fn wanted(app: &AppHandle) -> bool {
    if !enabled(app) {
        return false;
    }
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let settings = mail_core::settings::load(&state.db.conn());
    settings.map(|s| s.auto_check_updates).unwrap_or(true)
}

/// Looks soon after launch, then about once a day while the app stays open,
/// and tells the window when a version it hasn't mentioned yet is there.
pub fn watch(app: AppHandle) {
    if is_demo(&app) {
        return demo_watch(app);
    }
    tauri::async_runtime::spawn(async move {
        // Not at once: the app has work of its own to do at launch.
        tokio::time::sleep(FIRST_LOOK_AFTER).await;
        let mut told: Option<String> = None;
        loop {
            if wanted(&app) {
                if let Ok(Some(update)) = look(&app).await {
                    if told.as_deref() != Some(update.version.as_str()) {
                        told = Some(update.version.clone());
                        let _ = UpdateAvailableEvent(info(&update)).emit(&app);
                    }
                }
            }
            tokio::time::sleep(LOOK_EVERY).await;
        }
    });
}

/// Demo mode shows the update notice with nothing behind it: it offers an
/// update, its What's new opens the release notes of the app's own version
/// (a real page), and Install shows a made-up download, then says the demo
/// installs nothing. Nothing is fetched and the app isn't touched, so what
/// the notice looks like can be shown (owner, 2026-11-20). Outside the demo,
/// none of this runs.
fn is_demo(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|s| s.demo.is_some())
}

/// The update the demo offers: the app's own version, whose release page
/// exists, for What's new.
fn demo_update() -> UpdateInfo {
    UpdateInfo {
        version: mail_core::brand::VERSION.to_string(),
    }
}

/// How long after launch the demo's notice appears: soon enough to show it,
/// after the window has settled. `<prefix>_DEMO_UPDATE_AFTER=<seconds>`
/// changes it, and `=off` leaves the notice out (the gallery's other
/// pictures, `scripts/screenshots`).
const DEMO_OFFER_AFTER: Duration = Duration::from_secs(20);

/// Set once the demo has offered its update, by itself or because "Check
/// for updates" was pressed, so it isn't offered again: offering it again
/// replaced what an install had just said (review).
static DEMO_OFFERED: AtomicBool = AtomicBool::new(false);

/// When the demo offers its update by itself, if at all.
fn demo_offer_after() -> Option<Duration> {
    let name = format!("{}_DEMO_UPDATE_AFTER", mail_core::brand::ENV_PREFIX);
    match std::env::var(name) {
        Ok(v) if v.trim().eq_ignore_ascii_case("off") => None,
        Ok(v) => v
            .trim()
            .parse()
            .ok()
            .map(Duration::from_secs)
            .or(Some(DEMO_OFFER_AFTER)),
        Err(_) => Some(DEMO_OFFER_AFTER),
    }
}

/// Offers the demo's update once, if looking for updates is on.
fn demo_watch(app: AppHandle) {
    let Some(after) = demo_offer_after() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(after).await;
        let wanted = app.try_state::<AppState>().is_some_and(|state| {
            mail_core::settings::load(&state.db.conn())
                .map(|s| s.auto_check_updates)
                .unwrap_or(true)
        });
        if wanted && !DEMO_OFFERED.swap(true, Ordering::SeqCst) {
            let _ = UpdateAvailableEvent(demo_update()).emit(&app);
        }
    });
}

/// A made-up download of about 12 MB over two seconds, then the demo's
/// answer, which the notice shows as the install's error.
async fn demo_install(app: &AppHandle) -> CoreError {
    const TOTAL: u64 = 12_000_000;
    const STEPS: u64 = 20;
    for step in 1..=STEPS {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let _ = UpdateProgressEvent {
            downloaded: TOTAL * step / STEPS,
            total: Some(TOTAL),
        }
        .emit(app);
    }
    CoreError::Other("This is the demo, so nothing was installed.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_updater::Error as E;

    fn said(e: E) -> String {
        friendly(e).to_string()
    }

    #[test]
    fn a_server_that_cannot_be_reached_is_told_in_fixed_words() {
        let words = said(E::ReleaseNotFound);
        assert_eq!(
            words,
            "Couldn't reach the update server. Check your connection and try again."
        );
        assert_eq!(
            said(E::Network("secret detail from the network".into())),
            words
        );
    }

    #[test]
    fn a_computer_with_no_update_says_so() {
        for e in [
            E::UnsupportedOs,
            E::UnsupportedArch,
            E::TargetNotFound("x".into()),
        ] {
            assert_eq!(said(e), "There is no update for this kind of computer yet.");
        }
    }

    #[test]
    fn a_failed_rollback_says_where_the_previous_version_is() {
        let words = said(E::PreviousAppNotRestored("/Applications/Old.app".into()));
        assert!(words.contains("couldn't be put back"));
        assert!(words.contains("/Applications/Old.app"));
    }

    #[test]
    fn anything_else_is_just_that_the_update_failed_with_nothing_from_the_error() {
        let words = said(E::Io(std::io::Error::other("a path and details")));
        assert_eq!(words, "The update failed.");
        assert_eq!(said(E::EmptyEndpoints), "The update failed.");
    }

    #[test]
    fn the_beta_address_is_the_stable_one_with_beta_before_the_file() {
        assert_eq!(
            beta_endpoint("https://updates.x.example/updates/latest.json").as_deref(),
            Some("https://updates.x.example/updates/beta/latest.json")
        );
        // Only a secure address is ever used.
        assert_eq!(beta_endpoint("http://updates.x.example/latest.json"), None);
        assert_eq!(beta_endpoint("latest.json"), None);
    }

    #[test]
    fn the_configured_address_gives_a_beta_address_that_parses() {
        let stable = stable_endpoint().expect("tauri.conf.json has an updater address");
        let beta = beta_endpoint(&stable).expect("a secure address");
        assert_ne!(beta, stable);
        assert!(beta.ends_with("/beta/latest.json"));
        beta.parse::<tauri::Url>().expect("a valid address");
    }

    use std::sync::atomic::AtomicUsize;

    /// A look that ran to the end with this answer.
    fn looked(
        slot: &Mutex<Slot<&'static str>>,
        channel: UpdateChannel,
        update: Option<&'static str>,
    ) {
        let t = ticket(slot);
        remember(slot, t, channel, update);
    }

    /// Install's choice, with a fake fetch that counts its calls and finds
    /// `online`.
    fn install(
        slot: &Mutex<Slot<&'static str>>,
        channel: UpdateChannel,
        online: Option<&'static str>,
        fetches: &AtomicUsize,
    ) -> Result<&'static str, CoreError> {
        tauri::async_runtime::block_on(to_install(slot, channel, || async {
            fetches.fetch_add(1, Ordering::SeqCst);
            Ok(online)
        }))
    }

    #[test]
    fn install_uses_what_the_last_look_found_without_fetching() {
        let slot = Mutex::new(Slot::new());
        let fetches = AtomicUsize::new(0);
        looked(&slot, UpdateChannel::Stable, Some("1.2.0"));
        let got = install(&slot, UpdateChannel::Stable, Some("1.3.0"), &fetches);
        assert_eq!(got.ok(), Some("1.2.0"));
        assert_eq!(fetches.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn install_fetches_when_nothing_was_found_or_the_channel_changed() {
        let slot = Mutex::new(Slot::new());
        let fetches = AtomicUsize::new(0);
        assert_eq!(
            install(&slot, UpdateChannel::Stable, Some("1.2.0"), &fetches).ok(),
            Some("1.2.0")
        );
        looked(&slot, UpdateChannel::Beta, Some("1.3.0-beta.1"));
        assert_eq!(
            install(&slot, UpdateChannel::Stable, Some("1.2.0"), &fetches).ok(),
            Some("1.2.0")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 2);
        // Nothing online: up to date, as before.
        let err = install(&slot, UpdateChannel::Stable, None, &fetches).unwrap_err();
        assert_eq!(err.to_string(), "The app is already up to date.");
    }

    #[test]
    fn a_retry_after_a_failed_install_fetches_even_if_a_look_ended_during_it() {
        let slot = Mutex::new(Slot::new());
        let fetches = AtomicUsize::new(0);
        looked(&slot, UpdateChannel::Stable, Some("1.2.0"));
        // A look starts (the one after launch), then Install takes the update.
        let during = ticket(&slot);
        assert_eq!(
            install(&slot, UpdateChannel::Stable, None, &fetches).ok(),
            Some("1.2.0")
        );
        // The look ends while the download runs, and the download fails.
        remember(&slot, during, UpdateChannel::Stable, Some("1.2.0"));
        // The retry fetches.
        assert_eq!(
            install(&slot, UpdateChannel::Stable, Some("1.2.1"), &fetches).ok(),
            Some("1.2.1")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn an_older_look_does_not_undo_a_newer_one() {
        let slot = Mutex::new(Slot::new());
        let fetches = AtomicUsize::new(0);
        looked(&slot, UpdateChannel::Stable, Some("1.2.0"));
        let older = ticket(&slot);
        let newer = ticket(&slot);
        remember(&slot, newer, UpdateChannel::Stable, None);
        remember(&slot, older, UpdateChannel::Stable, Some("1.2.0"));
        assert_eq!(
            install(&slot, UpdateChannel::Stable, Some("1.2.1"), &fetches).ok(),
            Some("1.2.1")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_newer_look_replaces_what_was_found() {
        let slot = Mutex::new(Slot::new());
        let fetches = AtomicUsize::new(0);
        looked(&slot, UpdateChannel::Stable, Some("1.2.0"));
        looked(&slot, UpdateChannel::Stable, Some("1.3.0"));
        assert_eq!(
            install(&slot, UpdateChannel::Stable, None, &fetches).ok(),
            Some("1.3.0")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn only_one_install_runs_at_a_time() {
        let first = InstallGuard::take();
        assert!(first.is_some());
        assert!(
            InstallGuard::take().is_none(),
            "a second install must be refused"
        );
        drop(first);
        // Finished (or failed): the next one may go ahead.
        assert!(InstallGuard::take().is_some());
    }
}
