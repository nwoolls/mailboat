//! The tests in this folder, built as one program: each file is a module
//! here. A program per file had to be linked against the whole app more than
//! thirty times, most of the Rust checks' time in CI.
//!
//! Run one file's tests with `cargo test -p mail-core --test all sync::`.
//!
//! Three files are programs of their own (`Cargo.toml`): `ai_live` and
//! `license_live`, run by hand, and `image_proxy`, which sets environment
//! variables for its whole process.

mod common;

mod actions;
mod ai;
mod attachments;
mod auth_tokens;
mod browser_fixtures;
mod calendar;
mod charsets;
mod compose;
mod contact_photos;
mod conversation_window;
mod demo;
mod email_events;
mod email_tasks;
mod erase;
mod find;
mod gmail_client;
mod gmail_settings;
mod import;
mod labels;
mod mcp;
mod mute;
mod notify_about;
mod nudges;
mod older;
mod reactions;
mod rules;
mod saved_searches;
mod search;
mod subscriptions;
mod sync;
mod two_accounts;
mod unsubscribe;

/// The files that are programs of their own.
const OWN_PROGRAM: [&str; 4] = ["ai_live", "all", "image_proxy", "license_live"];

/// Cargo no longer finds the files here by itself, so a file listed nowhere
/// would never be built or run.
#[test]
fn every_test_file_is_built() {
    let here = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let listed = include_str!("all.rs");
    let manifest = include_str!("../Cargo.toml");
    for entry in std::fs::read_dir(here.join("tests")).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_none_or(|e| e != "rs") {
            continue;
        }
        let name = path.file_stem().unwrap().to_str().unwrap();
        let built = if OWN_PROGRAM.contains(&name) {
            manifest.contains(&format!("path = \"tests/{name}.rs\""))
        } else {
            listed.lines().any(|l| l == format!("mod {name};"))
        };
        assert!(built, "tests/{name}.rs is in neither all.rs nor Cargo.toml");
    }
}
