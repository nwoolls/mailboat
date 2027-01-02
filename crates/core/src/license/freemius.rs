//! Freemius's license API (`/v1/products/{product}/…`): no account or token
//! of ours, only the license key and the product's ID.
//!
//! Freemius counts each computer as an "install": it gives the install a
//! number, and the app makes up a random ID for it (`uid`) that every later
//! request must repeat. The two together are this app's activation ID
//! (`Install`). The random ID is new for each activation and says nothing
//! about the computer.
//!
//! A no comes as 400 or 403 with a code in JSON (`NO`). A license past its
//! end may still be answered with 200, so the app reads its end date too, and
//! compares it with the time on Freemius's answer, not the computer's clock.
//! Anything else (another code, a page from a proxy) isn't a no.
//!
//! What Freemius receives: the license key, the product's ID, the kind of
//! computer (`device_label`), the install's number and random ID, and the
//! app's name and version (its `User-Agent`). Nothing about the person's mail
//! or Google accounts. Of its answers the app keeps
//! only the install's number, the end of the key and how many computers it
//! covers. Answers also carry keys to the customer's Freemius account and the
//! license key itself, which are dropped unread.
//!
//! Requests go through `auth::pinned`, so a certificate authority added to
//! the computer can't answer in Freemius's place. A check carries the key in
//! its address, so errors never include an address (`net_error` drops it).

use jiff::{civil::DateTime, tz::TimeZone, Timestamp};
use serde::Deserialize;

use super::store::{Answer, Build, Granted, CANT_USE_HERE, NOT_RECOGNIZED};
use super::Endpoint;
use crate::auth::pinned::net_error;
use crate::error::{CoreError, Result};

/// The store's name, as the screens show it.
pub const NAME: &str = "Freemius";

/// The keychain entry that holds the license keys (`license::places`).
pub const KEY_SECRET: &str = "freemius-license-key";

/// Freemius's API. Its sandbox is the same address and product: only the
/// checkout link differs.
pub const API: &str = "https://api.freemius.com";

/// What this build was given about the store (docs/DEVELOPMENT.md): its
/// product in Freemius, the plan's checkout, its customer portal, and its
/// prices.
pub const BUILD: Build = Build {
    seller: option_env!("PAID_STORE_PRODUCT"),
    checkout: option_env!("PAID_STORE_CHECKOUT"),
    portal: option_env!("PAID_STORE_PORTAL"),
    monthly_price: option_env!("PAID_STORE_MONTHLY_PRICE"),
    yearly_price: option_env!("PAID_STORE_YEARLY_PRICE"),
};

/// Whether `word` is shaped like Freemius's own keys: `sk_` and 29 more
/// characters, any of which can be punctuation.
pub fn looks_like_key(word: &str) -> bool {
    word.len() == 32 && word.starts_with("sk_") && word.bytes().all(|b| b.is_ascii_graphic())
}

/// This computer as Freemius knows it, kept as one activation ID:
/// `<install number>/<random ID>`.
struct Install<'a> {
    id: &'a str,
    uid: &'a str,
}

impl<'a> Install<'a> {
    fn parse(activation_id: &'a str) -> Result<Self> {
        activation_id
            .split_once('/')
            .filter(|(id, uid)| is_number(id) && !uid.is_empty())
            .map(|(id, uid)| Install { id, uid })
            .ok_or_else(|| CoreError::Other("the saved license can't be read".into()))
    }
}

fn is_number(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit())
}

/// The parts of Freemius's license the app reads; the rest is dropped unread.
#[derive(Deserialize)]
struct License {
    /// How many computers it covers; none when it has no limit.
    #[serde(default)]
    quota: Option<i64>,
    /// When it ends, in UTC (`2027-01-13 16:58:01`); none when it never does.
    /// Required, so an answer without it isn't taken for a license that never
    /// ends.
    #[serde(deserialize_with = "Option::deserialize")]
    expiration: Option<String>,
    /// The store ended it.
    is_cancelled: bool,
}

#[derive(Deserialize)]
struct NewInstall {
    install_id: String,
}

/// The install whose place was given back.
#[derive(Deserialize)]
struct Freed {
    id: String,
}

#[derive(Deserialize)]
struct Failure {
    error: FailureCode,
}

#[derive(Deserialize)]
struct FailureCode {
    code: String,
}

/// The codes that say a check's key isn't accepted on this computer. A
/// computer removed from the license is told that its key is invalid.
const NO: [&str; 4] = [
    "invalid_license_key",
    "license_not_found",
    "install_not_found",
    "invalid_uid",
];

/// The codes that say Freemius doesn't know the key being activated. One
/// longer than its keys (something extra was pasted) has a code of its own.
const UNKNOWN: [&str; 3] = [
    "invalid_license_key",
    "license_not_found",
    "license_key_too_long",
];

/// The codes that say there's no place left to give back: this install is
/// gone, or the whole license is. A wrong random ID gets another one
/// (`site_not_found`), and its place may still be counted.
const GONE: [&str; 2] = ["install_not_found", "license_not_found"];

/// The code when the license has ended.
const ENDED: &str = "license_expired";

/// The code when every computer the license allows is taken.
const TAKEN: &str = "license_utilized";

/// `page` (a checkout address) with `add` in its query, in place of what it
/// has by those names and of what `drop` names.
fn with_query(page: &str, drop: &[&str], add: &[(&str, &str)]) -> Option<String> {
    let mut link = url::Url::parse(page).ok()?;
    let kept: Vec<(String, String)> = link
        .query_pairs()
        .filter(|(name, _)| !drop.contains(&&**name) && add.iter().all(|(n, _)| n != name))
        .map(|(name, value)| (name.into_owned(), value.into_owned()))
        .collect();
    link.query_pairs_mut()
        .clear()
        .extend_pairs(kept)
        .extend_pairs(add);
    Some(link.into())
}

/// Turns off Freemius's emails to people who leave the checkout unfinished,
/// which only the link can do.
const NO_REMINDERS: (&str, &str) = ("cart", "false");

/// The link that opens the checkout `page`.
pub fn checkout_link(page: &str) -> Option<String> {
    with_query(page, &[], &[NO_REMINDERS])
}

/// The link that pays again for the license with `key`, on the checkout
/// `page`: without the page's trial. The key is in the address, which is how
/// Freemius takes it, so never log or show this.
pub fn renewal_link(page: &str, key: &str) -> Option<String> {
    with_query(page, &["trial"], &[NO_REMINDERS, ("license_key", key)])
}

fn url(endpoint: &Endpoint, path: &str) -> String {
    format!(
        "{}/v1/products/{}/{path}",
        endpoint.api.trim_end_matches('/'),
        endpoint.organization_id
    )
}

fn unexpected(status: u16) -> CoreError {
    CoreError::Other(format!("{NAME} didn't answer as expected ({status})."))
}

/// The code Freemius gave with a refusal; none when the answer isn't its own
/// (a proxy's page, an outage). The rest repeats the request, key included,
/// so nothing else of it is kept.
async fn refusal(response: reqwest::Response) -> Option<String> {
    if !matches!(response.status().as_u16(), 400 | 402 | 403 | 404) {
        return None;
    }
    let failure: Failure = response.json().await.ok()?;
    Some(failure.error.code)
}

/// The time on Freemius's answer, or the computer's when it has none.
fn answered_at(response: &reqwest::Response) -> Timestamp {
    response
        .headers()
        .get(reqwest::header::DATE)
        .and_then(|date| date.to_str().ok())
        .and_then(|date| jiff::fmt::rfc2822::parse(date).ok())
        .map_or_else(Timestamp::now, |date| date.timestamp())
}

/// Whether `license` still counts at `now`; none when its end can't be read.
fn is_valid(license: &License, now: Timestamp) -> Option<bool> {
    if license.is_cancelled {
        return Some(false);
    }
    let Some(end) = &license.expiration else {
        return Some(true);
    };
    let end = DateTime::strptime("%Y-%m-%d %H:%M:%S", end).ok()?;
    let end = TimeZone::UTC.to_timestamp(end).ok()?;
    Some(now < end)
}

/// The key's last four characters, for Settings.
fn display_key(key: &str) -> String {
    let shown = key.char_indices().rev().nth(3).map_or(0, |(at, _)| at);
    format!("****{}", &key[shown..])
}

/// Asks Freemius whether `key` is still valid on this device.
pub async fn validate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    activation_id: &str,
) -> Result<Answer> {
    let install = Install::parse(activation_id)?;
    let response = http
        .get(url(
            endpoint,
            &format!("installs/{}/license.json", install.id),
        ))
        .query(&[("uid", install.uid), ("license_key", key)])
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status().as_u16();
    if status != 200 {
        return match refusal(response).await {
            Some(code) if code == ENDED => Ok(Answer::Expired),
            Some(code) if NO.contains(&code.as_str()) => Ok(Answer::Refused),
            _ => Err(unexpected(status)),
        };
    }
    let now = answered_at(&response);
    let license: License = response.json().await.map_err(|_| unexpected(200))?;
    Ok(match is_valid(&license, now) {
        None => return Err(unexpected(200)),
        Some(false) if license.is_cancelled => Answer::Refused,
        Some(false) => Answer::Expired,
        Some(true) => Answer::Granted(Granted {
            display_key: display_key(key),
            // Not in Freemius's answer.
            email: None,
            device_limit: license.quota.filter(|n| *n > 0),
        }),
    })
}

/// Counts this device against the license and returns its activation ID. That
/// doesn't say whether the license is good: `validate` does.
///
/// Never repeat an activation with the number of an install already made: the
/// answer is the same install, but Freemius counts a second place that
/// nothing here can free (seen in the sandbox, 2026-12-30). The same random ID
/// without the number takes another place too.
pub async fn activate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    label: &str,
) -> Result<String> {
    let uid = format!("{:032x}", fastrand::u128(..));
    let response = http
        .post(url(endpoint, "licenses/activate.json"))
        .header(reqwest::header::ACCEPT, "application/json")
        .json(&serde_json::json!({
            "uid": uid,
            "license_key": key,
            "title": label,
        }))
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status().as_u16();
    if status != 200 {
        return Err(match refusal(response).await.as_deref() {
            Some(TAKEN | ENDED) => CoreError::License(CANT_USE_HERE.into()),
            Some(code) if UNKNOWN.contains(&code) => CoreError::License(NOT_RECOGNIZED.into()),
            _ => unexpected(status),
        });
    }
    let new: NewInstall = response.json().await.map_err(|_| unexpected(200))?;
    if !is_number(&new.install_id) {
        return Err(unexpected(200));
    }
    Ok(format!("{}/{uid}", new.install_id))
}

/// Frees this device's place on the license. An install Freemius no longer
/// knows (removed in its customer portal) counts as freed. A refusal is a
/// `License` error, anything that isn't an answer another one.
pub async fn deactivate(
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
    activation_id: &str,
) -> Result<()> {
    let install = Install::parse(activation_id)?;
    let response = http
        .post(url(endpoint, "licenses/deactivate.json"))
        .header(reqwest::header::ACCEPT, "application/json")
        .json(&serde_json::json!({
            "uid": install.uid,
            "install_id": install.id,
            "license_key": key,
        }))
        .send()
        .await
        .map_err(net_error)?;
    let status = response.status().as_u16();
    if status == 200 {
        // Freemius answers with the install it freed. A page from something in
        // between isn't that, and the place may still be taken.
        let freed: Freed = response.json().await.map_err(|_| unexpected(200))?;
        return if freed.id == install.id {
            Ok(())
        } else {
            Err(unexpected(200))
        };
    }
    match refusal(response).await {
        Some(code) if GONE.contains(&code.as_str()) => Ok(()),
        // Freemius's own no, which trying again may not change.
        Some(_) => Err(CoreError::License(format!(
            "{NAME} didn't give this computer's place back."
        ))),
        None => Err(unexpected(status)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn license(expiration: Option<&str>, is_cancelled: bool) -> License {
        License {
            quota: Some(3),
            expiration: expiration.map(Into::into),
            is_cancelled,
        }
    }

    #[test]
    fn a_license_counts_until_its_end_unless_the_store_ended_it() {
        let now: Timestamp = "2027-01-13T16:58:01Z".parse().unwrap();
        let valid = |end, cancelled| is_valid(&license(end, cancelled), now);
        assert_eq!(valid(Some("2027-01-13 16:58:02"), false), Some(true));
        assert_eq!(valid(Some("2027-01-13 16:58:01"), false), Some(false));
        assert_eq!(valid(Some("2026-12-30 00:00:00"), false), Some(false));
        // One that never ends, as a 100% code may give.
        assert_eq!(valid(None, false), Some(true));
        assert_eq!(valid(None, true), Some(false));
        assert_eq!(valid(Some("2030-01-01 00:00:00"), true), Some(false));
        // An end the app can't read is no answer, neither yes nor no.
        assert_eq!(valid(Some("soon"), false), None);
    }

    #[test]
    fn an_answer_without_an_end_or_a_canceled_mark_isnt_a_license() {
        let read = |json: &str| serde_json::from_str::<License>(json).is_ok();
        assert!(read(r#"{"expiration": null, "is_cancelled": false}"#));
        assert!(!read(r#"{"is_cancelled": false}"#));
        assert!(!read(r#"{"expiration": null}"#));
    }

    #[test]
    fn checkout_links_send_no_reminders_and_a_renewal_has_the_key_and_no_trial() {
        let page = "https://checkout.example/app/1000/plan/1/?sandbox=true&trial=free";
        assert_eq!(
            checkout_link(page).unwrap(),
            "https://checkout.example/app/1000/plan/1/?sandbox=true&trial=free&cart=false"
        );
        // A key can have any punctuation, none of which may end its part.
        assert_eq!(
            renewal_link(page, "sk_a&trial=free#+%?b").unwrap(),
            "https://checkout.example/app/1000/plan/1/?sandbox=true&cart=false\
             &license_key=sk_a%26trial%3Dfree%23%2B%25%3Fb"
        );
        // Never twice, whatever the page already has.
        assert_eq!(
            checkout_link("https://checkout.example/1/?cart=true").unwrap(),
            "https://checkout.example/1/?cart=false"
        );
        assert_eq!(checkout_link("not an address"), None);
    }

    #[test]
    fn only_the_keys_end_is_shown() {
        assert_eq!(display_key("MADEUP-KEY-1111"), "****1111");
        assert_eq!(display_key("abc"), "****abc");
    }

    #[test]
    fn an_activation_id_is_the_install_and_its_random_id() {
        let i = Install::parse("1001/abc").unwrap();
        assert_eq!((i.id, i.uid), ("1001", "abc"));
        // Never a path of someone else's making in the request's address.
        for bad in ["", "1001", "1001/", "/abc", "../x/abc", "1a/abc"] {
            assert!(Install::parse(bad).is_err(), "{bad}");
        }
    }
}
