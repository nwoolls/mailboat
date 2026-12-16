//! Keeps the paid option's license checked (`mail_core::license`): every
//! hour it looks whether a check with Polar is due (once a day, or an hour
//! after one that couldn't reach Polar). Started only in a build that has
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
        let mut tick = tokio::time::interval(Duration::from_secs(60 * 60));
        loop {
            tick.tick().await;
            // Built per check: none is needed without a license, and a
            // client that couldn't be made is tried again next hour.
            let Ok(http) = pinned::client() else {
                continue;
            };
            let _ = license::check_if_due(&db, secrets.as_ref(), &http, &endpoint).await;
        }
    });
}

/// "Delete all data": gives up this device's place on the license if Polar
/// can be reached, then forgets the license either way.
pub async fn forget(db: &Db, secrets: &dyn SecretStore) -> mail_core::error::Result<()> {
    if let (Some(endpoint), Ok(http)) = (Endpoint::built_in(), pinned::client()) {
        let _ = license::deactivate(db, secrets, &http, &endpoint).await;
    }
    license::forget(db, secrets)
}
