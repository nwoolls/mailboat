//! How every window of the app is made: the main one, and each
//! conversation's own (`conversation_windows`). One builder, so they show
//! mail under the same rules: where the page may go (`navigation`), links
//! that open in the browser, and storage that's thrown away outside the
//! normal mode.

use tauri::utils::config::WindowConfig;
use tauri::{AppHandle, Manager, WebviewWindowBuilder, Wry};

use crate::mode::Mode;
use crate::navigation;

/// The main window's name in the config file.
pub const MAIN: &str = "main";

/// A window made as the main one is in the config file (where it isn't
/// created by itself, so it opens after the state its first requests need),
/// with what `change` gives it. Outside the normal mode its web storage
/// (saved settings, recent searches) is its own and gone when it closes.
pub fn builder(
    app: &AppHandle,
    change: impl FnOnce(&mut WindowConfig),
) -> tauri::Result<WebviewWindowBuilder<'_, Wry, AppHandle>> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    change(&mut config);
    // The dev server, in development only (`navigation::allowed`).
    let dev_url = if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    };
    let normal = app.state::<Mode>().is_normal();
    Ok(WebviewWindowBuilder::from_config(app, &config)?
        .incognito(!normal)
        .on_navigation(move |url| navigation::allowed(url, dev_url.as_ref()))
        // A link in the What's new page (`target="_blank"`) opens in the
        // browser. No window is ever opened for it.
        .on_new_window(|url, _features| {
            if navigation::open_in_browser(&url) {
                if let Err(e) = open::that_detached(url.as_str()) {
                    // Only the kind: the launcher's message names the link.
                    eprintln!("could not open a link ({:?})", e.kind());
                }
            }
            tauri::webview::NewWindowResponse::Deny
        }))
}
