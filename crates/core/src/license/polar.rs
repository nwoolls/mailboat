//! Polar's public license-key API (`/v1/customer-portal/license-keys/…`):
//! no account or token of ours, only the license key and the store's
//! organization ID. Polar answers a key it accepts with 200 and one it
//! doesn't (revoked, disabled, expired, an ended subscription, or this
//! device's activation removed) with 404, so the app needs no other state.
//!
//! What Polar receives: the license key, the organization ID, the device's
//! label (`device_label`) and, after activating, the activation's ID. Nothing
//! about the person's mail or Google accounts. Of Polar's answer the app
//! keeps only the key as Polar shows it, the email address the license was
//! bought with, and how many computers it covers, for Settings.
//!
//! Requests go through `auth::pinned`, so a certificate authority added to
//! the computer can't answer in Polar's place. Errors never carry the key.

use serde::Deserialize;

use super::store::{Activated, Answer, Build, Granted, CANT_USE_HERE, NOT_RECOGNIZED};
use super::Endpoint;
use crate::auth::pinned::net_error;
use crate::error::{CoreError, Result};

/// The store's name, as the screens show it.
pub const NAME: &str = "Polar";

/// The keychain entry that holds the license key.
pub const KEY_SECRET: &str = "polar-license-key";

/// Polar's production API, used unless the build names another (its
/// sandbox, `https://sandbox-api.polar.sh`).
pub const API: &str = "https://api.polar.sh";

/// What this build was given about the store (docs/DEVELOPMENT.md): its
/// organization in Polar, one of its checkout links, its customer portal,
/// and its prices.
pub const BUILD: Build = Build {
    api: option_env!("PAID_POLAR_API"),
    organization: option_env!("PAID_POLAR_ORGANIZATION"),
    checkout: option_env!("PAID_POLAR_CHECKOUT"),
    portal: option_env!("PAID_POLAR_PORTAL"),
    monthly_price: option_env!("PAID_POLAR_MONTHLY_PRICE"),
    yearly_price: option_env!("PAID_POLAR_YEARLY_PRICE"),
};

/// Whether `word` is shaped like Polar's own keys: a UUID, alone or after a
/// prefix and a hyphen.
pub fn looks_like_key(word: &str) -> bool {
    const UUID: usize = 36;
    let Some(start) = word.len().checked_sub(UUID) else {
        return false;
    };
    let Some(uuid) = word.get(start..) else {
        return false;
    };
    let shaped = uuid.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && uuid.chars().all(|c| c == '-' || c.is_ascii_hexdigit());
    let prefix_ok = start == 0 || (start > 1 && word[..start].ends_with('-'));
    shaped && prefix_ok
}

/// The parts of Polar's license key the app reads; the rest of the
/// answer is dropped unread.
#[derive(Deserialize)]
struct Validated {
    display_key: String,
    #[serde(default)]
    limit_activations: Option<i64>,
    #[serde(default)]
    customer: Option<Customer>,
}

#[derive(Deserialize)]
struct Customer {
    #[serde(default)]
    email: Option<String>,
}

impl From<Validated> for Granted {
    fn from(v: Validated) -> Self {
        Granted {
            display_key: v.display_key,
            email: v
                .customer
                .and_then(|c| c.email)
                .map(|e| e.trim().to_string())
                .filter(|e| !e.is_empty()),
            device_limit: v.limit_activations.filter(|n| *n > 0),
        }
    }
}

#[derive(Deserialize)]
struct Activation {
    id: String,
    license_key: Validated,
}

fn url(endpoint: &Endpoint, action: &str) -> String {
    format!(
        "{}/v1/customer-portal/license-keys/{action}",
        endpoint.api.trim_end_matches('/')
    )
}

fn unexpected(status: u16) -> CoreError {
    CoreError::Api {
        status,
        message: "Polar didn't answer as expected".into(),
    }
}

/// Asks Polar whether `key` is still valid on this device.
pub async fn validate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    activation_id: &str,
) -> Result<Answer> {
    let response = http
        .post(url(endpoint, "validate"))
        .json(&serde_json::json!({
            "key": key,
            "organization_id": endpoint.organization_id,
            "activation_id": activation_id,
        }))
        .send()
        .await
        .map_err(net_error)?;
    match response.status().as_u16() {
        200 => {
            let body: Validated = response.json().await.map_err(|_| unexpected(200))?;
            Ok(Answer::Granted(body.into()))
        }
        404 => Ok(Answer::Refused),
        status => Err(unexpected(status)),
    }
}

/// Counts this device against the license. Polar refuses with 403 when the
/// key is no longer active or every device it allows is taken (it doesn't
/// tell the two apart), and with 404 when it doesn't know the key.
pub async fn activate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    label: &str,
) -> Result<Activated> {
    let response = http
        .post(url(endpoint, "activate"))
        .json(&serde_json::json!({
            "key": key,
            "organization_id": endpoint.organization_id,
            "label": label,
        }))
        .send()
        .await
        .map_err(net_error)?;
    match response.status().as_u16() {
        200 => {
            let body: Activation = response.json().await.map_err(|_| unexpected(200))?;
            Ok(Activated {
                activation_id: body.id,
                key: body.license_key.into(),
            })
        }
        403 => Err(CoreError::License(CANT_USE_HERE.into())),
        404 => Err(CoreError::License(NOT_RECOGNIZED.into())),
        status => Err(unexpected(status)),
    }
}

/// Frees this device's place on the license. An activation Polar no longer
/// knows (removed in its customer portal) counts as freed.
pub async fn deactivate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    activation_id: &str,
) -> Result<()> {
    let response = http
        .post(url(endpoint, "deactivate"))
        .json(&serde_json::json!({
            "key": key,
            "organization_id": endpoint.organization_id,
            "activation_id": activation_id,
        }))
        .send()
        .await
        .map_err(net_error)?;
    match response.status().as_u16() {
        204 | 404 => Ok(()),
        status => Err(unexpected(status)),
    }
}
