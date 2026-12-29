//! App-wide state shared by commands: the database, the HTTP client, the
//! keychain, per-account Gmail clients and the sync supervisor.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mail_core::auth::tokens::ScopeHook;
use mail_core::auth::{AccountTokens, OAuthClientConfig, SecretStore};
use mail_core::db::{accounts, Db};
use mail_core::gmail::GmailClient;
use mail_core::model::MailView;
use mail_core::model::{Account, AccountId, AttachmentId};
use mail_core::reqwest;
use mail_core::sealed::{FileKey, OpenedCopies, Sealed};
use mail_core::sync::{OlderCursor, Supervisor};
use mail_core::todoist::Todoist;
use mail_core::Result;

/// The cache folder's encrypted attachments and images (`mail_core::sealed`).
/// The folders before they were encrypted, `attachments` and `images`, are
/// deleted at startup (`PLAIN_FOLDERS`).
pub const ATTACHMENTS_FOLDER: &str = "attachments-v2";
pub const IMAGES_FOLDER: &str = "images-v2";
pub const PLAIN_FOLDERS: [&str; 2] = ["attachments", "images"];
/// Decrypted copies for other apps to open, emptied at every start and quit.
pub const OPENED_FOLDER: &str = "opened";

/// At startup: deletes the cached attachments and images from before they
/// were encrypted, at every start while they're there (they're fetched
/// again, encrypted, when needed), except while a copy from before
/// encryption is open (`still_plain`), which still uses them. Returns
/// whether the plain images were deleted this time: the image index then
/// lists files that are gone, and is emptied (`mail::prefetch::clear`),
/// once. While they can't be deleted (a file locked on Windows), the index
/// and the encrypted images are left alone. The folder of
/// decrypted copies is emptied earlier, before the cache opens.
pub fn remove_plain_folders(cache: &std::path::Path, still_plain: bool) -> bool {
    if still_plain {
        return false;
    }
    let mut images_removed = false;
    for folder in PLAIN_FOLDERS {
        let removed = std::fs::remove_dir_all(cache.join(folder)).is_ok();
        images_removed |= removed && folder == PLAIN_FOLDERS[1];
    }
    images_removed
}

/// Folders the app uses, from Tauri's path resolver.
pub struct AppDirs {
    /// Holds the Google OAuth client file.
    pub config: PathBuf,
    /// The cached attachments and images live here (`ATTACHMENTS_FOLDER`,
    /// `IMAGES_FOLDER`), and the decrypted copies (`OPENED_FOLDER`).
    pub cache: PathBuf,
    pub downloads: Option<PathBuf>,
    /// The cached files' key, if the cache has one this run.
    pub files: Option<Arc<FileKey>>,
}

pub struct AppState {
    pub db: Arc<Db>,
    pub http: reqwest::Client,
    pub secrets: Arc<dyn SecretStore>,
    pub supervisor: Supervisor,
    pub config_dir: PathBuf,
    /// Downloaded attachments, one folder per account, encrypted.
    pub attachments: Sealed,
    /// Remote images downloaded when mail arrived (`mail::prefetch`),
    /// encrypted.
    pub images: Sealed,
    /// Decrypted copies of attachments and images for other apps to open.
    pub opened: OpenedCopies,
    /// The cache folder, for the plain folders from before encryption
    /// (`PLAIN_FOLDERS`), which Delete all data deletes too.
    pub cache_dir: PathBuf,
    /// Where "Save" puts attachments (the user's Downloads folder).
    pub downloads_dir: Option<PathBuf>,
    /// Where each attachment was last saved, for "Show in Finder".
    pub saved: Mutex<HashMap<AttachmentId, PathBuf>>,
    pub sync_log: Arc<crate::sync_log::SyncLog>,
    /// One Gmail client per account (see `gmail_for`).
    clients: Mutex<HashMap<AccountId, GmailClient>>,
    /// Only one browser sign-in at a time.
    pub sign_in: tokio::sync::Mutex<()>,
    /// Signalled by `account_add_cancel` to stop waiting for the browser.
    pub sign_in_cancel: tokio::sync::Notify,
    /// The person's Todoist, if they connected it (`crate::tasks`).
    pub todoist: Todoist,
    /// Signalled by `todoist_connect_cancel` to stop waiting for the browser.
    pub todoist_cancel: tokio::sync::Notify,
    /// How far "load older mail" has walked each account's views.
    older: Mutex<HashMap<(AccountId, String), OlderCursor>>,
    /// The Subscriptions view's fill-ins under way, per account.
    pub fills: Mutex<HashMap<AccountId, mail_core::subscriptions::FillProgress>>,
    /// Imports running now (`crate::import`).
    pub imports: Mutex<crate::import::Imports>,
    /// Held while an account is turned on or off, or signs in (which turns it
    /// on), so its sync ends up as the last of them left it.
    pub switching: tokio::sync::Mutex<()>,
    /// Tells the window an account changed (e.g. the permissions its
    /// sign-in carries), so it re-reads the account list.
    accounts_changed: Arc<dyn Fn() + Send + Sync>,
    /// Demo mode's made-up Google, which every account talks to instead.
    pub demo: Option<mail_core::demo::FakeGoogle>,
    /// Demo mode with a sign-out to see: the second account's sign-in
    /// ends this long after its client is made, and "Sign in again" renews it.
    pub demo_sign_out: Option<Duration>,
    pub demo_sessions: Mutex<HashMap<AccountId, Arc<mail_core::demo::DemoSession>>>,
    /// Demo mode started like a first launch (`DEMO_PAID=first-run`): no
    /// accounts at first, and each sign-in adds the next demo account.
    pub demo_first_run: bool,
    /// Demo mode's stand-in for Polar, which asks nothing of anyone
    /// (`crate::license::DemoLicense`).
    pub demo_license: Option<Arc<crate::license::DemoLicense>>,
    /// Demo mode as a copy whose paid client Google no longer accepts
    /// (`DEMO_PAID=update`).
    pub demo_client_retired: bool,
}

impl AppState {
    pub fn new(
        db: Arc<Db>,
        http: reqwest::Client,
        secrets: Arc<dyn SecretStore>,
        supervisor: Supervisor,
        dirs: AppDirs,
        sync_log: Arc<crate::sync_log::SyncLog>,
        accounts_changed: Arc<dyn Fn() + Send + Sync>,
    ) -> Self {
        Self {
            todoist: Todoist::new(http.clone(), secrets.clone()),
            todoist_cancel: tokio::sync::Notify::new(),
            db,
            http,
            secrets,
            supervisor,
            config_dir: dirs.config,
            attachments: Sealed::new(dirs.cache.join(ATTACHMENTS_FOLDER), dirs.files.clone()),
            images: Sealed::new(dirs.cache.join(IMAGES_FOLDER), dirs.files),
            opened: OpenedCopies::new(dirs.cache.join(OPENED_FOLDER)),
            cache_dir: dirs.cache.clone(),
            downloads_dir: dirs.downloads,
            saved: Mutex::new(HashMap::new()),
            sync_log,
            clients: Mutex::new(HashMap::new()),
            sign_in: tokio::sync::Mutex::new(()),
            sign_in_cancel: tokio::sync::Notify::new(),
            older: Mutex::new(HashMap::new()),
            fills: Mutex::new(HashMap::new()),
            imports: Mutex::new(Default::default()),
            switching: tokio::sync::Mutex::new(()),
            accounts_changed,
            demo: None,
            demo_sign_out: None,
            demo_sessions: Mutex::default(),
            demo_first_run: false,
            demo_license: None,
            demo_client_retired: false,
        }
    }

    /// Every account talks to this made-up Google (demo mode).
    pub fn with_demo(mut self, google: mail_core::demo::FakeGoogle) -> Self {
        self.demo = Some(google);
        self
    }

    /// Records the permissions each new access token carries, so features
    /// that need a newer one know whether the account must sign in again.
    pub fn scope_hook(&self, account: AccountId) -> ScopeHook {
        let db = self.db.clone();
        let notify = self.accounts_changed.clone();
        Arc::new(move |scopes: &[String]| {
            let changed = accounts::set_granted_scopes(&db.conn(), account, scopes);
            if changed.unwrap_or(false) {
                notify();
            }
        })
    }

    /// Loaded fresh each time so a newly saved client file is picked up
    /// without restarting.
    pub fn oauth_config(&self) -> Result<OAuthClientConfig> {
        OAuthClientConfig::load(&self.config_dir)
    }

    /// The Gmail client acting as this account: its own token, never
    /// another's. One client per account is shared by sync and commands so
    /// they draw from the same quota budget and access-token cache.
    ///
    /// Everything asked of Google for an account comes through here. For one
    /// that's off (Settings → Accounts) no client is made, and one handed out
    /// before refuses each new request (`keep_client`).
    pub fn gmail_for(&self, account: AccountId) -> Result<GmailClient> {
        let cached = self.clients.lock().unwrap().get(&account).cloned();
        if let Some(client) = cached {
            return Ok(client);
        }
        accounts::check_active(&self.db.conn(), account)?;
        self.new_client(account)
    }

    fn new_client(&self, account: AccountId) -> Result<GmailClient> {
        if let Some(google) = &self.demo {
            let all = accounts::list(&self.db.conn())?;
            if self.demo_client_retired {
                let client = mail_core::demo::client_retired(self.http.clone(), google);
                return Ok(self.keep_client(account, client));
            }
            let email = accounts::get(&self.db.conn(), account)?.email;
            // An account waiting to sign in after switching route is
            // signed out from the start, as a real one's tokens refuse.
            let moving = all.iter().any(|a| a.id == account && a.moving);
            let session = if moving {
                Some(Arc::new(mail_core::demo::DemoSession::ending_in(
                    std::time::Duration::ZERO,
                )))
            } else {
                self.demo_sign_out
                    .filter(|_| all.get(1).is_some_and(|a| a.id == account))
                    .map(|after| Arc::new(mail_core::demo::DemoSession::ending_in(after)))
            };
            if let Some(s) = &session {
                self.demo_sessions
                    .lock()
                    .unwrap()
                    .insert(account, s.clone());
            }
            // On the paid route, it stops without the demo's license.
            let paid = all
                .iter()
                .any(|a| a.id == account && a.oauth_client == mail_core::auth::paid::PAID_CLIENT);
            let license = self.demo_license.clone().filter(|_| paid).map(
                |demo| -> mail_core::auth::tokens::LicenseGate {
                    Arc::new(move || demo.allows_paid_client())
                },
            );
            let client = mail_core::demo::client_with_license(
                self.http.clone(),
                google,
                &email,
                session,
                license,
            );
            return Ok(self.keep_client(account, client));
        }
        let sub = accounts::google_sub(&self.db.conn(), account)?;
        let found = accounts::get(&self.db.conn(), account)?;
        let tokens = Arc::new(
            AccountTokens::new(
                self.http.clone(),
                self.oauth_config_for(&found.oauth_client)?,
                self.secrets.clone(),
                &sub,
            )
            .with_scope_hook(self.scope_hook(account))
            .with_license(self.license_gate())
            .moving(found.moving),
        );
        Ok(self.set_tokens(account, tokens))
    }

    /// The OAuth client an account signed in with: the paid client, built
    /// into official builds, or the free route's.
    pub fn oauth_config_for(&self, client: &str) -> Result<OAuthClientConfig> {
        if client == mail_core::auth::paid::PAID_CLIENT {
            return mail_core::auth::paid::client().ok_or_else(|| {
                mail_core::error::CoreError::Config(
                    "This copy of the app doesn't include the paid option, so this account \
                     can't sync here."
                        .into(),
                )
            });
        }
        self.oauth_config()
    }

    /// Whether this device's license allows the paid client now, asked
    /// each time a paid account's token is used.
    pub fn license_gate(&self) -> mail_core::auth::tokens::LicenseGate {
        let db = self.db.clone();
        Arc::new(move || crate::license::allows_paid_client(&db))
    }

    /// Once the license starts or stops allowing the paid client: each paid
    /// account tries a pass at once, so it syncs, or stops on the license and
    /// reads as paused, now rather than at its next pass. (Every use of a
    /// paid token asks the license, so its requests never wait for this.)
    pub fn sync_paid_accounts(&self) {
        let all = accounts::list(&self.db.conn()).unwrap_or_default();
        let paid: Vec<AccountId> = all
            .into_iter()
            .filter(|a| a.oauth_client == mail_core::auth::paid::PAID_CLIENT)
            .map(|a| a.id)
            .collect();
        if !paid.is_empty() {
            self.supervisor.sync_now(Some(&paid));
        }
    }

    /// Installs fresh credentials for an account (after signing in).
    pub fn set_tokens(&self, account: AccountId, tokens: Arc<AccountTokens>) -> GmailClient {
        self.keep_client(account, GmailClient::new(self.http.clone(), tokens))
    }

    fn keep_client(&self, account: AccountId, client: GmailClient) -> GmailClient {
        let log = self.sync_log.clone();
        let db = self.db.clone();
        let client = client
            .with_logger(Arc::new(move |line: &str| log.write(account, line)))
            // Read from the database, so another copy of the app that turned
            // the account off counts too.
            .with_gate(Arc::new(move || {
                accounts::check_active(&db.conn(), account)
            }));
        self.clients.lock().unwrap().insert(account, client.clone());
        client
    }

    /// Tells the window the accounts changed.
    pub fn notify_accounts_changed(&self) {
        (self.accounts_changed)();
    }

    /// After switching route: every account's cached client is dropped at
    /// once, with its access token (so nothing hands out an old client
    /// from here on; a request already holding one refreshes with the old
    /// client's own saved sign-in, as before the switch, and never writes
    /// over a newer one), then each worker is stopped and waited for
    /// (nothing it was doing can report after this), then every account
    /// starts again with a client made from what the database says now,
    /// refusing requests while it waits to sign in.
    pub async fn restart_moving_accounts(&self) -> Result<()> {
        let ids: Vec<AccountId> = accounts::list(&self.db.conn())?
            .iter()
            .map(|a| a.id)
            .collect();
        let old: Vec<GmailClient> = {
            let mut map = self.clients.lock().unwrap();
            ids.iter().filter_map(|id| map.remove(id)).collect()
        };
        for client in old {
            client.forget_access_token().await;
        }
        for &id in &ids {
            self.supervisor.stop_and_wait(id).await;
        }
        for &id in &ids {
            if let Err(e) = self.start_sync(id) {
                eprintln!(
                    "could not restart sync for account {}: {}",
                    id.0,
                    e.for_log()
                );
            }
        }
        Ok(())
    }

    /// Drops an account's Gmail client, so the next one is made from what
    /// the database says now.
    pub fn forget_client(&self, account: AccountId) {
        self.clients.lock().unwrap().remove(&account);
    }

    pub fn forget_account(&self, account: AccountId) {
        self.clients.lock().unwrap().remove(&account);
        self.older.lock().unwrap().retain(|(a, _), _| *a != account);
        // Its downloaded attachments go too (saved copies in Downloads stay).
        let dir = mail_core::attachments::account_dir(&self.attachments.dir, account);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Takes an account's "load older" cursor for a view (a fresh one if
    /// none yet); hand it back with `put_older_cursor` when done.
    pub fn take_older_cursor(&self, account: AccountId, view: &MailView) -> OlderCursor {
        self.older
            .lock()
            .unwrap()
            .remove(&(account, format!("{view:?}")))
            .unwrap_or_default()
    }

    pub fn put_older_cursor(&self, account: AccountId, view: &MailView, cursor: OlderCursor) {
        self.older
            .lock()
            .unwrap()
            .insert((account, format!("{view:?}")), cursor);
    }

    /// Turns an account on or off, and starts or stops its sync. Off: any
    /// import into it pauses, and requests already on their way finish.
    pub async fn set_account_active(&self, id: AccountId, on: bool) -> Result<Account> {
        let _switching = self.switching.lock().await;
        let account = accounts::set_active(&self.db.conn(), id, on)?;
        if on {
            // It's on either way; as at startup, one that can't sync says so.
            if let Err(e) = self.start_sync(id) {
                self.sync_log
                    .write(id, &format!("could not start sync: {}", e.for_log()));
            }
        } else {
            self.turn_off(id).await;
        }
        Ok(account)
    }

    /// Follows what another copy of the app did to the switches: `off` holds
    /// the accounts seen off so far.
    pub async fn follow_switches(&self, off: &mut HashSet<AccountId>) {
        let _switching = self.switching.lock().await;
        let all = accounts::list(&self.db.conn()).unwrap_or_default();
        for account in all {
            if !account.active {
                if off.insert(account.id) {
                    self.turn_off(account.id).await;
                }
            } else if off.remove(&account.id) && !self.supervisor.is_running(account.id) {
                let _ = self.start_sync(account.id);
            }
        }
    }

    /// Ends the sync and any import of an account that's off.
    async fn turn_off(&self, account: AccountId) {
        self.forget_client(account);
        self.supervisor.stop_and_wait(account).await;
        let _closing = crate::import::end_tasks(self, Some(account)).await;
    }

    /// Resumes syncing every account in use at startup. One that can't
    /// start (e.g. missing OAuth client file) doesn't stop the others.
    pub fn resume_all_accounts(&self) -> Result<()> {
        // Read the list into a variable first: a DB lock taken inside a
        // `for` header would be held for the whole loop, and starting sync
        // needs the same lock (that deadlock froze the app at launch).
        let all = accounts::list(&self.db.conn())?;
        for account in all {
            if let Err(e) = self.start_sync(account.id) {
                eprintln!(
                    "could not start sync for account {}: {}",
                    account.id.0,
                    e.for_log()
                );
            }
        }
        Ok(())
    }

    /// Nothing for an account that's off (Settings → Accounts).
    pub fn start_sync(&self, account: AccountId) -> Result<()> {
        let on = accounts::get(&self.db.conn(), account)?.active;
        if !on {
            return Ok(());
        }
        self.supervisor.start(account, self.gmail_for(account)?);
        // Turned off meanwhile: whichever comes last stops it.
        let on = accounts::get(&self.db.conn(), account)?.active;
        if !on {
            self.supervisor.stop(account);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_core::auth::MemoryStore;
    use mail_core::model::{AccountId, AccountSyncState};
    use mail_core::sync::{SyncConfig, SyncEvents, SyncProgress, WorkerTiming};
    use std::time::Duration;

    /// The plain folders go, but the encrypted folders stay; with an older
    /// copy open, its plain folders stay too.
    #[test]
    fn startup_deletes_the_plain_folders_and_keeps_the_encrypted_ones() {
        let cache = std::env::temp_dir().join(format!("tidy-test-{}", std::process::id()));
        let fill = || {
            for folder in [ATTACHMENTS_FOLDER, IMAGES_FOLDER, "attachments", "images"] {
                std::fs::create_dir_all(cache.join(folder).join("1")).unwrap();
                std::fs::write(cache.join(folder).join("1").join("2"), b"x").unwrap();
            }
        };
        fill();
        assert!(!remove_plain_folders(&cache, true));
        assert!(cache.join("attachments").exists() && cache.join("images").exists());
        assert!(
            remove_plain_folders(&cache, false),
            "the plain images were there"
        );
        assert!(!cache.join("attachments").exists() && !cache.join("images").exists());
        assert!(cache.join(ATTACHMENTS_FOLDER).join("1").join("2").exists());
        assert!(cache.join(IMAGES_FOLDER).join("1").join("2").exists());
        assert!(
            !remove_plain_folders(&cache, false),
            "gone: nothing to forget"
        );
        let _ = std::fs::remove_dir_all(&cache);
    }

    /// Review: plain images that can't be deleted (a file locked on
    /// Windows; a folder without write access here) don't count as gone, so
    /// the image index and the encrypted images aren't emptied at every
    /// start while they're there.
    #[cfg(unix)]
    #[test]
    fn plain_images_that_cant_be_deleted_dont_count_as_gone() {
        use std::os::unix::fs::PermissionsExt;
        let cache = std::env::temp_dir().join(format!("tidy-locked-{}", std::process::id()));
        let inner = cache.join("images").join("1");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::write(inner.join("2"), b"x").unwrap();
        std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o500)).unwrap();
        // Root ignores the folder's permissions (`scripts/linux.sh` runs
        // the tests as root in Docker): nothing here can be made
        // undeletable, so there's nothing to check.
        if std::fs::write(inner.join("probe"), b"").is_ok() {
            std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o700)).unwrap();
            let _ = std::fs::remove_dir_all(&cache);
            return;
        }
        assert!(!remove_plain_folders(&cache, false));
        std::fs::set_permissions(&inner, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(
            remove_plain_folders(&cache, false),
            "deleted once it can be"
        );
        let _ = std::fs::remove_dir_all(&cache);
    }

    struct NoEvents;
    impl SyncEvents for NoEvents {
        fn status(&self, _: AccountSyncState) {}
        fn progress(&self, _: SyncProgress) {}
        fn mail_changed(&self, _: AccountId) {}
    }

    /// Two accounts, "a" and "b", and no OAuth client file.
    fn two_accounts(runtime: &tokio::runtime::Runtime) -> AppState {
        let db = Arc::new(Db::open_in_memory().unwrap());
        for sub in ["a", "b"] {
            accounts::upsert(
                &db.conn(),
                &accounts::NewAccount {
                    google_sub: sub,
                    email: &format!("{sub}@x.example"),
                    display_name: None,
                    avatar_url: None,
                    oauth_client: "default",
                },
            )
            .unwrap();
        }
        let supervisor = Supervisor::new(
            runtime.handle().clone(),
            db.clone(),
            Arc::new(NoEvents),
            SyncConfig::default(),
            WorkerTiming::default(),
        );
        let config_dir = std::env::temp_dir().join("desktop-test-no-oauth-client");
        let log = Arc::new(crate::sync_log::SyncLog::open(
            &std::env::temp_dir().join("desktop-test-logs"),
        ));
        AppState::new(
            db,
            reqwest::Client::new(),
            Arc::new(MemoryStore::default()),
            supervisor,
            AppDirs {
                config: config_dir,
                cache: std::env::temp_dir().join("desktop-test-cache"),
                downloads: None,
                files: None,
            },
            log,
            Arc::new(|| {}),
        )
    }

    /// Settings → Accounts → Use this account: an account that's off gets no
    /// client, not even the one it had, and no sync.
    #[test]
    fn an_account_that_is_off_reaches_google_with_nothing() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let state = two_accounts(&runtime);
        let ids: Vec<AccountId> = accounts::list(&state.db.conn())
            .unwrap()
            .iter()
            .map(|a| a.id)
            .collect();
        let client = || {
            // Refuses by itself, so the test never reaches the network.
            let config = OAuthClientConfig {
                name: "default".into(),
                client_id: "made-up".into(),
                client_secret: String::new(),
                auth_uri: String::new(),
                token_uri: String::new(),
                userinfo_uri: String::new(),
                project_id: None,
            };
            let tokens =
                AccountTokens::new(state.http.clone(), config, state.secrets.clone(), "none");
            GmailClient::new(state.http.clone(), Arc::new(tokens.moving(true)))
        };
        for &id in &ids {
            state.keep_client(id, client());
            state.start_sync(id).unwrap();
        }
        let refusal = |gmail: &GmailClient| {
            let asked = runtime.block_on(gmail.profile());
            asked.unwrap_err().to_string()
        };
        let held = state.gmail_for(ids[1]).unwrap();
        assert!(!refusal(&held).contains("off in Settings"));

        runtime
            .block_on(state.set_account_active(ids[1], false))
            .unwrap();
        assert!(state.gmail_for(ids[1]).is_err());
        // One handed out before, too.
        assert!(refusal(&held).contains("off in Settings"));
        state.start_sync(ids[1]).unwrap();
        assert!(!state.supervisor.is_running(ids[1]));
        assert!(state.gmail_for(ids[0]).is_ok());
        assert!(state.supervisor.is_running(ids[0]));

        // Back on, it syncs again.
        state.keep_client(ids[1], client());
        runtime
            .block_on(state.set_account_active(ids[1], true))
            .unwrap();
        assert!(state.supervisor.is_running(ids[1]));

        // The same when another copy of the app turns it off and on, which
        // only shows in the database.
        let mut off = HashSet::new();
        accounts::set_active(&state.db.conn(), ids[1], false).unwrap();
        runtime.block_on(state.follow_switches(&mut off));
        assert!(!state.supervisor.is_running(ids[1]));
        state.keep_client(ids[1], client());
        accounts::set_active(&state.db.conn(), ids[1], true).unwrap();
        runtime.block_on(state.follow_switches(&mut off));
        assert!(state.supervisor.is_running(ids[1]));
    }

    /// Regression: startup froze (self-deadlock on the DB lock) as soon as
    /// one account was connected.
    #[test]
    fn resuming_accounts_at_startup_does_not_deadlock() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let state = two_accounts(&runtime);
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let result = state.resume_all_accounts();
            let _ = done_tx.send(result.is_ok());
        });
        let finished = done_rx.recv_timeout(Duration::from_secs(5));
        assert_eq!(finished, Ok(true), "resume_all_accounts hung or failed");
    }
}
