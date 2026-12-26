//! The app updating itself, through Tauri's updater plugin.
//!
//! Rust only: the web side gets no permission for the plugin, so the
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
/// that found something (the notice, or "Check for updates").
///
/// Kept simple on purpose (owner, 2026-12-14): the last look to answer wins,
/// even if it started before another. Whatever is kept is a signed release
/// that was current when it was fetched, so the worst an overlap can do is
/// install a version that the next daily look then updates.
struct Found<T> {
    channel: UpdateChannel,
    update: T,
}

/// What Install may use. `failed` is set when an install fails and only the
/// next install clears it: a look that answers in between can't, so the
/// retry always fetches afresh rather than retrying what may have failed.
struct Kept<T> {
    found: Option<Found<T>>,
    failed: bool,
}

impl<T> Kept<T> {
    const fn new() -> Self {
        Self {
            found: None,
            failed: false,
        }
    }
}

static FOUND: Mutex<Kept<Update>> = Mutex::new(Kept::new());

/// A look's answer: kept, or, when it found nothing (a release taken back),
/// what was kept is cleared.
fn remember<T>(slot: &Mutex<Kept<T>>, channel: UpdateChannel, update: Option<T>) {
    slot.lock().unwrap().found = update.map(|update| Found { channel, update });
}

/// The kept update, if it was found on the channel now chosen and the last
/// install didn't fail. Taken, not copied.
fn take_found<T>(slot: &Mutex<Kept<T>>, channel: UpdateChannel) -> Option<T> {
    let mut slot = slot.lock().unwrap();
    let found = slot.found.take();
    if std::mem::take(&mut slot.failed) {
        return None;
    }
    match found {
        Some(found) if found.channel == channel => Some(found.update),
        _ => None,
    }
}

/// Downloads the kept update for this channel, or else what a fetch finds now
/// (nothing kept, the channel changed, a later look found nothing, or the
/// last install failed). A failed download or install marks the next one to
/// fetch afresh, whatever looks answer in between.
async fn download_from<T, B, F, Fut, D, DFut>(
    slot: &Mutex<Kept<T>>,
    channel: UpdateChannel,
    fetch: F,
    download: D,
) -> Result<B, CoreError>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Option<T>, CoreError>>,
    D: FnOnce(T) -> DFut,
    DFut: std::future::Future<Output = Result<B, CoreError>>,
{
    let update = match take_found(slot, channel) {
        Some(update) => update,
        None => fetch()
            .await?
            .ok_or_else(|| CoreError::Other("The app is already up to date.".into()))?,
    };
    let result = download(update).await;
    if result.is_err() {
        slot.lock().unwrap().failed = true;
    }
    result
}

/// Installs what was downloaded, which is then gone. A failed install marks
/// the next one to fetch afresh, as a failed download does.
fn install_from<T, B>(
    downloaded: &Mutex<Option<(T, B)>>,
    slot: &Mutex<Kept<T>>,
    install: impl FnOnce(T, B) -> Result<(), CoreError>,
) -> Result<(), CoreError> {
    let ready = downloaded.lock().unwrap().take();
    let (update, bytes) = ready.ok_or_else(|| CoreError::Other("The update failed.".into()))?;
    let result = install(update, bytes);
    if result.is_err() {
        slot.lock().unwrap().failed = true;
    }
    result
}

async fn look(app: &AppHandle) -> Result<Option<Update>, CoreError> {
    ensure_enabled(app)?;
    let channel = channel(app);
    let update = fetch(app, channel).await?;
    remember(&FOUND, channel, update.clone());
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

/// The address of the What's new page for `version` (a beta's is the page
/// of the version it leads to), if the website has it: `None` when the
/// website says there's no such page. The window shows the page in a frame
/// only once this found it, since it can't see inside the frame to tell a
/// missing page from a loaded one (`mail_core::whats_new`).
#[tauri::command]
#[specta::specta]
pub async fn whats_new_page(version: String) -> CmdResult<Option<String>> {
    Ok(mail_core::whats_new::find_page(&version).await?)
}

/// Where this start stands with the running version's What's new page
/// (`whats_new::due_at_start`). Decided in setup, before the window opens,
/// so an account added during this run can't change it.
#[derive(Debug, Clone, PartialEq, Eq)]
enum StartPage {
    /// Nothing to show at this start.
    Done,
    /// Due; the website hasn't been found to have the page yet.
    Due,
    /// Found; every window that asks gets it (a reloaded one too) until one
    /// says it showed it.
    Found(String),
}

/// What an ask for the start page should do next.
#[derive(Debug, PartialEq, Eq)]
enum Ask {
    Nothing,
    Look,
    Have(String),
}

pub struct WhatsNewStart(Mutex<StartPage>);

impl WhatsNewStart {
    fn new(due: bool) -> Self {
        Self(Mutex::new(if due {
            StartPage::Due
        } else {
            StartPage::Done
        }))
    }

    fn ask(&self) -> Ask {
        match &*self.0.lock().unwrap() {
            StartPage::Done => Ask::Nothing,
            StartPage::Due => Ask::Look,
            StartPage::Found(url) => Ask::Have(url.clone()),
        }
    }

    /// The website has the page: hand it out until it's shown. A look that
    /// ends after the page was shown or put aside changes nothing.
    fn found(&self, url: String) -> Option<String> {
        let mut page = self.0.lock().unwrap();
        match &*page {
            StartPage::Done => None,
            StartPage::Found(had) => Some(had.clone()),
            StartPage::Due => {
                *page = StartPage::Found(url.clone());
                Some(url)
            }
        }
    }

    /// Ends this start's page: shown by a window, or the switch turned off.
    /// True when it was still due or found, so the version should be
    /// recorded; false when there was nothing pending.
    fn end(&self) -> bool {
        let mut page = self.0.lock().unwrap();
        let pending = *page != StartPage::Done;
        *page = StartPage::Done;
        pending
    }
}

/// Decides this start's page. Only where updates are checked (a release
/// build run normally): a development build or the demo neither shows the
/// page nor records a version.
pub fn whats_new_start(enabled: bool, demo: bool, db: &mail_core::db::Db) -> WhatsNewStart {
    if demo {
        return WhatsNewStart::new(demo_whats_new_at_start());
    }
    let due = enabled && {
        let conn = db.conn();
        let show = mail_core::settings::load(&conn)
            .map(|s| s.show_whats_new)
            .unwrap_or(true);
        mail_core::whats_new::due_at_start(&conn, mail_core::brand::VERSION, show).unwrap_or(false)
    };
    WhatsNewStart::new(due)
}

/// With the switch turned off since the start, ends a pending page and
/// records the version quietly. True when it was off.
fn whats_new_switched_off(app: &AppHandle, start: &WhatsNewStart) -> Result<bool, CoreError> {
    let state = app.state::<AppState>();
    let show = mail_core::settings::load(&state.db.conn())?.show_whats_new;
    if !show && start.end() {
        mail_core::whats_new::mark_seen(&state.db.conn(), mail_core::brand::VERSION)?;
    }
    Ok(!show)
}

/// The running version's What's new page, when this start owes it and
/// the website has it. A page the website doesn't have, or a website that
/// can't be reached, is quiet: the page stays due and is looked for again
/// at the next start. Once found, every window that asks gets it (React's
/// second effect, a window reloaded meanwhile) until one says it showed it
/// (`whats_new_shown`).
#[tauri::command]
#[specta::specta]
pub async fn whats_new_at_start(app: AppHandle) -> CmdResult<Option<String>> {
    let Some(start) = app.try_state::<WhatsNewStart>() else {
        return Ok(None);
    };
    if whats_new_switched_off(&app, &start)? {
        return Ok(None);
    }
    let found = match start.ask() {
        Ask::Nothing => return Ok(None),
        Ask::Have(url) => return Ok(Some(url)),
        Ask::Look => mail_core::whats_new::find_page(mail_core::brand::VERSION).await,
    };
    // The switch may have been turned off while the website was asked.
    if whats_new_switched_off(&app, &start)? {
        return Ok(None);
    }
    Ok(match found {
        Ok(Some(url)) => start.found(url),
        // Another ask's look (a window since reloaded) may have found it.
        _ => match start.ask() {
            Ask::Have(url) => Some(url),
            _ => None,
        },
    })
}

/// A window showed the page `whats_new_at_start` gave it, so it isn't
/// shown at start again. Nothing happens unless a page was handed out.
#[tauri::command]
#[specta::specta]
pub fn whats_new_shown(app: AppHandle) -> CmdResult<()> {
    let Some(start) = app.try_state::<WhatsNewStart>() else {
        return Ok(());
    };
    if matches!(start.ask(), Ask::Have(_)) && start.end() {
        let state = app.state::<AppState>();
        mail_core::whats_new::mark_seen(&state.db.conn(), mail_core::brand::VERSION)?;
    }
    Ok(())
}

/// The update `update_download` got, until `update_install` takes it.
static DOWNLOADED: Mutex<Option<(Update, Vec<u8>)>> = Mutex::new(None);

/// Downloads the newer version and checks its signature. Progress goes to
/// the window as events. Installing it is a step of its own
/// (`update_install`), so that what's written meanwhile can be saved first.
#[tauri::command]
#[specta::specta]
pub async fn update_download(app: AppHandle) -> CmdResult<()> {
    let Some(_installing) = InstallGuard::take() else {
        return Err(CoreError::Other("An update is already being installed.".into()).into());
    };
    if is_demo(&app) {
        return Err(demo_install(&app).await.into());
    }
    ensure_enabled(&app)?;
    let channel = channel(&app);
    let app_ref = &app;
    // One left from a download that was never installed.
    DOWNLOADED.lock().unwrap().take();
    let ready = download_from(
        &FOUND,
        channel,
        || fetch(app_ref, channel),
        |update: Update| async move {
            let mut downloaded: u64 = 0;
            let bytes = update
                .download(
                    |chunk, total| {
                        downloaded += chunk as u64;
                        let _ = UpdateProgressEvent { downloaded, total }.emit(app_ref);
                    },
                    || {},
                )
                .await
                .map_err(friendly)?;
            Ok((update, bytes))
        },
    )
    .await?;
    *DOWNLOADED.lock().unwrap() = Some(ready);
    Ok(())
}

/// Installs the downloaded package: the updater plugin's work, except for an
/// `.rpm`, which its `rpm -U` can't install on every system
/// (`mail_core::rpm`). The plugin still gets its turn when `pkexec` couldn't
/// get the administrator's rights, since it has other ways to ask. A
/// workaround until the plugin installs these itself.
fn install_package(update: &Update, bytes: Vec<u8>) -> Result<(), CoreError> {
    #[cfg(target_os = "linux")]
    if tauri::utils::platform::bundle_type() == Some(tauri::utils::config::BundleType::Rpm) {
        use mail_core::rpm::Install;
        // Never skip this: `rpm` is told not to look for a signature.
        update.verify(&bytes).map_err(friendly)?;
        match mail_core::rpm::install(&bytes) {
            Ok(Install::Done) => return Ok(()),
            Ok(Install::NotAllowed) => {}
            Ok(Install::Failed) | Err(_) => {
                return Err(CoreError::Other("The update failed.".into()))
            }
        }
    }
    update.install(bytes).map_err(friendly)
}

/// Installs what `update_download` got and starts it.
#[tauri::command]
#[specta::specta]
pub async fn update_install(app: AppHandle) -> CmdResult<()> {
    let Some(_installing) = InstallGuard::take() else {
        return Err(CoreError::Other("An update is already being installed.".into()).into());
    };
    ensure_enabled(&app)?;
    install_from(&DOWNLOADED, &FOUND, |update, bytes| {
        install_package(&update, bytes)
    })?;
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
/// update of the app's own version, whose What's new shows that version's
/// real page from the website, and Install shows a made-up download, then
/// says the demo installs nothing. No update is fetched and the app isn't
/// touched, so what
/// the notice looks like can be shown (owner, 2026-11-20). Outside the demo,
/// none of this runs.
fn is_demo(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_some_and(|s| s.demo.is_some())
}

/// The update the demo offers: the app's own version, whose What's new page
/// is on the website once the version pull request has merged.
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

/// Whether the demo shows its version's What's new page at start, as the
/// first start after an update does, so that start can be pictured:
/// `<prefix>_DEMO_WHATS_NEW=1`. Off by default, since the page would sit
/// over every other picture. Nothing is recorded outside the demo's folder.
fn demo_whats_new_at_start() -> bool {
    let name = format!("{}_DEMO_WHATS_NEW", mail_core::brand::ENV_PREFIX);
    std::env::var(name).is_ok_and(|v| v.trim() == "1")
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

    #[test]
    fn the_start_page_goes_to_every_window_that_asks_until_one_shows_it() {
        let start = WhatsNewStart::new(true);
        assert_eq!(start.ask(), Ask::Look);
        assert_eq!(start.found("p".into()), Some("p".into()));
        // A window reloaded during the look, or React's second effect, asks
        // again and gets the same page.
        assert_eq!(start.ask(), Ask::Have("p".into()));
        // A second look ending later keeps the first answer.
        assert_eq!(start.found("q".into()), Some("p".into()));
        assert!(start.end());
        assert_eq!(start.ask(), Ask::Nothing);
        assert!(!start.end());
    }

    #[test]
    fn a_page_found_after_the_start_page_ended_is_not_handed_out() {
        let start = WhatsNewStart::new(true);
        assert_eq!(start.ask(), Ask::Look);
        // The switch turned off while the website was asked.
        assert!(start.end());
        assert_eq!(start.found("p".into()), None);
        assert_eq!(start.ask(), Ask::Nothing);
    }

    #[test]
    fn a_start_that_owes_nothing_hands_out_nothing() {
        let start = WhatsNewStart::new(false);
        assert_eq!(start.ask(), Ask::Nothing);
        assert_eq!(start.found("p".into()), None);
        // Nothing pending, so nothing to record.
        assert!(!start.end());
    }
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

    type Slot = Mutex<Kept<&'static str>>;

    /// An install with a fake fetch that finds `online` and a fake download
    /// that fails when `fails`; says which version it got and counts fetches.
    fn install(
        slot: &Slot,
        channel: UpdateChannel,
        online: Option<&'static str>,
        fetches: &AtomicUsize,
        fails: bool,
        during: impl FnOnce(),
    ) -> Result<&'static str, CoreError> {
        let mut got = None;
        let result = tauri::async_runtime::block_on(download_from(
            slot,
            channel,
            || async {
                fetches.fetch_add(1, Ordering::SeqCst);
                Ok(online)
            },
            |update| {
                got = Some(update);
                during();
                async move {
                    if fails {
                        Err(CoreError::Other("The update failed.".into()))
                    } else {
                        Ok(())
                    }
                }
            },
        ));
        result.map(|()| got.unwrap())
    }

    fn ok(
        slot: &Slot,
        channel: UpdateChannel,
        online: Option<&'static str>,
        fetches: &AtomicUsize,
    ) -> Option<&'static str> {
        install(slot, channel, online, fetches, false, || {}).ok()
    }

    #[test]
    fn install_uses_what_the_last_look_found_without_fetching() {
        let slot = Mutex::new(Kept::new());
        let fetches = AtomicUsize::new(0);
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.3.0"), &fetches),
            Some("1.2.0")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn install_fetches_when_nothing_was_found_or_the_channel_changed() {
        let slot = Mutex::new(Kept::new());
        let fetches = AtomicUsize::new(0);
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.2.0"), &fetches),
            Some("1.2.0")
        );
        remember(&slot, UpdateChannel::Beta, Some("1.3.0-beta.1"));
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.2.0"), &fetches),
            Some("1.2.0")
        );
        // A later look found nothing.
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        remember(&slot, UpdateChannel::Stable, None);
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.2.0"), &fetches),
            Some("1.2.0")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 3);
        // Nothing online: up to date, as before.
        let err = install(&slot, UpdateChannel::Stable, None, &fetches, false, || {}).unwrap_err();
        assert_eq!(err.to_string(), "The app is already up to date.");
    }

    #[test]
    fn a_retry_after_a_failed_download_fetches_even_if_a_look_ended_during_it() {
        let slot = Mutex::new(Kept::new());
        let fetches = AtomicUsize::new(0);
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        // A look stores the same update while the download runs, which fails.
        let failed = install(&slot, UpdateChannel::Stable, None, &fetches, true, || {
            remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        });
        assert!(failed.is_err());
        // And another look answers before the retry.
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        // The retry fetches.
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.2.1"), &fetches),
            Some("1.2.1")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_retry_after_a_failed_install_fetches() {
        let slot = Mutex::new(Kept::new());
        let fetches = AtomicUsize::new(0);
        let downloaded = Mutex::new(Some(("1.2.0", "bytes")));
        let failed = install_from(&downloaded, &slot, |_, _| {
            Err(CoreError::Other("The update failed.".into()))
        });
        assert!(failed.is_err());
        // A look answers before the retry, which fetches all the same.
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, Some("1.2.1"), &fetches),
            Some("1.2.1")
        );
        assert_eq!(fetches.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_download_is_installed_once_and_nothing_without_one() {
        let slot = Mutex::new(Kept::new());
        let downloaded = Mutex::new(Some(("1.2.0", "bytes")));
        let mut installed = Vec::new();
        assert!(install_from(&downloaded, &slot, |update, bytes| {
            installed.push((update, bytes));
            Ok(())
        })
        .is_ok());
        assert!(install_from(&downloaded, &slot, |update, bytes| {
            installed.push((update, bytes));
            Ok(())
        })
        .is_err());
        assert_eq!(installed, [("1.2.0", "bytes")]);
    }

    #[test]
    fn a_newer_look_replaces_what_was_found() {
        let slot = Mutex::new(Kept::new());
        let fetches = AtomicUsize::new(0);
        remember(&slot, UpdateChannel::Stable, Some("1.2.0"));
        remember(&slot, UpdateChannel::Stable, Some("1.3.0"));
        assert_eq!(
            ok(&slot, UpdateChannel::Stable, None, &fetches),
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
