//! The app core: everything that is not UI or Tauri glue.
//!
//! The Tauri crate (`src-tauri`) is a thin layer over this one: it registers
//! commands, forwards events to the window and owns OS integration.

pub mod actions;
pub mod ai;
pub mod attachments;
pub mod auth;
pub mod brand;
pub mod calendar;
pub mod compose;
pub mod contact_photos;
pub mod conversation_window;
pub mod dates;
pub mod db;
pub mod demo;
pub mod email_events;
pub mod email_tasks;
pub mod error;
pub mod gmail;
#[cfg(test)]
mod held;
pub mod import;
pub mod labels;
pub mod license;
pub mod mail;
pub mod mcp;
pub mod model;
pub mod mute;
pub mod notices;
pub mod nudges;
pub mod owner_only;
/// Checks for the readers of untrusted text other than HTML: for the property
/// tests and the fuzz targets in `fuzz/` (the `fuzzing` feature). Not in the app.
#[cfg(any(test, feature = "fuzzing"))]
pub mod parse_check;
pub mod relaunch;
#[cfg(unix)]
pub mod rpm;
pub mod rules;
pub mod saved_searches;
pub mod sealed;
pub mod settings;
pub mod smtp;
pub mod subscriptions;
pub mod sync;
pub mod templates;
pub mod todoist;
pub mod unsubscribe;
pub mod vacation;
pub mod whats_new;

pub use error::{CoreError, Result};
pub use reqwest;
