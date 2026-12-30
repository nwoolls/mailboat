//! The places this computer has taken on a license with the store. The keychain
//! entry lists each with its key, from the moment the store counts it. The one
//! that the license in the database names (`Record::activation_id`) is in use.
//! The others are to be given back: an activation the store then couldn't
//! say yes to, a license replaced or left while the store couldn't be reached.
//!
//! The entry is written before the database, and a place leaves it only once
//! the store has freed it, so a stop at any point leaves a place in use or one
//! to give back, never one the app has forgotten. The exception is a place
//! whose number never got here or couldn't be saved.

use serde::{Deserialize, Serialize};

use super::store::KEY_SECRET;
use super::Endpoint;
use crate::auth::tokens::SecretStore;
use crate::error::{CoreError, Result};

/// One place. No `Debug`, since it holds the key.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Place {
    /// The store it was taken with: its key is never sent to another.
    api: String,
    seller: String,
    pub activation_id: String,
    pub key: String,
}

impl Place {
    pub fn new(endpoint: &Endpoint, activation_id: &str, key: &str) -> Place {
        Place {
            api: endpoint.api.clone(),
            seller: endpoint.organization_id.clone(),
            activation_id: activation_id.into(),
            key: key.into(),
        }
    }

    pub fn belongs_to(&self, endpoint: &Endpoint) -> bool {
        self.api == endpoint.api && self.seller == endpoint.organization_id
    }
}

/// Every place on the list. An entry that can't be read as one is an error,
/// not an empty list: writing over it would forget its places.
pub(super) fn all(secrets: &dyn SecretStore) -> Result<Vec<Place>> {
    match secrets.get(KEY_SECRET)? {
        None => Ok(Vec::new()),
        // The parser's own message could quote the key.
        Some(saved) => serde_json::from_str(&saved)
            .map_err(|_| CoreError::Keychain("the saved license can't be read".into())),
    }
}

fn save(secrets: &dyn SecretStore, places: &[Place]) -> Result<()> {
    if places.is_empty() {
        return secrets.delete(KEY_SECRET);
    }
    let list = serde_json::to_string(places)
        .map_err(|_| CoreError::Keychain("the license can't be saved".into()))?;
    secrets.set(KEY_SECRET, &list)
}

pub(super) fn add(secrets: &dyn SecretStore, place: Place) -> Result<()> {
    let mut places = all(secrets)?;
    places.push(place);
    save(secrets, &places)
}

pub(super) fn remove(secrets: &dyn SecretStore, activation_id: &str) -> Result<()> {
    let mut places = all(secrets)?;
    places.retain(|p| p.activation_id != activation_id);
    save(secrets, &places)
}
