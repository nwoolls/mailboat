//! The window never leaves the app.
//!
//! A file dropped where nothing in the page takes it was opened by the web
//! view in place of the app, filling the window with no way back but
//! quitting (owner, 2026-11-19: a PDF dropped on a reply's signature, which
//! is shown in a frame of its own). During a file drag the frames now let
//! the drop through to the page (`useIgnoreStrayDrops` in `Shell`), and
//! this refuses, at the web view, a navigation to a file or a page that
//! isn't one of the app's own. Links in mail go to the app's `email-link:`
//! address, whose handler opens them in the browser (`mail::links`).

use tauri::Url;

/// Whether the window (or a frame in it) may go to `url`: the app's own
/// pages (`tauri://localhost` on the Mac, `http(s)://tauri.localhost` on
/// Windows, the dev server in development), the frames mail is shown in
/// (`about:srcdoc`, `about:blank`), and a link clicked in an email, which
/// goes to the app's `email-link:` address (`email-link://localhost`, or
/// `http://email-link.localhost` on Windows), and the What's new pages on
/// the app's website, which its sheet shows in a frame (`whats_new_page`).
/// On the Mac this is asked for frames' navigations too, so a link's click
/// comes through here; on Windows only for the window's own.
///
/// It can't tell a frame from the window, so a What's new page is allowed
/// for both; the window itself never goes there (its frame has no
/// `allow-top-navigation`, and the app's own code never navigates it).
pub fn allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    use mail_core::mail::links;
    match url.scheme() {
        "about" => true,
        "tauri" => url.host_str() == Some("localhost"),
        s if s == links::SCHEME => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str()
                .is_some_and(|h| h == "tauri.localhost" || links::is_link_host(h))
                || dev_url.is_some_and(|dev| dev.origin() == url.origin())
                || is_whats_new_page(url)
        }
        _ => false,
    }
}

/// A page under `<website>/whats-new/`, over HTTPS on the website's own
/// host and port.
fn is_whats_new_page(url: &Url) -> bool {
    let Ok(site) = Url::parse(mail_core::brand::WEBSITE) else {
        return false;
    };
    url.scheme() == "https"
        && url.origin() == site.origin()
        && url.path().starts_with("/whats-new/")
}

/// What to do when a page asks for a new window: a link with
/// `target="_blank"` in a What's new page (the only frame allowed popups).
/// A web address opens in the browser; the app never opens a window of
/// its own for it.
pub fn open_in_browser(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn the_apps_own_pages_and_mail_frames_are_allowed() {
        assert!(allowed(&url("tauri://localhost/"), None));
        assert!(allowed(&url("tauri://localhost/index.html#x"), None));
        assert!(allowed(&url("http://tauri.localhost/"), None));
        assert!(allowed(&url("https://tauri.localhost/"), None));
        assert!(allowed(&url("about:srcdoc"), None));
        assert!(allowed(&url("about:blank"), None));
    }

    /// The address the sanitizer gives a link in an email, on this
    /// computer and on Windows.
    #[test]
    fn a_link_clicked_in_an_email_is_allowed() {
        let link = mail_core::mail::links::link_base();
        assert!(allowed(
            &url(&format!("{link}?u=https%3A%2F%2Fexample.com%2F")),
            None
        ));
        assert!(allowed(
            &url("email-link://localhost/open?u=mailto%3Aa%40x.example"),
            None
        ));
        assert!(allowed(
            &url("http://email-link.localhost/open?u=https%3A%2F%2Fexample.com"),
            None
        ));
        assert!(!allowed(&url("email-link://example.com/open"), None));
    }

    #[test]
    fn the_whats_new_pages_and_nothing_else_on_the_website() {
        let site = mail_core::brand::WEBSITE;
        assert!(allowed(&url(&format!("{site}/whats-new/0.7.0/")), None));
        assert!(allowed(&url(&format!("{site}/whats-new/0.7.0/#top")), None));
        assert!(!allowed(&url(&format!("{site}/")), None));
        assert!(!allowed(&url(&format!("{site}/privacy.html")), None));
        assert!(!allowed(&url(&format!("{site}/whats-newer/")), None));
        let plain = site.replacen("https://", "http://", 1);
        assert!(!allowed(&url(&format!("{plain}/whats-new/0.7.0/")), None));
        let host = site.strip_prefix("https://").unwrap();
        assert!(!allowed(
            &url(&format!("https://{host}:8443/whats-new/0.7.0/")),
            None
        ));
        assert!(!allowed(
            &url(&format!("https://evil.example/{host}/whats-new/")),
            None
        ));
        assert!(!allowed(
            &url(&format!("https://{host}.evil.example/whats-new/")),
            None
        ));
    }

    #[test]
    fn only_web_addresses_open_in_the_browser_from_a_new_window_request() {
        assert!(open_in_browser(&url("https://example.com/x")));
        assert!(open_in_browser(&url("http://example.com/x")));
        assert!(!open_in_browser(&url("file:///etc/hosts")));
        assert!(!open_in_browser(&url("mailto:a@x.example")));
        assert!(!open_in_browser(&url("tauri://localhost/")));
    }

    #[test]
    fn the_dev_server_only_in_development() {
        let dev = url("http://localhost:1420");
        assert!(allowed(&url("http://localhost:1420/"), Some(&dev)));
        assert!(!allowed(&url("http://localhost:1420/"), None));
        assert!(!allowed(&url("http://localhost:9999/"), Some(&dev)));
    }

    #[test]
    fn a_dropped_file_or_a_web_page_is_refused() {
        assert!(!allowed(&url("file:///Users/x/Downloads/report.pdf"), None));
        assert!(!allowed(&url("https://example.com/"), None));
        assert!(!allowed(&url("http://localhost/"), None));
        assert!(!allowed(&url("tauri://example.com/"), None));
        assert!(!allowed(&url("data:text/html,hi"), None));
        assert!(!allowed(&url("blob:tauri://localhost/1"), None));
    }
}
