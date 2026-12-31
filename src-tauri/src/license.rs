//! Keeps the paid option's license checked (`mail_core::license`): every few
//! minutes it looks whether a check with the store is due (once a day, or an
//! hour after one that couldn't reach the store), so a computer that slept
//! through a check makes it soon after waking. Started only in a build that has
//! the paid client and the store's organization; without a license on this
//! computer it asks the store nothing. It also gives back places that couldn't
//! be given back when this computer left them (`mail_core::license::give_back`).
//!
//! The commands the license screens call live here too. In a build without
//! the paid option they report it unavailable and change nothing.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mail_core::auth::pinned;
use mail_core::auth::tokens::SecretStore;
use mail_core::db::{now_millis, Db};
use mail_core::error::CoreError;
use mail_core::license::{self, Endpoint, Status};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;
use tokio::time::Instant;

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
    /// The key as the store shows it, partly hidden.
    pub display_key: Option<String>,
    /// The email address the license was bought with, as the store last said.
    pub email: Option<String>,
    /// How many computers the license covers, as the store last said.
    pub device_limit: Option<i64>,
    /// When the store was last asked (milliseconds since 1970).
    pub checked_at: Option<i64>,
    /// Whether this build can open the store's checkout, where a trial starts.
    pub checkout: bool,
    /// What the subscription costs, in a build that has the checkout and
    /// was given its price.
    pub price: Option<LicensePrice>,
    /// Whether this build can open the store's customer portal.
    pub portal: bool,
}

/// The subscription's price, ready to show ("$3").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LicensePrice {
    pub monthly: String,
    pub yearly: String,
}

/// One of the store's pages, as this build knows it (`license_open`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StorePage {
    Checkout,
    Portal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LicenseState {
    /// No license on this computer.
    None,
    /// The store's last answer was yes.
    Active,
    /// The store couldn't be reached since its last yes; the paid client is
    /// still used until `until`.
    Unverified,
    /// The store stopped accepting the key or this computer; the paid client is
    /// still used until `until`.
    Refused,
    /// 7 days after the store's last yes, without a no from the store: it
    /// couldn't be reached, or wasn't asked (a computer that slept through the
    /// days).
    Ended,
    /// 7 days after the store's last yes, and the store said no.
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
        email: record.and_then(|r| r.email.clone()),
        device_limit: record.and_then(|r| r.device_limit),
        checked_at: record.map(|r| r.checked_at),
        checkout: available && license::checkout_page().is_some(),
        price: license::price()
            .filter(|_| available)
            .map(|p| LicensePrice {
                monthly: p.monthly,
                yearly: p.yearly,
            }),
        portal: available && license::portal_page().is_some(),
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
    let done = license::activate(db, secrets, &http, endpoint, key).await;
    GIVE_BACK.store(true, Ordering::Relaxed);
    done?;
    Ok(())
}

async fn deactivate_with(
    db: &Db,
    secrets: &dyn SecretStore,
    endpoint: Option<&Endpoint>,
) -> mail_core::Result<()> {
    let endpoint = endpoint.ok_or_else(unavailable)?;
    let http = pinned::client()?;
    let done = license::deactivate(db, secrets, &http, endpoint).await;
    GIVE_BACK.store(true, Ordering::Relaxed);
    done
}

/// Demo mode's stand-in for the store, so the paid screens can be seen and
/// pictured without a store or a connection. Nothing leaves the computer
/// and nothing is saved. Which answer a key gets depends on a word in it:
/// "UNKNOWN" (the store doesn't know it), "LIMIT" or "ENDED" (the store won't
/// count this computer), "OFFLINE" (the store can't be reached); any other
/// key is accepted.
pub struct DemoLicense {
    info: Mutex<LicenseInfo>,
}

/// How long the stand-in takes to answer, so the screens show checking.
const DEMO_ANSWER_TIME: Duration = Duration::from_millis(900);

impl DemoLicense {
    pub fn new() -> Self {
        Self {
            info: Mutex::new(LicenseInfo {
                available: true,
                state: LicenseState::None,
                until: None,
                display_key: None,
                email: None,
                device_limit: None,
                checked_at: None,
                checkout: true,
                // Made up: the real price isn't in this repository.
                price: Some(LicensePrice {
                    monthly: "$3".into(),
                    yearly: "$30".into(),
                }),
                portal: true,
            }),
        }
    }

    /// `<prefix>_DEMO_PAID=ended`: a subscription that has ended, as the store
    /// last said 9 days ago.
    pub fn ended() -> Self {
        let demo = Self::new();
        {
            let mut info = demo.info.lock().unwrap();
            info.state = LicenseState::EndedRefused;
            info.display_key = Some("****1F37".into());
            info.device_limit = Some(3);
            info.checked_at = Some(now_millis() - 9 * 24 * 60 * 60 * 1000);
        }
        demo
    }

    /// `<prefix>_DEMO_PAID=update`: a subscription in good standing, as
    /// the store said just now.
    pub fn active() -> Self {
        let demo = Self::ended();
        {
            let mut info = demo.info.lock().unwrap();
            let now = now_millis();
            info.state = LicenseState::Active;
            info.until = Some(now + license::GRACE);
            info.checked_at = Some(now);
        }
        demo
    }

    fn info(&self) -> LicenseInfo {
        self.info.lock().unwrap().clone()
    }

    /// Whether the demo's paid accounts may sync, as `allows_paid_client`
    /// says for real ones.
    pub fn allows_paid_client(&self) -> bool {
        matches!(
            self.info().state,
            LicenseState::Active | LicenseState::Unverified | LicenseState::Refused
        )
    }

    async fn activate(&self, key: &str) -> mail_core::Result<()> {
        let key = license::key_in(key)
            .ok_or_else(|| CoreError::Invalid(license::not_one_key()))?
            .to_string();
        if key.is_empty() {
            return Err(CoreError::Invalid("Enter a license key.".into()));
        }
        tokio::time::sleep(DEMO_ANSWER_TIME).await;
        let shouted = key.to_uppercase();
        if shouted.contains("UNKNOWN") {
            return Err(CoreError::License(license::store::NOT_RECOGNIZED.into()));
        }
        if shouted.contains("LIMIT") || shouted.contains("ENDED") {
            return Err(CoreError::License(license::store::CANT_USE_HERE.into()));
        }
        if shouted.contains("OFFLINE") {
            return Err(CoreError::Network(format!(
                "the demo has no connection to {}",
                license::store::NAME
            )));
        }
        let now = now_millis();
        let last = key.chars().rev().take(4).collect::<Vec<_>>();
        let last: String = last.into_iter().rev().collect();
        let mut info = self.info.lock().unwrap();
        info.state = LicenseState::Active;
        info.until = Some(now + license::GRACE);
        info.display_key = Some(format!("****{last}"));
        info.device_limit = Some(3);
        info.checked_at = Some(now);
        Ok(())
    }

    async fn deactivate(&self) {
        tokio::time::sleep(DEMO_ANSWER_TIME).await;
        let mut info = self.info.lock().unwrap();
        info.state = LicenseState::None;
        info.until = None;
        info.display_key = None;
        info.email = None;
        info.device_limit = None;
        info.checked_at = None;
    }
}

impl Default for DemoLicense {
    fn default() -> Self {
        Self::new()
    }
}

#[tauri::command]
#[specta::specta]
pub fn license_status(state: State<'_, AppState>) -> CmdResult<LicenseInfo> {
    if let Some(demo) = &state.demo_license {
        return Ok(demo.info());
    }
    Ok(info(&state.db)?)
}

/// Activates `key` on this computer. The store's refusal comes back as a
/// "license" error that never repeats the key. The window is told to
/// re-read the license even then: entering the license's own key again
/// records the store's answer before trying again.
#[tauri::command]
#[specta::specta]
pub async fn license_activate(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
) -> CmdResult<LicenseInfo> {
    if let Some(demo) = &state.demo_license {
        let done = demo.activate(&key).await;
        let _ = LicenseChangedEvent.emit(&app);
        done?;
        return Ok(demo.info());
    }
    let endpoint = Endpoint::built_in();
    let done = activate_with(&state.db, state.secrets.as_ref(), endpoint.as_ref(), &key).await;
    if endpoint.is_some() {
        publish(&app, &state.db, true);
    }
    done?;
    Ok(info(&state.db)?)
}

/// Stops using the license here and gives this computer's place back to the
/// store. If the store can't be reached, the watcher gives it back later.
#[tauri::command]
#[specta::specta]
pub async fn license_deactivate(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CmdResult<LicenseInfo> {
    if let Some(demo) = &state.demo_license {
        demo.deactivate().await;
        state.sync_paid_accounts();
        let _ = LicenseChangedEvent.emit(&app);
        return Ok(demo.info());
    }
    let endpoint = Endpoint::built_in();
    let done = deactivate_with(&state.db, state.secrets.as_ref(), endpoint.as_ref()).await;
    if done.is_ok() {
        // The paid accounts' next request stops on the license; each tries
        // a pass now so it reads as paused.
        state.sync_paid_accounts();
    }
    if endpoint.is_some() {
        publish(&app, &state.db, true);
    }
    done?;
    Ok(info(&state.db)?)
}

/// What pressing Renew opened (`license_renew`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RenewOpened {
    /// The checkout for this computer's own license.
    Checkout,
    /// The customer portal, where the person can see what is there to renew.
    Portal,
    /// Nothing: the store says the license is good again.
    Nothing,
}

/// How long Renew waits for the store before it opens the portal instead.
const RENEW_WAIT: Duration = Duration::from_secs(5);

/// Opens where the license is renewed, asking the store first
/// (`mail_core::license::renewal`): the checkout for this license once it has
/// ended, otherwise the portal. The demo opens nothing and says the portal, so
/// that Subscribe again can be seen there.
#[tauri::command]
#[specta::specta]
pub async fn license_renew(app: AppHandle, state: State<'_, AppState>) -> CmdResult<RenewOpened> {
    use license::Renewal;
    if state.demo_license.is_some() {
        return Ok(RenewOpened::Portal);
    }
    let endpoint = Endpoint::built_in().ok_or_else(unavailable)?;
    let http = pinned::client()?;
    let asked = license::renewal(
        &state.db,
        state.secrets.as_ref(),
        &http,
        &endpoint,
        license::checkout_page(),
    );
    let to = match tokio::time::timeout(RENEW_WAIT, asked).await {
        Ok(Ok(to)) => to,
        // The portal needs nothing from here.
        Ok(Err(_)) | Err(_) => Renewal::Portal,
    };
    publish(&app, &state.db, true);
    match to {
        Renewal::NotNeeded => {
            state.sync_paid_accounts();
            Ok(RenewOpened::Nothing)
        }
        Renewal::Checkout(link) => {
            open_page(&link)?;
            Ok(RenewOpened::Checkout)
        }
        Renewal::Portal => {
            open_page(license::portal_page().ok_or_else(unavailable)?)?;
            Ok(RenewOpened::Portal)
        }
    }
}

/// Opens `link` in the browser and notes when. The system's reason for a
/// failure is dropped: it can repeat the link, which can hold the key.
fn open_page(link: &str) -> mail_core::Result<()> {
    open::that_detached(link).map_err(|_| CoreError::Other("could not open the browser".into()))?;
    *STORE_OPENED.lock().unwrap() = Some(Instant::now());
    Ok(())
}

/// Opens one of the store's pages in the browser: only the address this build
/// was made with, never one from the window. The demo opens nothing.
#[tauri::command]
#[specta::specta]
pub fn license_open(state: State<'_, AppState>, page: StorePage) -> CmdResult<()> {
    if state.demo_license.is_some() {
        return Ok(());
    }
    let link = match page {
        StorePage::Checkout => license::checkout_link(),
        StorePage::Portal => license::portal_page().map(Into::into),
    }
    .ok_or_else(unavailable)?;
    Ok(open_page(&link)?)
}

/// Switches the app to the other route (docs/PAID.md → Switching route):
/// `paid` for the app's own sign-in, which needs a license here, or the
/// user's own Google client, which needs one set up and takes this
/// computer off the license first. Every account then waits to sign in
/// on the new route (`account_add` with its address), and its old sign-in
/// is revoked when it does. Until then it doesn't sync. Nothing changes
/// when the license can't be left or used; see below for a stop after
/// that. Returns the accounts, moving.
#[tauri::command]
#[specta::specta]
pub async fn route_switch(
    app: AppHandle,
    state: State<'_, AppState>,
    paid: bool,
) -> CmdResult<Vec<mail_core::model::Account>> {
    use mail_core::db::accounts;
    // No sign-in may finish halfway through: it would land on either route.
    let _signing_in = crate::commands::take_sign_in_lock(&state).await;
    if let Some(demo) = &state.demo_license {
        let licensed = matches!(
            demo.info().state,
            LicenseState::Active | LicenseState::Unverified
        );
        if paid && !licensed {
            return Err(CoreError::License(crate::commands::SIGN_IN_NEEDS_LICENSE.into()).into());
        }
        if !paid {
            demo.deactivate().await;
            let _ = LicenseChangedEvent.emit(&app);
        }
        // The demo has one made-up client, so this only renames it, as a
        // real switch does: the paid name makes its accounts stop without
        // the demo's license, as real ones do. Each signs in again.
        let to = if paid {
            mail_core::auth::paid::PAID_CLIENT
        } else {
            mail_core::auth::config::DEFAULT_CLIENT
        };
        accounts::start_move_all(&state.db.conn(), to)?;
        state.restart_moving_accounts().await?;
        state.notify_accounts_changed();
        return Ok(accounts::list(&state.db.conn())?);
    }
    let to = if paid {
        let config = mail_core::auth::paid::client().ok_or_else(unavailable)?;
        if !allows_paid_client(&state.db) {
            return Err(CoreError::License(crate::commands::SIGN_IN_NEEDS_LICENSE.into()).into());
        }
        config.name.clone()
    } else {
        // The user's own client, set up before anything changes. An outage
        // at the store doesn't stop the switch: this computer's place is
        // then given back later.
        let own = state.oauth_config()?;
        if has_license_here(&state.db) {
            let endpoint = Endpoint::built_in();
            let done = deactivate_with(&state.db, state.secrets.as_ref(), endpoint.as_ref()).await;
            publish(&app, &state.db, true);
            done?;
        }
        own.name.clone()
    };
    // Every account at once (one statement), then their clients and
    // workers. Should this stop after leaving the license, the accounts
    // are still on the paid route without one, and switching again
    // finishes the move.
    accounts::start_move_all(&state.db.conn(), &to)?;
    state.restart_moving_accounts().await?;
    state.notify_accounts_changed();
    Ok(accounts::list(&state.db.conn())?)
}

/// When the app last opened one of the store's pages (`license_open`).
static STORE_OPENED: Mutex<Option<Instant>> = Mutex::new(None);

/// Rung when the window comes to the front, for the watcher.
static BACK: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// The window came to the front: someone may be back from renewing, so the
/// watcher asks the store now if its last answer wasn't a yes.
pub fn came_back() {
    BACK.notify_one();
}

/// How long after opening one of the store's pages a return to the app counts
/// as coming from it.
const FROM_STORE: Duration = Duration::from_secs(60 * 60);

/// When to ask again, each counted from the one before, after coming back
/// from the store: it may not have counted the payment yet.
const ASK_AGAIN: [Duration; 3] = [
    Duration::from_secs(10),
    Duration::from_secs(30),
    Duration::from_secs(60),
];

/// The further tries for a return at `now`: none unless one of the store's
/// pages was `opened` from the app not long before.
fn further_tries(opened: Option<Instant>, now: Instant) -> &'static [Duration] {
    match opened {
        Some(at) if now.saturating_duration_since(at) < FROM_STORE => &ASK_AGAIN,
        _ => &[],
    }
}

/// The tries still to come after a return from the store.
#[derive(Default)]
struct Tries {
    /// When the next one is. Kept as a time, so a regular look in between
    /// doesn't put it off.
    next: Option<Instant>,
    /// The waits after that one.
    left: &'static [Duration],
}

impl Tries {
    /// Once a look is done: sets the next try, unless one is already set.
    fn set_next(&mut self) {
        if let (None, Some((wait, rest))) = (self.next, self.left.split_first()) {
            self.next = Some(Instant::now() + *wait);
            self.left = rest;
        }
    }
}

/// Why the watcher looks at the license.
#[derive(Debug, PartialEq, Eq)]
enum Look {
    /// The regular look.
    Regular,
    /// Someone came back to the app, `from_store` or not, or one of the
    /// further tries after that.
    Back { from_store: bool },
}

/// Waits for the next reason to look. Coming back again starts the tries
/// over: this may be the return that follows the payment.
async fn next_look(
    tick: &mut tokio::time::Interval,
    back: &tokio::sync::Notify,
    opened: &Mutex<Option<Instant>>,
    tries: &mut Tries,
) -> Look {
    let next = tries.next;
    tokio::select! {
        _ = tick.tick() => Look::Regular,
        () = back.notified() => {
            let opened = *opened.lock().unwrap();
            *tries = Tries { next: None, left: further_tries(opened, Instant::now()) };
            Look::Back { from_store: !tries.left.is_empty() }
        }
        () = tokio::time::sleep_until(next.unwrap_or_else(Instant::now)), if next.is_some() => {
            tries.next = None;
            Look::Back { from_store: true }
        }
    }
}

/// Whether the paid accounts should try a pass now: whether the license
/// allows the paid client changed since the `last` look, or with this one's
/// check (`before` it, `after` it). The second covers a computer that slept
/// past the 7 days: its accounts can stop on the license before the check
/// that renews it, with both looks ending in a yes.
fn should_sync(last: bool, before: bool, after: bool) -> bool {
    last != after || before != after
}

/// Whether there may be places to give back: at the start, and after each
/// command that can leave one. The keychain is read only then, not at every
/// look.
static GIVE_BACK: AtomicBool = AtomicBool::new(true);

/// When to try again the places that couldn't be given back.
const GIVE_BACK_EVERY: Duration = Duration::from_secs(60 * 60);

/// Whether to try giving places back at `now`: when a command or the start
/// `asked`, or when the next try after one that left some (`again`) has come.
fn give_back_due(asked: bool, again: Option<Instant>, now: Instant) -> bool {
    asked || again.is_some_and(|at| now >= at)
}

/// Keeps the license current while the app runs: asks the store when a check
/// is due (looking every 5 minutes), and as someone comes back to the app
/// while its last answer wasn't a yes.
pub fn watch(app: AppHandle, db: Arc<Db>, secrets: Arc<dyn SecretStore>) {
    let Some(endpoint) = Endpoint::built_in() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5 * 60));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last = license::allows_paid_client(&db, Some(&endpoint));
        let mut tries = Tries::default();
        let mut give_back_again = None;
        loop {
            let look = next_look(&mut tick, &BACK, &STORE_OPENED, &mut tries).await;
            let before = license::allows_paid_client(&db, Some(&endpoint));
            if matches!(license::has_record(&db), Ok(true)) {
                // Built per look: none is needed without a license, and a
                // client that couldn't be made is tried again at the next
                // one.
                if let Ok(http) = pinned::client() {
                    let secrets = secrets.as_ref();
                    let done = match look {
                        Look::Regular => {
                            license::check_if_due(&db, secrets, &http, &endpoint).await
                        }
                        Look::Back { from_store } => {
                            license::check_back(&db, secrets, &http, &endpoint, from_store).await
                        }
                    };
                    if matches!(done, Ok(Status::Active { .. } | Status::None)) {
                        tries = Tries::default();
                    }
                }
            } else {
                tries = Tries::default();
            }
            tries.set_next();
            // Requests stop on their own once the license does, and work
            // again with it; this shows the paid accounts as paused, or
            // syncs them, now rather than at their next pass.
            let after = license::allows_paid_client(&db, Some(&endpoint));
            if should_sync(last, before, after) {
                if let Some(state) = app.try_state::<AppState>() {
                    state.sync_paid_accounts();
                }
            }
            last = after;
            // At the regular look only, so that someone trying a key again
            // right after a failure isn't raced.
            let regular = look == Look::Regular;
            let asked = regular && GIVE_BACK.swap(false, Ordering::Relaxed);
            if regular && give_back_due(asked, give_back_again, Instant::now()) {
                let left = match pinned::client() {
                    Ok(http) => license::give_back(&db, secrets.as_ref(), &http, &endpoint).await,
                    Err(e) => Err(e),
                };
                give_back_again =
                    (!matches!(left, Ok(false))).then(|| Instant::now() + GIVE_BACK_EVERY);
            }
            // Also tells when the 7 days run out with no check at all.
            publish(&app, &db, false);
        }
    });
}

/// Whether the screens should re-read the license: its state, its key, how
/// long it lasts, or what Settings shows of it changed. A check that only
/// moved `checked_at` doesn't count.
fn changed(before: Option<&LicenseInfo>, after: Option<&LicenseInfo>) -> bool {
    let key = |i: Option<&LicenseInfo>| {
        i.map(|i| {
            (
                i.state,
                i.until,
                i.display_key.clone(),
                i.email.clone(),
                i.device_limit,
            )
        })
    };
    key(before) != key(after)
}

/// "Delete all data": gives up this device's place on the license if the store
/// can be reached, then forgets the license either way. A build without the
/// paid option, which never saves a license, doesn't touch the keychain;
/// one with it also gives back places left without a license.
pub async fn forget(db: &Db, secrets: &dyn SecretStore) -> mail_core::error::Result<()> {
    let endpoint = Endpoint::built_in();
    if endpoint.is_none() && !license::has_record(db)? {
        return Ok(());
    }
    let http = pinned::client().ok();
    let store = endpoint.as_ref().zip(http.as_ref()).map(|(e, h)| (h, e));
    license::erase(db, secrets, store).await
}

/// Whether this computer has a license for this build's store, in any
/// state (an ended one too): the app is on the paid route.
pub fn has_license_here(db: &Db) -> bool {
    Endpoint::built_in().is_some_and(|endpoint| {
        license::record_for(&db.conn(), &endpoint)
            .ok()
            .flatten()
            .is_some()
    })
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
            api: license::store::API.into(),
            organization_id: "1000".into(),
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
            email: Some("maya@x.example".into()),
            device_limit: Some(3),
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
                email: None,
                device_limit: None,
                checked_at: None,
                checkout: false,
                price: None,
                portal: false,
            }
        );

        let r = record(DAY, LastAnswer::Granted);
        save(&db, &r);
        let i = info_with(&db, Some(&e)).unwrap();
        assert_eq!(i.state, LicenseState::Active);
        assert_eq!(i.until, Some(r.granted_at + license::GRACE));
        assert_eq!(i.display_key.as_deref(), Some("****-1111"));
        assert_eq!(i.email.as_deref(), Some("maya@x.example"));
        assert_eq!(i.device_limit, Some(3));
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
    fn a_license_from_another_store_shows_as_none() {
        let db = Db::open_in_memory().unwrap();
        save(&db, &record(DAY, LastAnswer::Granted));
        let other = Endpoint {
            api: endpoint().api,
            organization_id: "1001".into(),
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
            email: Some("maya@x.example".into()),
            device_limit: Some(3),
            checked_at: Some(1),
            checkout: false,
            price: None,
            portal: false,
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
            email: Some("maya@x.example".into()),
            device_limit: Some(3),
            checked_at: Some(1),
            checkout: false,
            price: None,
            portal: false,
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
        let other_email = LicenseInfo {
            email: Some("priya@x.example".into()),
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&other_email)));
        let more_computers = LicenseInfo {
            device_limit: Some(5),
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&more_computers)));
        let refused = LicenseInfo {
            state: LicenseState::Refused,
            ..a.clone()
        };
        assert!(changed(Some(&a), Some(&refused)));
    }

    #[test]
    fn only_a_return_from_the_store_asks_a_few_times() {
        let opened = Instant::now();
        let after = |by: Duration| further_tries(Some(opened), opened + by).len();
        assert_eq!(further_tries(None, opened).len(), 0);
        assert_eq!(after(Duration::ZERO), ASK_AGAIN.len());
        assert_eq!(after(FROM_STORE - Duration::from_secs(1)), ASK_AGAIN.len());
        assert_eq!(after(FROM_STORE), 0);
        // Each try waits long enough for the check to be due.
        let gap = Duration::from_millis(license::BACK_FROM_STORE_EVERY as u64);
        assert!(ASK_AGAIN.iter().all(|wait| *wait > gap));
    }

    #[tokio::test(start_paused = true)]
    async fn the_tries_keep_their_times_and_start_over_on_a_new_return() {
        let start = Instant::now();
        let secs = |s: u64| Duration::from_secs(s);
        let back = tokio::sync::Notify::new();
        let opened = Mutex::new(None);
        let mut tries = Tries::default();
        let mut tick = tokio::time::interval(secs(300));
        let mut looks = Vec::new();
        // The app comes to the front with nothing opened, then twice after
        // opening the store's page, the second time during the tries.
        for _ in 0..10 {
            let look = tokio::select! {
                l = next_look(&mut tick, &back, &opened, &mut tries) => l,
                () = async {
                    let at = match looks.len() {
                        1 => 100,
                        2 => 285,
                        6 => 340,
                        _ => std::future::pending().await,
                    };
                    tokio::time::sleep_until(start + secs(at)).await;
                    if at > 100 {
                        *opened.lock().unwrap() = Some(start + secs(200));
                    }
                    back.notify_one();
                    std::future::pending::<()>().await;
                } => unreachable!(),
            };
            tries.set_next();
            looks.push((start.elapsed().as_secs(), look));
        }
        let store = |at| (at, Look::Back { from_store: true });
        assert_eq!(
            looks,
            [
                (0, Look::Regular),
                (100, Look::Back { from_store: false }),
                store(285),
                store(295),
                // The regular look doesn't put the next try off.
                (300, Look::Regular),
                store(325),
                // Another return, before the last try at 385: over again.
                store(340),
                store(350),
                store(380),
                store(440),
            ]
        );
    }

    #[test]
    fn places_are_given_back_when_asked_and_hourly_while_some_are_left() {
        let now = Instant::now();
        assert!(give_back_due(true, None, now));
        assert!(!give_back_due(false, None, now));
        assert!(!give_back_due(false, Some(now + GIVE_BACK_EVERY), now));
        assert!(give_back_due(false, Some(now), now));
    }

    #[test]
    fn accounts_sync_when_the_license_changes_between_or_within_looks() {
        assert!(!should_sync(true, true, true));
        assert!(!should_sync(false, false, false));
        // Ran out, or came back, since the last look or with this check.
        assert!(should_sync(true, false, false));
        assert!(should_sync(false, false, true));
        assert!(should_sync(true, true, false));
        // Slept past the 7 days, then renewed by this look's check.
        assert!(should_sync(true, false, true));
    }

    #[tokio::test]
    async fn the_demo_answers_by_a_word_in_the_key_and_asks_no_one() {
        let demo = DemoLicense::new();
        assert!(demo.info().available);
        assert_eq!(demo.info().state, LicenseState::None);
        let refused = |e: mail_core::Result<()>, text: &str| {
            assert!(matches!(e, Err(CoreError::License(m)) if m == text));
        };
        refused(
            demo.activate("MADEUP-UNKNOWN").await,
            license::store::NOT_RECOGNIZED,
        );
        refused(
            demo.activate("madeup-limit").await,
            license::store::CANT_USE_HERE,
        );
        refused(
            demo.activate("MADEUP-ENDED").await,
            license::store::CANT_USE_HERE,
        );
        assert!(matches!(
            demo.activate("MADEUP-OFFLINE").await,
            Err(CoreError::Network(_))
        ));
        assert!(matches!(
            demo.activate("  ").await,
            Err(CoreError::Invalid(_))
        ));
        assert_eq!(demo.info().state, LicenseState::None);

        demo.activate("Your key: sk_MADEUP+key;0^w%th!marks,a1F37.")
            .await
            .unwrap();
        let info = demo.info();
        assert_eq!(info.state, LicenseState::Active);
        assert_eq!(info.display_key.as_deref(), Some("****1F37"));
        // The store's answer doesn't name who bought it.
        assert_eq!(info.email, None);
        assert_eq!(info.device_limit, Some(3));
        demo.deactivate().await;
        assert_eq!(demo.info().state, LicenseState::None);
    }
}
