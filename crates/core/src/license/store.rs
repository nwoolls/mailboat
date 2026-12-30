//! The store that sells the subscription, as the rest of the app sees it.
//! One store is built in: the module re-exported below. Everything
//! specific to it (its requests, its name, how its keys look, what the build
//! says about it) is in that module, so another store means another module
//! with these items. What else changes with the store is listed in
//! docs/PAID.md → Changing the store.

pub use super::freemius::{
    activate, deactivate, looks_like_key, validate, API, BUILD, KEY_SECRET, NAME,
};

/// What a build is told about the store; each is none when it wasn't set.
pub struct Build {
    /// Which of the store's sellers this is.
    pub seller: Option<&'static str>,
    /// Where the trial starts.
    pub checkout: Option<&'static str>,
    /// Where people find their key, change their plan and remove computers.
    pub portal: Option<&'static str>,
    /// In US dollars: `3` or `3.50`.
    pub monthly_price: Option<&'static str>,
    pub yearly_price: Option<&'static str>,
}

/// The key can't be activated here: every device the license allows is
/// taken, or the license is no longer active.
pub const CANT_USE_HERE: &str = "This license can't be used on this computer. It may already \
    be in use on as many computers as it allows, or it may no longer be active.";

/// The store doesn't know the key.
pub const NOT_RECOGNIZED: &str =
    "This license key wasn't recognized. Check that it was copied in full.";

/// What Settings shows of a key the store accepted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Granted {
    /// The key as the store shows it, partly hidden.
    pub display_key: String,
    /// The email address the license was bought with, if the store gave one.
    pub email: Option<String>,
    /// How many computers the license covers; none when it has no limit.
    pub device_limit: Option<i64>,
}

/// What the store said about a key on this device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// The key is valid, and so is this device's activation.
    Granted(Granted),
    /// The store doesn't accept the key or this device's activation any more.
    Refused,
}

/// A device that the store has just counted against the license.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Activated {
    pub activation_id: String,
    pub key: Granted,
    /// Whether the store then said the license is good. When it couldn't be
    /// asked, nor told to give the place back, the activation still counts
    /// there.
    pub confirmed: bool,
}

/// The name the store shows for this device in its customer portal, where the
/// person can remove a device: the kind of computer, nothing that names
/// the person or the machine.
pub fn device_label() -> &'static str {
    match std::env::consts::OS {
        "macos" => "Mac",
        "windows" => "Windows PC",
        _ => "Linux computer",
    }
}
