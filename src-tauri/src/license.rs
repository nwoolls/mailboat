//! Keeps the paid option's license checked (`mail_core::license`): every
//! few minutes it looks whether a check with Polar is due (once a day, or an
//! hour after one that couldn't reach Polar), so a computer that slept
//! through a check makes it soon after waking. Started only in a build that has
//! the paid client and a Polar organization; without a license on this
//! computer it asks Polar nothing.

use std::sync::Arc;
use std::time::Duration;

use mail_core::auth::pinned;
use mail_core::auth::tokens::SecretStore;
use mail_core::db::Db;
use mail_core::license::{self, Endpoint};

pub fn watch(db: Arc<Db>, secrets: Arc<dyn SecretStore>) {
    let Some(endpoint) = Endpoint::built_in() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(5 * 60));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if !matches!(license::has_record(&db), Ok(true)) {
                continue;
            }
            // Built per look: none is needed without a license, and a
            // client that couldn't be made is tried again at the next one.
            let Ok(http) = pinned::client() else {
                continue;
            };
            let _ = license::check_if_due(&db, secrets.as_ref(), &http, &endpoint).await;
        }
    });
}

/// "Delete all data": gives up this device's place on the license if Polar
/// can be reached, then forgets the license either way. Without a license
/// on this computer (always, in a build without the paid option) it does
/// nothing, and doesn't touch the keychain.
pub async fn forget(db: &Db, secrets: &dyn SecretStore) -> mail_core::error::Result<()> {
    if !license::has_record(db)? {
        return Ok(());
    }
    if let (Some(endpoint), Ok(http)) = (Endpoint::built_in(), pinned::client()) {
        let _ = license::deactivate(db, secrets, &http, &endpoint).await;
    }
    license::forget(db, secrets)
}

/// Whether this device's license allows the paid client now (see
/// `mail_core::license::allows_paid_client`).
pub fn allows_paid_client(db: &Db) -> bool {
    license::allows_paid_client(db, Endpoint::built_in().as_ref())
}
