//! Each version's What's new page, on the app's website
//! (`<website>/whats-new/<version>/`), which the app shows in a sheet over
//! its window (docs/ARCHITECTURE.md, 2026-12-21). The address follows from
//! the version alone, so the version is all that goes with it.
//!
//! The window can't tell a missing page from a loaded one inside its
//! frame (the page is another site's), so the app asks here first whether
//! the page is there, and shows "couldn't load" when it isn't.

use std::time::Duration;

use crate::brand;
use crate::error::{CoreError, Result};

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

#[cfg(test)]
mod tests {
    use super::*;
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
}
