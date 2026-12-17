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

use super::Endpoint;
use crate::error::{CoreError, Result};
use crate::gmail::client::net_error;

/// Polar's 403 to an activation: every device the license allows is taken,
/// or the license is no longer active. Polar doesn't tell the two apart.
pub const CANT_USE_HERE: &str = "This license can't be used on this computer. It may already \
    be in use on as many computers as it allows, or it may no longer be active.";

/// Polar's 404 to an activation: it doesn't know the key.
pub const NOT_RECOGNIZED: &str =
    "This license key wasn't recognized. Check that it was copied in full.";

/// What Settings shows of a key Polar accepted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Granted {
    /// The key as Polar shows it, partly hidden.
    pub display_key: String,
    /// The email address the license was bought with, if Polar gave one.
    pub email: Option<String>,
    /// How many computers the license covers; none when it has no limit.
    pub device_limit: Option<i64>,
}

/// What Polar said about a key on this device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// The key is valid, and so is this device's activation.
    Granted(Granted),
    /// Polar doesn't accept the key or this device's activation any more.
    Refused,
}

/// A device that Polar has just counted against the license.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activated {
    pub activation_id: String,
    pub key: Granted,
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
/// key is no longer active or every device it allows is taken, and with 404
/// when it doesn't know the key.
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

/// The name Polar shows for this device in its customer portal, where the
/// person can remove a device: the kind of computer, nothing that names
/// the person or the machine.
pub fn device_label() -> &'static str {
    match std::env::consts::OS {
        "macos" => "Mac",
        "windows" => "Windows PC",
        _ => "Linux computer",
    }
}
