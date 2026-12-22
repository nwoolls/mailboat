//! Each version's What's new page, on the app's website
//! (`<website>/whats-new/<version>/`), which the app shows in a sheet over
//! its window (docs/ARCHITECTURE.md, 2026-12-21). The address follows from
//! the version alone, so the version is all that goes with it.
//!
//! The window can't tell a missing page from a loaded one inside its
//! frame (the page is another site's), so the app asks here first whether
//! the page is there, and shows "couldn't load" when it isn't.

use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};

use crate::brand;
use crate::error::{CoreError, Result};

/// Where the last version whose page was shown at start is kept: a key of
/// its own in `app_settings`, apart from the settings (`settings::KEY`),
/// which the window saves whole.
const SEEN_KEY: &str = "whatsNewSeen";

/// How long the check waits for the website.
const TIMEOUT: Duration = Duration::from_secs(15);

/// The version whose page tells what's new in `version`: the stable one a
/// beta leads to (`0.8.0-beta.2` shows `0.8.0`'s page, which the release
/// session writes before the first beta), and the version itself
/// otherwise. `None` for anything that isn't a version the release tooling
/// accepts (`SEMVER` in `scripts/releaseFiles.ts`), so nothing else rides
/// along in the address.
pub fn page_version(version: &str) -> Option<&str> {
    let (core, rest) = match version.find(['-', '+']) {
        Some(at) => version.split_at(at),
        None => (version, ""),
    };
    let numbers: Vec<&str> = core.split('.').collect();
    let numbers_ok = numbers.len() == 3
        && numbers
            .iter()
            .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    // `-pre` then `+build`, or either alone, each of letters, digits, dots
    // and hyphens.
    let suffix_ok = {
        let (pre, build) = match rest.split_once('+') {
            Some((pre, build)) => (pre, Some(build)),
            None => (rest, None),
        };
        let part_ok = |s: &str| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        };
        (pre.is_empty() || pre.strip_prefix('-').is_some_and(part_ok)) && build.is_none_or(part_ok)
    };
    (numbers_ok && suffix_ok).then_some(core)
}

/// The address of the page for `version` (see `page_version`).
pub fn page_url(version: &str) -> Option<String> {
    page_url_on(brand::WEBSITE, version)
}

fn page_url_on(site: &str, version: &str) -> Option<String> {
    page_version(version).map(|v| format!("{}/whats-new/{v}/", site.trim_end_matches('/')))
}

/// The page for `version`, if the website has it: `Ok(None)` when it says
/// there is none (a version whose page wasn't written), an error when it
/// can't be reached.
pub async fn find_page(version: &str) -> Result<Option<String>> {
    find_page_on(brand::WEBSITE, version).await
}

async fn find_page_on(site: &str, version: &str) -> Result<Option<String>> {
    let url = page_url_on(site, version)
        .ok_or_else(|| CoreError::Invalid(format!("not a version: {version}")))?;
    // Its own client: only the app's name goes with the request, not the
    // version it runs (the address names the page's version, and the
    // frame's own load sends the web view's usual headers). No redirects:
    // the folder's address is answered as it is.
    let http = reqwest::Client::builder()
        .user_agent(brand::NAME)
        .timeout(TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| CoreError::Other(format!("Couldn’t reach the website: {e}")))?;
    let response = http
        .head(&url)
        .send()
        .await
        .map_err(|e| CoreError::Network(e.without_url().to_string()))?;
    match response.status().as_u16() {
        200 => Ok(Some(url)),
        404 => Ok(None),
        status => Err(CoreError::Other(format!(
            "The website answered with an error ({status})."
        ))),
    }
}

/// The last version whose page was shown at start (or that was recorded
/// without showing it), if any.
pub fn seen(conn: &Connection) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            [SEEN_KEY],
            |r| r.get(0),
        )
        .optional()?)
}

/// Records `version` as shown, so its page isn't shown at start again.
pub fn mark_seen(conn: &Connection, version: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![SEEN_KEY, version],
    )?;
    Ok(())
}

/// Whether `version`'s page is due at this start: the first start of a
/// version other than the one last recorded, every beta included. With
/// nothing recorded, an existing cache (it has accounts) counts as an
/// update from a version before this one; a fresh install has none, so
/// `version` is recorded and nothing is shown. With `show` off (Settings →
/// About), `version` is recorded and nothing is shown. A due page stays due
/// until `mark_seen`, so one the website didn't have is tried again at the
/// next start.
pub fn due_at_start(conn: &Connection, version: &str, show: bool) -> Result<bool> {
    let due = match seen(conn)? {
        Some(last) => last != version,
        None => conn.query_row("SELECT EXISTS (SELECT 1 FROM accounts)", [], |r| {
            r.get::<_, bool>(0)
        })?,
    };
    if !due || !show {
        if seen(conn)?.as_deref() != Some(version) {
            mark_seen(conn, version)?;
        }
        return Ok(false);
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn a_beta_shows_the_page_of_the_version_it_leads_to() {
        assert_eq!(page_version("0.7.0"), Some("0.7.0"));
        assert_eq!(page_version("0.8.0-beta.2"), Some("0.8.0"));
        assert_eq!(page_version("1.0.0-rc.1+build.5"), Some("1.0.0"));
        assert_eq!(page_version("1.0.0+build.5"), Some("1.0.0"));
        assert_eq!(page_version("10.20.30"), Some("10.20.30"));
    }

    #[test]
    fn anything_but_a_version_gets_no_page() {
        for bad in [
            "",
            "0.7",
            "0.7.0.1",
            "v0.7.0",
            "0.7.x",
            "0..7",
            "0.7.0-",
            "0.7.0+",
            "0.7.0-beta/../x",
            "0.7.0-beta?x=1",
            "0.7.0 ",
            "0.7.0-beta.1+",
            "../0.7.0",
        ] {
            assert_eq!(page_version(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_address_is_the_versions_folder_on_the_website() {
        assert_eq!(
            page_url_on("https://site.example", "0.8.0-beta.1").as_deref(),
            Some("https://site.example/whats-new/0.8.0/")
        );
        assert_eq!(
            page_url("0.7.0"),
            Some(format!("{}/whats-new/0.7.0/", brand::WEBSITE))
        );
        assert_eq!(page_url("nope"), None);
    }

    #[tokio::test]
    async fn a_page_that_is_there_is_found() {
        let server = MockServer::start().await;
        Mock::given(method("HEAD"))
            .and(path("/whats-new/0.7.0/"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let found = find_page_on(&server.uri(), "0.7.0-beta.3").await.unwrap();
        assert_eq!(found, Some(format!("{}/whats-new/0.7.0/", server.uri())));
    }

    #[tokio::test]
    async fn a_missing_page_is_none_and_other_answers_are_errors() {
        let server = MockServer::start().await;
        Mock::given(method("HEAD"))
            .and(path("/whats-new/0.7.0/"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        Mock::given(method("HEAD"))
            .and(path("/whats-new/0.7.1/"))
            .respond_with(ResponseTemplate::new(503))
            .mount(&server)
            .await;
        // A redirect isn't followed (the folder's address is asked for).
        Mock::given(method("HEAD"))
            .and(path("/whats-new/0.7.2/"))
            .respond_with(ResponseTemplate::new(307).insert_header("location", "/whats-new/0.7.0/"))
            .mount(&server)
            .await;
        assert_eq!(find_page_on(&server.uri(), "0.7.0").await.unwrap(), None);
        assert!(find_page_on(&server.uri(), "0.7.1").await.is_err());
        assert!(find_page_on(&server.uri(), "0.7.2").await.is_err());
        assert!(find_page_on(&server.uri(), "not a version").await.is_err());
    }

    #[tokio::test]
    async fn only_the_apps_name_goes_with_the_check() {
        let server = MockServer::start().await;
        Mock::given(method("HEAD"))
            .respond_with(ResponseTemplate::new(200))
            .mount(&server)
            .await;
        find_page_on(&server.uri(), "0.7.0").await.unwrap();
        let requests = server.received_requests().await.unwrap();
        let agent = requests[0].headers.get("user-agent").unwrap();
        assert_eq!(agent.to_str().unwrap(), brand::NAME);
        assert!(!agent.to_str().unwrap().contains(brand::VERSION));
    }

    fn add_account(conn: &Connection) {
        conn.execute(
            "INSERT INTO accounts (google_sub, email, color, oauth_client, created_at)
             VALUES ('s', 'maya@x.example', '#5b8def', 'default', 0)",
            [],
        )
        .unwrap();
    }

    #[test]
    fn a_fresh_install_records_its_version_and_shows_nothing() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        assert!(!due_at_start(&conn, "0.7.0", true).unwrap());
        assert_eq!(seen(&conn).unwrap().as_deref(), Some("0.7.0"));
        // An account added later doesn't make the same version due.
        add_account(&conn);
        assert!(!due_at_start(&conn, "0.7.0", true).unwrap());
    }

    #[test]
    fn an_existing_cache_with_nothing_recorded_counts_as_an_update() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        add_account(&conn);
        assert!(due_at_start(&conn, "0.7.0", true).unwrap());
        // Due until it's shown.
        assert!(due_at_start(&conn, "0.7.0", true).unwrap());
        assert_eq!(seen(&conn).unwrap(), None);
        mark_seen(&conn, "0.7.0").unwrap();
        assert!(!due_at_start(&conn, "0.7.0", true).unwrap());
    }

    #[test]
    fn each_new_version_is_due_once_betas_too() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        mark_seen(&conn, "0.7.0-beta.1").unwrap();
        assert!(due_at_start(&conn, "0.7.0-beta.2", true).unwrap());
        mark_seen(&conn, "0.7.0-beta.2").unwrap();
        assert!(!due_at_start(&conn, "0.7.0-beta.2", true).unwrap());
        assert!(due_at_start(&conn, "0.7.0", true).unwrap());
    }

    #[test]
    fn with_the_switch_off_a_new_version_is_recorded_quietly() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        mark_seen(&conn, "0.6.0").unwrap();
        assert!(!due_at_start(&conn, "0.7.0", false).unwrap());
        assert_eq!(seen(&conn).unwrap().as_deref(), Some("0.7.0"));
        // Turning it back on doesn't bring back a version already passed.
        assert!(!due_at_start(&conn, "0.7.0", true).unwrap());
    }

    #[test]
    fn the_record_is_apart_from_the_settings() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        mark_seen(&conn, "0.7.0").unwrap();
        crate::settings::save(&conn, &crate::settings::AppSettings::default()).unwrap();
        assert_eq!(seen(&conn).unwrap().as_deref(), Some("0.7.0"));
    }
}
