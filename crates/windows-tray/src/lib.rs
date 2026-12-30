//! Turns on Tauri's `tray-icon` feature for Windows, and holds no code.
//!
//! The app's own manifest can't name the feature, not even for Windows
//! only: Tauri's build tool looks for it in every system's dependencies, and
//! then wants a system library (appindicator) on Linux, where the app has no
//! such icon. It doesn't read this crate's manifest.

#[cfg(windows)]
use tauri as _;
