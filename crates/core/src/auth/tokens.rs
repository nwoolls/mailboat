//! Token storage. Refresh tokens live only in the OS keychain; access tokens
//! live only in memory and are refreshed shortly before they expire.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;

use super::config::OAuthClientConfig;
use super::oauth;
use crate::error::{CoreError, Result};
use crate::gmail::TokenSource;

pub const KEYCHAIN_SERVICE: &str = crate::brand::ID;

/// Keychain key for an account's refresh token. Keyed by Google's stable
/// account ID (`sub`), not the email address, which can change.
pub fn refresh_token_key(google_sub: &str) -> String {
    format!("google-refresh:{google_sub}")
}

/// Tells Google to end the account's grant, if the keychain holds a token
/// for it. Best effort: says whether Google confirmed (or there was nothing
/// to revoke), and never fails, so being offline can't keep an account from
/// being removed. The caller says so when this is false; the owner can still
/// remove the app's access from their Google Account.
pub async fn revoke_refresh_token(
    db: &crate::db::Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &str,
    account: crate::model::AccountId,
) -> bool {
    let Ok(sub) = crate::db::accounts::google_sub(&db.conn(), account) else {
        return false;
    };
    match secrets.get(&refresh_token_key(&sub)) {
        Ok(Some(token)) => oauth::revoke(http, endpoint, &token).await.is_ok(),
        Ok(None) => true,
        Err(_) => false,
    }
}

/// Held while a saved refresh token is read and replaced, by a new sign-in
/// and by a refresh keeping a rotated token, so the refresh's "is it still
/// the one I used?" and its write can't be split by a sign-in saved in
/// between. Keychain calls only: never held across an `.await`.
static SAVED_SIGN_IN: Mutex<()> = Mutex::new(());

/// Saves a new sign-in's refresh token for the Google account `google_sub`.
/// If that account was moving to another client (`accounts::start_move`),
/// the token it replaces is the old client's: the move is over, and Google
/// is asked to revoke the old token (best effort; says whether Google
/// confirmed) once the new one is saved. Not moving: true, nothing revoked.
pub async fn save_sign_in(
    db: &crate::db::Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &str,
    google_sub: &str,
    refresh_token: &str,
) -> Result<bool> {
    let key = refresh_token_key(google_sub);
    let moving = {
        let conn = db.conn();
        match crate::db::accounts::find_by_sub(&conn, google_sub)? {
            Some(id) => crate::db::accounts::moving_from(&conn, id)?.map(|_| id),
            None => None,
        }
    };
    let Some(id) = moving else {
        let _saving = SAVED_SIGN_IN.lock().unwrap();
        secrets.set(&key, refresh_token)?;
        return Ok(true);
    };
    // The move ends before the new token is saved, so the new client's
    // token is never taken for the old one and revoked. Should saving
    // fail, the move is put back, to be finished by signing in again; only
    // a stop in between leaves the old token saved and unrevoked.
    let old = {
        let _saving = SAVED_SIGN_IN.lock().unwrap();
        let old = secrets.get(&key)?;
        let from = crate::db::accounts::moving_from(&db.conn(), id)?;
        crate::db::accounts::finish_move(&db.conn(), id)?;
        if let Err(e) = secrets.set(&key, refresh_token) {
            let _ = crate::db::accounts::set_moving_from(&db.conn(), id, from.as_deref());
            return Err(e);
        }
        old
    };
    Ok(match old {
        Some(old) if old != refresh_token => oauth::revoke(http, endpoint, &old).await.is_ok(),
        _ => true,
    })
}

/// Removes an account, asking Google to revoke its token first when there is
/// an `endpoint` (none in the demo, whose Google is made up). Says whether
/// Google confirmed, or there was nothing to revoke. A revoke that fails
/// never stops the removal; a removal that fails is an error, with nothing
/// said about Google.
pub async fn remove_account_revoking(
    db: &crate::db::Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: Option<&str>,
    account: crate::model::AccountId,
    images_dir: &std::path::Path,
) -> Result<bool> {
    let revoked = match endpoint {
        Some(endpoint) => revoke_refresh_token(db, secrets, http, endpoint, account).await,
        None => true,
    };
    remove_account(db, secrets, account, images_dir)?;
    Ok(revoked)
}

/// Removes an account: its downloaded images (its own folder) first, then
/// its refresh token and its mail servers' passwords (`crate::smtp`) from
/// the keychain, then the account and its cached mail. The account row goes last, so a step that fails leaves it (and the
/// Google ID the token is filed under) to try again; removing the account
/// first left the token behind for good (code review R4-05). The images go
/// before the token because a retry still finds the token, and so can ask
/// Google to revoke it again and report that; with the token gone first, a
/// retry would find nothing to revoke and say nothing. A folder or token
/// already gone counts as deleted. The database isn't held while the
/// keychain works (it can ask the owner).
pub fn remove_account(
    db: &crate::db::Db,
    secrets: &dyn SecretStore,
    account: crate::model::AccountId,
    images_dir: &std::path::Path,
) -> Result<()> {
    let sub = crate::db::accounts::google_sub(&db.conn(), account)?;
    crate::mail::prefetch::remove_account_images(images_dir, account)?;
    secrets.delete(&refresh_token_key(&sub))?;
    crate::smtp::remove_account_passwords(db, secrets, account)?;
    crate::db::accounts::remove(&db.conn(), account)
}

pub trait SecretStore: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&self, key: &str, value: &str) -> Result<()>;
    fn delete(&self, key: &str) -> Result<()>;
}

/// macOS Keychain / Windows Credential Manager / Linux Secret Service.
/// Entries are filed under a service name: the bundle ID, or another one
/// for a copy of the app that must not see the owner's (the clean start).
pub struct KeyringStore {
    service: String,
}

impl Default for KeyringStore {
    fn default() -> Self {
        Self::with_service(KEYCHAIN_SERVICE)
    }
}

impl KeyringStore {
    pub fn with_service(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }
}

impl SecretStore for KeyringStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let entry = keyring::Entry::new(&self.service, key).map_err(keychain_err)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keychain_err(e)),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<()> {
        keyring::Entry::new(&self.service, key)
            .and_then(|e| e.set_password(value))
            .map_err(keychain_err)
    }

    fn delete(&self, key: &str) -> Result<()> {
        let entry = keyring::Entry::new(&self.service, key).map_err(keychain_err)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keychain_err(e)),
        }
    }
}

fn keychain_err(e: keyring::Error) -> CoreError {
    // Linux keeps sign-ins in the desktop's keyring, which a desktop
    // without one (or a keyring that is locked and won't open) can't
    // provide: say what's missing rather than D-Bus's own words alone.
    #[cfg(target_os = "linux")]
    if matches!(
        e,
        keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_)
    ) {
        return CoreError::Keychain(format!(
            "Couldn't reach the desktop's keyring. Signing in needs one, such as GNOME Keyring or KWallet, running and unlocked ({e})"
        ));
    }
    CoreError::Keychain(e.to_string())
}

/// In-memory store for tests.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.0.lock().unwrap().get(key).cloned())
    }
    fn set(&self, key: &str, value: &str) -> Result<()> {
        self.0.lock().unwrap().insert(key.into(), value.into());
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<()> {
        self.0.lock().unwrap().remove(key);
        Ok(())
    }
}

/// Why an account that is moving to another client can't sync.
pub const MOVING: &str = "Sign in again to finish switching how the app connects to Gmail.";

/// Refresh this long before Google's stated expiry.
const EXPIRY_MARGIN: Duration = Duration::from_secs(120);

struct CachedToken {
    value: String,
    expires_at: Instant,
}

/// Access tokens for one account.
pub struct AccountTokens {
    http: reqwest::Client,
    config: OAuthClientConfig,
    secrets: Arc<dyn SecretStore>,
    key: String,
    cached: tokio::sync::Mutex<Option<CachedToken>>,
    /// Read from the keychain once per launch, then kept in memory, so
    /// macOS asks for keychain access at most once per run.
    refresh_token: std::sync::Mutex<Option<String>>,
    /// Told the permissions Google reports with each new access token, so
    /// they can be recorded (see `accounts::set_granted_scopes`).
    on_scopes: Option<ScopeHook>,
    /// Says whether the paid client may be used now (`license`). Asked
    /// each time the paid client's token is used, a kept one too, so a
    /// license that stops stops the next request; without one, the paid
    /// client is never used.
    license: Option<LicenseGate>,
    /// The account is moving to another client and hasn't signed in on it
    /// (`accounts::start_move`): the saved sign-in is the old client's, so
    /// nothing is asked of Google until it signs in again.
    moving: bool,
}

/// Receives the permissions an account's token carries.
pub type ScopeHook = Arc<dyn Fn(&[String]) + Send + Sync>;

/// Whether this device's license allows the paid client now.
pub type LicenseGate = Arc<dyn Fn() -> bool + Send + Sync>;

/// Why an account on the paid route stopped: the license doesn't allow the
/// paid client on this computer any more.
pub const LICENSE_ENDED: &str = "The paid option's license has ended on this computer.";

impl AccountTokens {
    pub fn new(
        http: reqwest::Client,
        config: OAuthClientConfig,
        secrets: Arc<dyn SecretStore>,
        google_sub: &str,
    ) -> Self {
        Self {
            http,
            config,
            secrets,
            key: refresh_token_key(google_sub),
            cached: tokio::sync::Mutex::new(None),
            refresh_token: std::sync::Mutex::new(None),
            on_scopes: None,
            license: None,
            moving: false,
        }
    }

    /// Refuses every request until the account signs in again, while it
    /// moves to another client.
    pub fn moving(mut self, moving: bool) -> Self {
        self.moving = moving;
        self
    }

    /// Lets the paid client be used while `gate` says so.
    pub fn with_license(mut self, gate: LicenseGate) -> Self {
        self.license = Some(gate);
        self
    }

    /// Calls `hook` with the permissions of each new access token.
    pub fn with_scope_hook(mut self, hook: ScopeHook) -> Self {
        self.on_scopes = Some(hook);
        self
    }

    fn refresh_token(&self) -> Result<String> {
        let mut slot = self.refresh_token.lock().unwrap();
        if let Some(token) = slot.as_ref() {
            return Ok(token.clone());
        }
        let token = self
            .secrets
            .get(&self.key)?
            .ok_or_else(|| CoreError::Auth("no saved sign-in for this account".into()))?;
        *slot = Some(token.clone());
        Ok(token)
    }

    /// Refuses the paid client unless the license allows it now.
    fn license_allows(&self) -> Result<()> {
        if super::paid::is_paid(&self.config) && !self.license.as_ref().is_some_and(|gate| gate()) {
            return Err(CoreError::License(LICENSE_ENDED.into()));
        }
        Ok(())
    }

    /// Seeds the cache with the access token from a fresh sign-in.
    pub async fn seed(&self, access_token: String, expires_in: u64) {
        *self.cached.lock().await = Some(CachedToken {
            value: access_token,
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        });
    }
}

#[async_trait]
impl TokenSource for AccountTokens {
    async fn access_token(&self) -> Result<String> {
        if self.moving {
            return Err(CoreError::Auth(MOVING.into()));
        }
        // Asked once the cache is ours, so a request that waited on another's
        // refresh is asked after it, and again before a refreshed token is
        // handed out.
        let mut cached = self.cached.lock().await;
        self.license_allows()?;
        if let Some(token) = cached.as_ref() {
            if token.expires_at > Instant::now() + EXPIRY_MARGIN {
                return Ok(token.value.clone());
            }
        }
        let refresh_token = self.refresh_token()?;
        let fresh = match oauth::refresh(&self.http, &self.config, &refresh_token).await {
            Ok(fresh) => fresh,
            Err(e) => {
                // A revoked token must be re-read after the user signs in again.
                if matches!(e, CoreError::Auth(_)) {
                    *self.refresh_token.lock().unwrap() = None;
                }
                return Err(e);
            }
        };
        // Google may rotate the refresh token; keep the newest, unless the
        // saved one changed meanwhile: a new sign-in (another client's,
        // after switching route) must never be overwritten by an old one.
        if let Some(rotated) = &fresh.refresh_token {
            let _saving = SAVED_SIGN_IN.lock().unwrap();
            if self.secrets.get(&self.key)?.as_deref() == Some(refresh_token.as_str()) {
                self.secrets.set(&self.key, rotated)?;
                *self.refresh_token.lock().unwrap() = Some(rotated.clone());
            }
        }
        if let (Some(hook), Some(scopes)) = (&self.on_scopes, &fresh.scopes) {
            hook(scopes);
        }
        *cached = Some(CachedToken {
            value: fresh.access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(fresh.expires_in),
        });
        self.license_allows()?;
        Ok(fresh.access_token)
    }

    async fn invalidate(&self) {
        *self.cached.lock().await = None;
    }
}

#[cfg(test)]
mod license_tests {
    use super::*;

    fn tokens(name: &str, gate: Option<bool>) -> AccountTokens {
        let mut config =
            OAuthClientConfig::google("456-own.apps.googleusercontent.com".into(), "s".into());
        config.name = name.into();
        // Nothing listens there: a refresh that gets past the gate fails
        // on the way to it, never with a license error.
        config.token_uri = "https://127.0.0.1:9/token".into();
        let secrets = Arc::new(MemoryStore::default());
        secrets.set(&refresh_token_key("sub"), "rt").unwrap();
        let t = AccountTokens::new(reqwest::Client::new(), config, secrets, "sub");
        match gate {
            Some(allowed) => t.with_license(Arc::new(move || allowed)),
            None => t,
        }
    }

    #[tokio::test]
    async fn the_paid_client_refreshes_only_while_the_license_allows() {
        let paid = super::super::paid::PAID_CLIENT;
        for gate in [None, Some(false)] {
            let err = tokens(paid, gate).access_token().await.unwrap_err();
            assert_eq!(err.kind(), "license", "gate {gate:?}");
        }
        let err = tokens(paid, Some(true)).access_token().await.unwrap_err();
        assert_ne!(err.kind(), "license");
    }

    #[tokio::test]
    async fn a_kept_paid_token_stops_as_soon_as_the_license_does() {
        let allowed = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let gate = allowed.clone();
        let t = tokens(super::super::paid::PAID_CLIENT, None).with_license(Arc::new(move || {
            gate.load(std::sync::atomic::Ordering::SeqCst)
        }));
        t.seed("kept".into(), 3600).await;
        assert_eq!(t.access_token().await.unwrap(), "kept");
        allowed.store(false, std::sync::atomic::Ordering::SeqCst);
        let err = t.access_token().await.unwrap_err();
        assert_eq!(err.kind(), "license");
    }

    #[tokio::test]
    async fn a_request_waiting_on_the_cache_asks_the_license_once_it_has_it() {
        let allowed = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let gate = allowed.clone();
        let t = Arc::new(
            tokens(super::super::paid::PAID_CLIENT, None).with_license(Arc::new(move || {
                gate.load(std::sync::atomic::Ordering::SeqCst)
            })),
        );
        t.seed("kept".into(), 3600).await;
        // Another request holds the cache (as during its refresh) while the
        // license stops.
        let held = t.cached.lock().await;
        let waiting = tokio::spawn({
            let t = t.clone();
            async move { t.access_token().await }
        });
        tokio::task::yield_now().await;
        allowed.store(false, std::sync::atomic::Ordering::SeqCst);
        drop(held);
        let err = waiting.await.unwrap().unwrap_err();
        assert_eq!(err.kind(), "license");
    }

    #[tokio::test]
    async fn other_clients_never_ask_the_license() {
        let err = tokens("default", None).access_token().await.unwrap_err();
        assert_ne!(err.kind(), "license");
        let asked = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = asked.clone();
        let t = tokens("default", None).with_license(Arc::new(move || {
            seen.store(true, std::sync::atomic::Ordering::SeqCst);
            false
        }));
        let err = t.access_token().await.unwrap_err();
        assert_ne!(err.kind(), "license");
        assert!(!asked.load(std::sync::atomic::Ordering::SeqCst));
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    /// Uninstalling with the app's data deletes the entries whose names end
    /// this way (`src-tauri/windows/installer.nsh`).
    #[test]
    fn saved_entries_are_named_as_the_uninstaller_looks_for_them() {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &refresh_token_key("123")).unwrap();
        let entry = entry
            .get_credential()
            .downcast_ref::<keyring::windows::WinCredential>()
            .unwrap();
        assert_eq!(
            entry.target_name,
            format!("google-refresh:123.{}", crate::brand::ID)
        );
    }
}
