use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Notify;
use wiremock::matchers::{any, body_partial_json, method, path, query_param};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

use super::*;
use crate::auth::tokens::MemoryStore;

const KEY: &str = "MADEUP-KEY-0000-1111";
const ORG: &str = "1000";
const ACTIVATION: &str = "2001/0123456789abcdef0123456789abcdef";
const UID: &str = "0123456789abcdef0123456789abcdef";
/// Where each request goes, with `ORG` and the install in `ACTIVATION`.
const ACTIVATE: &str = "/v1/products/1000/licenses/activate.json";
const DEACTIVATE: &str = "/v1/products/1000/licenses/deactivate.json";
const VALIDATE: &str = "/v1/products/1000/installs/2001/license.json";
/// The install a new activation gets.
const NEW_INSTALL: &str = "2002";
const VALIDATE_NEW: &str = "/v1/products/1000/installs/2002/license.json";

fn endpoint(server: &MockServer) -> Endpoint {
    Endpoint {
        api: server.uri(),
        organization_id: ORG.into(),
    }
}

/// Answers with `then` after `delay`, and tells `arrived` as soon as the
/// request comes in, so a test can act while the store is answering.
struct Held {
    arrived: Arc<Notify>,
    then: serde_json::Value,
    delay: Duration,
}

impl Respond for Held {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        self.arrived.notify_one();
        ResponseTemplate::new(200)
            .set_body_json(self.then.clone())
            .set_delay(self.delay)
    }
}

fn held(then: serde_json::Value) -> (Held, Arc<Notify>) {
    let arrived = Arc::new(Notify::new());
    let h = Held {
        arrived: arrived.clone(),
        then,
        delay: Duration::from_millis(300),
    };
    (h, arrived)
}

fn activated_body() -> serde_json::Value {
    serde_json::json!({ "install_id": NEW_INSTALL, "user_secret_key": "sk_unread" })
}

/// Freemius gave a place back: its answer is the install it's asked about.
struct Freed;

impl Respond for Freed {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let asked: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
        ResponseTemplate::new(200)
            .set_body_json(serde_json::json!({ "id": asked["install_id"], "license_id": null }))
    }
}

/// Freemius says no: `status`, with its reason in JSON.
fn no(status: u16, code: &str) -> ResponseTemplate {
    ResponseTemplate::new(status).set_body_json(serde_json::json!({
        "error": { "code": code, "http": status, "message": "No." },
        "request": { "license_key": KEY },
    }))
}

/// The license of a new activation, as Freemius answers right after it.
async fn new_install_is_granted(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path(VALIDATE_NEW))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .mount(server)
        .await;
}

fn is_new(activation_id: &str) -> bool {
    activation_id.starts_with("2002/")
}

fn granted_body() -> serde_json::Value {
    serde_json::json!({
        "id": "9",
        "quota": 3,
        "activated": 1,
        "expiration": "2999-12-31 23:59:59",
        "is_cancelled": false,
        "secret_key": KEY
    })
}

fn rec(granted_at: i64, checked_at: i64, answer: LastAnswer) -> Record {
    Record {
        api: store::API.into(),
        organization_id: ORG.into(),
        activation_id: ACTIVATION.into(),
        display_key: "****-1111".into(),
        email: None,
        device_limit: None,
        granted_at,
        checked_at,
        answer,
        seen_at: checked_at,
    }
}

/// A database holding a license with `endpoint` granted `ago` milliseconds
/// ago, and the key in the keychain.
fn licensed(endpoint: &Endpoint, ago: i64, answer: LastAnswer) -> (Db, MemoryStore) {
    let db = Db::open_in_memory().unwrap();
    let now = now_millis();
    let mut r = rec(now - ago, now - ago, answer);
    r.api.clone_from(&endpoint.api);
    r.organization_id.clone_from(&endpoint.organization_id);
    save(&db.conn(), &r).unwrap();
    let secrets = MemoryStore::default();
    places::add(&secrets, Place::new(endpoint, ACTIVATION, KEY)).unwrap();
    (db, secrets)
}

/// The places on the keychain's list: each install's number and its key.
fn listed(secrets: &dyn SecretStore) -> Vec<(String, String)> {
    let number = |id: &str| id.split('/').next().unwrap().to_string();
    let places = places::all(secrets).unwrap();
    places
        .into_iter()
        .map(|p| (number(&p.activation_id), p.key))
        .collect()
}

fn place(number: &str, key: &str) -> (String, String) {
    (number.into(), key.into())
}

#[test]
fn the_paid_client_is_used_until_7_days_after_the_stores_last_yes() {
    let t = 1_000 * DAY;
    assert_eq!(status(None, t), Status::None);
    assert!(!Status::None.allows_paid_client());

    let granted = rec(t, t, LastAnswer::Granted);
    assert_eq!(
        status(Some(&granted), t + DAY),
        Status::Active { until: t + GRACE }
    );

    // Unreachable since, or refused since: usable until the 7 days are over.
    let unreachable = rec(t, t + 3 * DAY, LastAnswer::Unreachable);
    let s = status(Some(&unreachable), t + 3 * DAY);
    assert_eq!(s, Status::Unverified { until: t + GRACE });
    assert!(s.allows_paid_client());
    let refused = rec(t, t + DAY, LastAnswer::Refused);
    let s = status(Some(&refused), t + 2 * DAY);
    assert_eq!(s, Status::Refused { until: t + GRACE });
    assert!(s.allows_paid_client());

    // Then it ends, saying whether the store said no.
    let s = status(Some(&refused), t + GRACE);
    assert_eq!(s, Status::Ended { refused: true });
    assert!(!s.allows_paid_client());
    assert_eq!(
        status(Some(&unreachable), t + GRACE + 1),
        Status::Ended { refused: false }
    );
}

#[test]
fn setting_the_clock_back_doesnt_stretch_the_7_days() {
    let t = 1_000 * DAY;
    let mut r = rec(t, t + 7 * DAY, LastAnswer::Unreachable);
    r.seen_at = t + 7 * DAY;
    // The clock now says a day after the last yes.
    assert_eq!(status(Some(&r), t + DAY), Status::Ended { refused: false });
}

#[test]
fn the_store_is_asked_daily_and_hourly_after_a_failed_try() {
    let t = 1_000 * DAY;
    let granted = rec(t, t, LastAnswer::Granted);
    assert!(!check_due(&granted, t + DAY - 1));
    assert!(check_due(&granted, t + DAY));
    let refused = rec(t, t, LastAnswer::Refused);
    assert!(!check_due(&refused, t + 2 * RETRY_EVERY));
    let unreachable = rec(t, t, LastAnswer::Unreachable);
    assert!(!check_due(&unreachable, t + RETRY_EVERY - 1));
    assert!(check_due(&unreachable, t + RETRY_EVERY));
    // A clock set back past the last check.
    assert!(check_due(&granted, t - 1));
}

#[test]
fn coming_back_asks_the_store_unless_its_last_answer_was_a_yes() {
    let t = 1_000 * DAY;
    // Still good: left to the daily check, wherever they come back from.
    let granted = rec(t, t, LastAnswer::Granted);
    assert!(!check_due_back(&granted, t + DAY - 1, false));
    assert!(!check_due_back(&granted, t + DAY - 1, true));
    // Refused or unreachable, within the 7 days or after them.
    for answer in [LastAnswer::Refused, LastAnswer::Unreachable] {
        for asked in [t + DAY, t + GRACE + DAY] {
            let r = rec(t, asked, answer);
            assert!(!check_due_back(&r, asked + BACK_EVERY - 1, false));
            assert!(check_due_back(&r, asked + BACK_EVERY, false));
            assert!(!check_due_back(&r, asked + BACK_FROM_STORE_EVERY - 1, true));
            assert!(check_due_back(&r, asked + BACK_FROM_STORE_EVERY, true));
            // A clock set back past the last check.
            assert!(check_due_back(&r, asked - 1, false));
        }
    }
    // A yes the computer slept through for 7 days is no longer good.
    assert!(check_due_back(&granted, t + GRACE, false));
}

#[test]
fn the_endpoint_comes_only_from_the_build() {
    assert_eq!(Endpoint::from_parts(true, None), None);
    assert_eq!(Endpoint::from_parts(true, Some("  ")), None);
    assert_eq!(
        Endpoint::from_parts(true, Some(" 1000 ")),
        Some(Endpoint {
            api: store::API.into(),
            organization_id: ORG.into()
        })
    );
    // The key goes only over HTTPS.
    assert!(store::API.starts_with("https://"));
    // A build without the paid client has none, whatever was set.
    assert_eq!(Endpoint::from_parts(false, Some(ORG)), None);
}

#[tokio::test]
async fn activating_saves_the_key_in_the_keychain_and_the_activation_in_the_database() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .and(body_partial_json(serde_json::json!({
            "license_key": KEY,
            "title": store::device_label(),
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let http = reqwest::Client::new();

    let s = activate(
        &db,
        &secrets,
        &http,
        &endpoint(&server),
        &format!("  {KEY}\n"),
    )
    .await
    .unwrap();
    assert!(matches!(s, Status::Active { .. }));
    assert_eq!(listed(&secrets), [place(NEW_INSTALL, KEY)]);
    let r = record(&db.conn()).unwrap().unwrap();
    assert!(is_new(&r.activation_id));
    assert_eq!(r.display_key, "****1111");
    assert_eq!(r.email, None);
    assert_eq!(r.device_limit, Some(3));
    assert_eq!(r.api, server.uri());
    assert!(allows_paid_client(&db, Some(&endpoint(&server))));
}

#[tokio::test]
async fn a_refused_activation_saves_nothing_and_never_shows_the_key() {
    for (code, says) in [
        ("license_utilized", "as many computers"),
        ("license_expired", "no longer be active"),
        ("invalid_license_key", "recognized"),
        ("license_key_too_long", "recognized"),
    ] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(ACTIVATE))
            .respond_with(no(400, code))
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let secrets = MemoryStore::default();
        let err = activate(
            &db,
            &secrets,
            &reqwest::Client::new(),
            &endpoint(&server),
            KEY,
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind(), "license");
        assert!(err.to_string().contains(says), "{err}");
        assert!(!err.to_string().contains(KEY));
        assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
        assert_eq!(record(&db.conn()).unwrap(), None);
        assert_eq!(
            current(&db, Some(&endpoint(&server))).unwrap(),
            Status::None
        );
    }
}

/// Frees a place, noting whether the new license was already saved when
/// the request came in.
struct FreedAfterSave {
    db: Arc<Db>,
    secrets: Arc<MemoryStore>,
    saved_first: Arc<AtomicBool>,
}

impl Respond for FreedAfterSave {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let r = record(&self.db.conn()).unwrap();
        let saved = r.is_some_and(|r| is_new(&r.activation_id))
            && listed(self.secrets.as_ref()).contains(&place(NEW_INSTALL, "MADEUP-NEW"));
        self.saved_first.store(saved, Ordering::SeqCst);
        Freed.respond(request)
    }
}

#[tokio::test]
async fn activating_another_key_frees_the_old_place_once_the_new_one_is_saved() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": "MADEUP-NEW" }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let (db, secrets) = (Arc::new(db), Arc::new(secrets));
    let saved_first = Arc::new(AtomicBool::new(false));
    // The old place is freed with the old key, after the new one is saved.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": KEY, "install_id": "2001", "uid": UID }),
        ))
        .respond_with(FreedAfterSave {
            db: db.clone(),
            secrets: secrets.clone(),
            saved_first: saved_first.clone(),
        })
        .expect(1)
        .mount(&server)
        .await;
    activate(
        &db,
        secrets.as_ref(),
        &reqwest::Client::new(),
        &e,
        "MADEUP-NEW",
    )
    .await
    .unwrap();
    assert!(saved_first.load(Ordering::SeqCst));
    assert_eq!(listed(secrets.as_ref()), [place(NEW_INSTALL, "MADEUP-NEW")]);
    let r = record(&db.conn()).unwrap().unwrap();
    assert!(is_new(&r.activation_id));
}

#[tokio::test]
async fn a_refused_new_key_keeps_the_license_already_here() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(no(400, "license_utilized"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(Freed)
        .expect(0)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let before = record(&db.conn()).unwrap();
    activate(&db, &secrets, &reqwest::Client::new(), &e, "MADEUP-NEW")
        .await
        .unwrap_err();
    assert_eq!(record(&db.conn()).unwrap(), before);
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
    assert!(allows_paid_client(&db, Some(&e)));
}

#[tokio::test]
async fn entering_the_same_key_again_checks_it_without_taking_another_place() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, 3 * DAY, LastAnswer::Unreachable);
    let s = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap();
    assert!(matches!(s, Status::Active { .. }), "{s:?}");
    assert_eq!(
        record(&db.conn()).unwrap().unwrap().activation_id,
        ACTIVATION
    );
}

#[tokio::test]
async fn the_same_ended_key_while_the_store_cant_be_reached_fails_as_a_network_error() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(503))
        .expect(2)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, GRACE + DAY, LastAnswer::Granted);
    let s = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY).await;
    assert!(matches!(s, Err(CoreError::Network(_))), "{s:?}");
    // The failed check is still recorded.
    assert_eq!(
        record(&db.conn()).unwrap().unwrap().answer,
        LastAnswer::Unreachable
    );

    // Within the 7 days the license still works, so the same case succeeds.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let s = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY).await;
    assert!(matches!(s, Ok(Status::Unverified { .. })), "{s:?}");
}

/// A keychain that can't save.
struct LockedStore;

impl SecretStore for LockedStore {
    fn get(&self, _: &str) -> Result<Option<String>> {
        Ok(None)
    }
    fn set(&self, _: &str, _: &str) -> Result<()> {
        Err(CoreError::Keychain("locked".into()))
    }
    fn delete(&self, _: &str) -> Result<()> {
        Ok(())
    }
}

#[tokio::test]
async fn a_key_that_cant_be_saved_gives_its_new_place_back() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": KEY, "install_id": NEW_INSTALL }),
        ))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let err = activate(&db, &LockedStore, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap_err();
    assert_eq!(err.kind(), "keychain");
    assert_eq!(record(&db.conn()).unwrap(), None);
}

#[tokio::test]
async fn a_check_records_the_stores_answer() {
    // Yes: the 7 days start again.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .and(query_param("license_key", KEY))
        .and(query_param("uid", UID))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(1)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&endpoint(&server), 3 * DAY, LastAnswer::Unreachable);
    let s = check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    let Status::Active { until } = s else {
        panic!("{s:?}")
    };
    assert!(until > now_millis() + GRACE - DAY);

    // No: the 7 days from the last yes still run.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(no(403, "invalid_license_key"))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&endpoint(&server), 3 * DAY, LastAnswer::Granted);
    let before = record(&db.conn()).unwrap().unwrap().granted_at;
    let s = check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    assert_eq!(
        s,
        Status::Refused {
            until: before + GRACE
        }
    );

    // An error on the store's side counts as unreachable, not as a no.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&endpoint(&server), 3 * DAY, LastAnswer::Granted);
    let s = check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    assert!(matches!(s, Status::Unverified { .. }), "{s:?}");
}

#[tokio::test]
async fn a_renewal_counts_as_soon_as_someone_comes_back() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(1)
        .mount(&server)
        .await;
    let e = endpoint(&server);
    let http = reqwest::Client::new();
    let (db, secrets) = licensed(&e, GRACE + DAY, LastAnswer::Refused);
    // The store refused it a moment ago: the daily check isn't due.
    db.conn()
        .execute(
            "UPDATE license SET checked_at = ?1",
            [now_millis() - 2 * BACK_EVERY],
        )
        .unwrap();
    let s = check_if_due(&db, &secrets, &http, &e).await.unwrap();
    assert_eq!(s, Status::Ended { refused: true });
    assert!(!allows_paid_client(&db, Some(&e)));

    let s = check_back(&db, &secrets, &http, &e, false).await.unwrap();
    assert!(matches!(s, Status::Active { .. }), "{s:?}");
    assert!(allows_paid_client(&db, Some(&e)));
    // The store said yes, so coming back again asks nothing (`expect(1)`).
    check_back(&db, &secrets, &http, &e, true).await.unwrap();
}

#[tokio::test]
async fn no_connection_is_unreachable_and_ends_after_7_days() {
    // Nothing listens there.
    let gone = Endpoint {
        api: "http://127.0.0.1:9".into(),
        organization_id: ORG.into(),
    };
    let (db, secrets) = licensed(&gone, 2 * DAY, LastAnswer::Granted);
    let s = check(&db, &secrets, &reqwest::Client::new(), &gone)
        .await
        .unwrap();
    assert!(matches!(s, Status::Unverified { .. }), "{s:?}");
    let (db, secrets) = licensed(&gone, GRACE + 1, LastAnswer::Granted);
    let s = check(&db, &secrets, &reqwest::Client::new(), &gone)
        .await
        .unwrap();
    assert_eq!(s, Status::Ended { refused: false });
    assert!(!allows_paid_client(&db, Some(&gone)));
}

#[tokio::test]
async fn without_a_license_the_store_is_never_asked() {
    let server = MockServer::start().await;
    Mock::given(any())
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let http = reqwest::Client::new();
    let e = endpoint(&server);
    assert_eq!(check(&db, &secrets, &http, &e).await.unwrap(), Status::None);
    assert_eq!(
        check_if_due(&db, &secrets, &http, &e).await.unwrap(),
        Status::None
    );
}

#[tokio::test]
async fn a_yes_updates_what_settings_shows_and_a_no_keeps_it() {
    // A yes brings the limit the store gives now.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&endpoint(&server), DAY, LastAnswer::Granted);
    check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    let r = record(&db.conn()).unwrap().unwrap();
    assert_eq!(r.display_key, "****1111");
    assert_eq!(r.device_limit, Some(3));

    // A no, or no answer, leaves them as they were.
    for answer in [no(403, "invalid_license_key"), ResponseTemplate::new(503)] {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(answer)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&endpoint(&server), DAY, LastAnswer::Granted);
        let mut r = record(&db.conn()).unwrap().unwrap();
        r.email = Some("maya@x.example".into());
        r.device_limit = Some(3);
        save(&db.conn(), &r).unwrap();
        check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
            .await
            .unwrap();
        let r = record(&db.conn()).unwrap().unwrap();
        assert_eq!(r.email.as_deref(), Some("maya@x.example"));
        assert_eq!(r.device_limit, Some(3));
    }

    // A yes without them (no limit, no address) clears them.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "quota": null,
            "expiration": null,
            "is_cancelled": false
        })))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&endpoint(&server), DAY, LastAnswer::Granted);
    let mut r = record(&db.conn()).unwrap().unwrap();
    r.email = Some("maya@x.example".into());
    r.device_limit = Some(3);
    save(&db.conn(), &r).unwrap();
    check(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    let r = record(&db.conn()).unwrap().unwrap();
    assert_eq!(r.email, None);
    assert_eq!(r.device_limit, None);
}

#[tokio::test]
async fn a_check_waits_until_one_is_due() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(1)
        .mount(&server)
        .await;
    let http = reqwest::Client::new();
    let e = endpoint(&server);
    let (db, secrets) = licensed(&e, DAY / 2, LastAnswer::Granted);
    check_if_due(&db, &secrets, &http, &e).await.unwrap();
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    check_if_due(&db, &secrets, &http, &e).await.unwrap();
}

#[tokio::test]
async fn deactivating_frees_the_place_then_forgets_the_license() {
    let freed = ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "2001" }));
    for answer in [freed, no(403, "install_not_found")] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(DEACTIVATE))
            .and(body_partial_json(serde_json::json!({
                "license_key": KEY,
                "install_id": "2001",
                "uid": UID,
            })))
            .respond_with(answer)
            .expect(1)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&endpoint(&server), DAY, LastAnswer::Granted);
        deactivate(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
            .await
            .unwrap();
        assert_eq!(record(&db.conn()).unwrap(), None);
        assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
        assert!(!allows_paid_client(&db, Some(&endpoint(&server))));
    }
}

#[tokio::test]
async fn leaving_doesnt_wait_for_the_store_and_the_place_is_given_back_later() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let http = reqwest::Client::new();
    let away = Mock::given(any())
        .respond_with(ResponseTemplate::new(503))
        .expect(2)
        .mount_as_scoped(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    deactivate(&db, &secrets, &http, &e).await.unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert!(!allows_paid_client(&db, Some(&e)));
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
    assert!(give_back(&db, &secrets, &http, &e).await.unwrap());
    drop(away);

    // Only its place is given back: the store isn't asked about the license.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": KEY, "install_id": "2001", "uid": UID }),
        ))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    assert!(!give_back(&db, &secrets, &http, &e).await.unwrap());
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
    // Nothing left, so nothing is asked.
    assert!(!give_back(&db, &secrets, &http, &e).await.unwrap());
}

#[tokio::test]
async fn leaving_works_with_no_connection() {
    let gone = Endpoint {
        api: "http://127.0.0.1:9".into(),
        organization_id: ORG.into(),
    };
    let http = reqwest::Client::new();
    let (db, secrets) = licensed(&gone, DAY, LastAnswer::Granted);
    deactivate(&db, &secrets, &http, &gone).await.unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert!(give_back(&db, &secrets, &http, &gone).await.unwrap());
}

#[tokio::test]
async fn the_license_in_use_is_never_given_back() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(any())
        .respond_with(Freed)
        .expect(0)
        .mount(&server)
        .await;
    let http = reqwest::Client::new();
    // An ended one either: it may be renewed.
    for ago in [DAY, GRACE + DAY] {
        let (db, secrets) = licensed(&e, ago, LastAnswer::Refused);
        assert!(!give_back(&db, &secrets, &http, &e).await.unwrap());
        assert_eq!(listed(&secrets), [place("2001", KEY)]);
    }
    // Nor when the database can't say which one that is.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    db.conn().execute("DROP TABLE license", []).unwrap();
    give_back(&db, &secrets, &http, &e).await.unwrap_err();
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
}

#[tokio::test]
async fn deleting_all_data_tries_to_give_every_place_back_and_forgets_them_either_way() {
    for (answer, asked) in [
        (ResponseTemplate::new(503), 2),
        (no(403, "install_not_found"), 2),
    ] {
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("POST"))
            .and(path(DEACTIVATE))
            .respond_with(answer)
            .expect(asked)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
        places::add(&secrets, Place::new(&e, "2005/abc", "MADEUP-OTHER")).unwrap();
        erase(&db, &secrets, Some((&reqwest::Client::new(), &e)))
            .await
            .unwrap();
        assert_eq!(record(&db.conn()).unwrap(), None);
        assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
    }
}

#[tokio::test]
async fn a_list_that_cant_be_read_isnt_written_over_and_never_shown() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(any())
        .respond_with(ResponseTemplate::new(200))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    secrets.set(KEY_SECRET, KEY).unwrap();
    let err = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap_err();
    assert!(!format!("{err} {err:?}").contains(KEY));
    assert_eq!(secrets.get(KEY_SECRET).unwrap().as_deref(), Some(KEY));
    forget(&db, &secrets).unwrap();
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[test]
fn deleting_all_data_forgets_the_license() {
    let e = Endpoint {
        api: store::API.into(),
        organization_id: ORG.into(),
    };
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    forget(&db, &secrets).unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn an_answer_about_a_license_forgotten_or_replaced_meanwhile_is_dropped() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let (responder, arrived) = held(granted_body());
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(responder)
        .mount(&server)
        .await;
    let http = reqwest::Client::new();

    // Another copy deletes all data while the store answers: the license stays
    // gone.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let (s, ()) = tokio::join!(check(&db, &secrets, &http, &e), async {
        arrived.notified().await;
        forget(&db, &secrets).unwrap();
    });
    assert_eq!(s.unwrap(), Status::None);
    assert_eq!(record(&db.conn()).unwrap(), None);

    // Another key activated meanwhile: its record stays as saved.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let mut newer = record(&db.conn()).unwrap().unwrap();
    newer.activation_id = "2002/fedcba9876543210fedcba9876543210".into();
    newer.answer = LastAnswer::Refused;
    let (s, ()) = tokio::join!(check(&db, &secrets, &http, &e), async {
        arrived.notified().await;
        save(&db.conn(), &newer).unwrap();
    });
    assert!(matches!(s.unwrap(), Status::Refused { .. }));
    assert_eq!(record(&db.conn()).unwrap(), Some(newer));
}

#[tokio::test]
async fn a_yes_counts_from_the_latest_time_seen() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .mount(&server)
        .await;
    // The clock was later once, and has since been set back 3 days.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let later = now_millis() + 3 * DAY;
    db.conn()
        .execute("UPDATE license SET seen_at = ?1", params![later])
        .unwrap();
    check(&db, &secrets, &reqwest::Client::new(), &e)
        .await
        .unwrap();
    let r = record(&db.conn()).unwrap().unwrap();
    assert_eq!(r.granted_at, later);
    assert_eq!(r.seen_at, later);
    assert_eq!(r.answer, LastAnswer::Granted);
}

#[test]
fn asking_the_license_records_the_time_at_most_once_a_minute() {
    let e = Endpoint {
        api: store::API.into(),
        organization_id: ORG.into(),
    };
    let (db, _secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let recent = now_millis() - 10_000;
    db.conn()
        .execute("UPDATE license SET seen_at = ?1", params![recent])
        .unwrap();
    assert!(allows_paid_client(&db, Some(&e)));
    assert_eq!(record(&db.conn()).unwrap().unwrap().seen_at, recent);
}

#[test]
fn the_first_no_is_recorded_even_within_the_minute() {
    let e = Endpoint {
        api: store::API.into(),
        organization_id: ORG.into(),
    };
    // The 7 days ran out 10 seconds ago; the last time seen was 30 seconds
    // ago, inside them.
    let (db, _secrets) = licensed(&e, GRACE + 10_000, LastAnswer::Granted);
    db.conn()
        .execute(
            "UPDATE license SET seen_at = ?1",
            params![now_millis() - 30_000],
        )
        .unwrap();
    assert!(!allows_paid_client(&db, Some(&e)));
    let r = record(&db.conn()).unwrap().unwrap();
    assert!(r.seen_at >= now_millis() - 5_000);
    // A clock set back a day doesn't bring it back.
    assert!(!status(Some(&r), now_millis() - DAY).allows_paid_client());
}

#[test]
fn asking_the_license_records_the_time_so_setting_the_clock_back_doesnt_revive_it() {
    let e = Endpoint {
        api: store::API.into(),
        organization_id: ORG.into(),
    };
    // Ended a day ago, with no check since.
    let (db, _secrets) = licensed(&e, GRACE + DAY, LastAnswer::Granted);
    assert!(!allows_paid_client(&db, Some(&e)));
    let r = record(&db.conn()).unwrap().unwrap();
    assert!(r.seen_at >= now_millis() - 60_000);
    // Two days back, the license would still have been in its 7 days.
    assert_eq!(
        status(Some(&r), now_millis() - 2 * DAY),
        Status::Ended { refused: false }
    );
}

#[tokio::test]
async fn a_license_from_another_store_is_neither_honored_nor_sent_there() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(any())
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(0)
        .mount(&server)
        .await;
    let other = Endpoint {
        api: "https://other.example".into(),
        organization_id: ORG.into(),
    };
    let (db, secrets) = licensed(&other, DAY, LastAnswer::Granted);
    let http = reqwest::Client::new();
    assert!(allows_paid_client(&db, Some(&other)));
    assert!(!allows_paid_client(&db, Some(&e)));
    assert!(!allows_paid_client(&db, None));
    assert_eq!(current(&db, Some(&e)).unwrap(), Status::None);
    assert_eq!(check(&db, &secrets, &http, &e).await.unwrap(), Status::None);
    assert_eq!(
        check_if_due(&db, &secrets, &http, &e).await.unwrap(),
        Status::None
    );
    // Removing it here doesn't send its key to this store. The place stays on
    // the list for a build that knows the other one.
    deactivate(&db, &secrets, &http, &e).await.unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert!(!give_back(&db, &secrets, &http, &e).await.unwrap());
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
}

#[tokio::test]
async fn the_same_key_refused_is_activated_again() {
    // This device was removed in the store's portal: its activation is refused.
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(no(403, "invalid_license_key"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .and(body_partial_json(serde_json::json!({ "license_key": KEY })))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(no(403, "install_not_found"))
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let (db, secrets) = licensed(&e, 2 * DAY, LastAnswer::Granted);
    let s = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap();
    assert!(matches!(s, Status::Active { .. }), "{s:?}");
    let r = record(&db.conn()).unwrap().unwrap();
    assert!(is_new(&r.activation_id));
    assert_eq!(r.answer, LastAnswer::Granted);
}

#[tokio::test]
async fn a_record_that_cant_be_read_or_saved_gives_the_new_place_back() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let (responder, arrived) = held(activated_body());
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(responder)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    // Only the new place is freed, with the new key; the old one is kept.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": "MADEUP-NEW", "install_id": NEW_INSTALL }),
        ))
        .respond_with(Freed)
        .expect(2)
        .mount(&server)
        .await;
    let http = reqwest::Client::new();

    // The database stops being readable while the store says yes.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let (activated, ()) = tokio::join!(activate(&db, &secrets, &http, &e, "MADEUP-NEW"), async {
        arrived.notified().await;
        db.conn().execute("DROP TABLE license", []).unwrap();
    });
    activated.unwrap_err();
    assert_eq!(listed(&secrets), [place("2001", KEY)]);

    // The record can't be saved: the old key goes back.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let before = record(&db.conn()).unwrap();
    db.conn()
        .execute_batch(
            "CREATE TRIGGER no_update BEFORE UPDATE ON license
             BEGIN SELECT RAISE(ABORT, 'read-only'); END;",
        )
        .unwrap();
    activate(&db, &secrets, &http, &e, "MADEUP-NEW")
        .await
        .unwrap_err();
    assert_eq!(record(&db.conn()).unwrap(), before);
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
}

#[tokio::test]
async fn deleting_all_data_waits_for_an_activation_under_way() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let (responder, arrived) = held(activated_body());
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(responder)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let http = reqwest::Client::new();
    let (activated, erased) = tokio::join!(activate(&db, &secrets, &http, &e, KEY), async {
        arrived.notified().await;
        erase(&db, &secrets, None).await
    });
    activated.unwrap();
    erased.unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn a_check_that_waited_for_an_activation_doesnt_ask_about_the_new_license() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let (responder, arrived) = held(activated_body());
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(responder)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(Freed)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(ResponseTemplate::new(503))
        .expect(0)
        .mount(&server)
        .await;
    // The old license is due for a check when the new key is entered.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let http = reqwest::Client::new();
    let (activated, checked) =
        tokio::join!(activate(&db, &secrets, &http, &e, "MADEUP-NEW"), async {
            arrived.notified().await;
            check_if_due(&db, &secrets, &http, &e).await
        });
    activated.unwrap();
    assert!(matches!(checked.unwrap(), Status::Active { .. }));
    assert_eq!(
        record(&db.conn()).unwrap().unwrap().answer,
        LastAnswer::Granted
    );
}

/// Shaped like Freemius's keys, with the punctuation they can have.
const SHAPED: &str = "sk_MADEUP+key;0^w%th!marks,1111a";

#[test]
fn the_key_is_found_in_a_pasted_line() {
    let key = SHAPED;
    assert_eq!(key_in(key), Some(key));
    assert_eq!(key_in(&format!("  {key}\n")), Some(key));
    assert_eq!(key_in(&format!("License Key\t{key}")), Some(key));
    assert_eq!(key_in(&format!("Your license key: {key}.")), Some(key));
    assert_eq!(key_in(&format!("({key})")), Some(key));
    assert_eq!(key_in(&format!("Key: \"{key}\".")), Some(key));
    assert_eq!(key_in(&format!("{key} (copy of {key})")), Some(key));
    // One that ends in punctuation keeps it, alone or in a line.
    for end in [".", ")", "\"", "!"] {
        let key = format!("{}{end}", &SHAPED[..31]);
        assert_eq!(key_in(&key), Some(key.as_str()));
        assert_eq!(key_in(&format!("Key: {key}")), Some(key.as_str()));
        // Nor is it cut short by what wraps it.
        for (open, close) in [
            ("", "."),
            ("\"", "\""),
            ("(", ")."),
            ("\u{201C}", ".\u{201D}"),
        ] {
            let line = format!("Key: {open}{key}{close}");
            assert_eq!(key_in(&line), Some(key.as_str()), "{line}");
        }
    }
}

#[test]
fn only_a_key_is_sent_never_the_rest_of_a_paste() {
    // One word is the key as typed, whatever its shape.
    assert_eq!(
        key_in("  MADEUP-KEY-0000-1111 "),
        Some("MADEUP-KEY-0000-1111")
    );
    assert_eq!(key_in("   "), Some(""));
    // Several words and no key: sent nowhere.
    assert_eq!(
        key_in("Thanks for subscribing. Your key is in the email."),
        None
    );
    // One character short, in a line: no key.
    assert_eq!(key_in(&format!("Key: {}", &SHAPED[..31])), None);
    // Two different keys: which one is meant can't be told.
    let other = SHAPED.replace("MADEUP", "ANOTHR");
    assert_eq!(key_in(&format!("{SHAPED} or {other}")), None);
}

#[tokio::test]
async fn a_paste_without_one_key_is_refused_before_the_store_is_asked() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let err = activate(
        &db,
        &secrets,
        &reqwest::Client::new(),
        &endpoint(&server),
        "Thanks for subscribing. Your key is in the portal.",
    )
    .await
    .unwrap_err();
    assert_eq!(err.kind(), "invalid");
    assert!(record(&db.conn()).unwrap().is_none());
}

#[tokio::test]
async fn from_a_pasted_line_only_the_key_goes_to_the_store() {
    let key = SHAPED;
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .and(body_partial_json(serde_json::json!({ "license_key": key })))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    activate(
        &db,
        &secrets,
        &reqwest::Client::new(),
        &endpoint(&server),
        &format!("Your license key: {key}."),
    )
    .await
    .unwrap();
    assert_eq!(listed(&secrets), [place(NEW_INSTALL, key)]);
}

#[test]
fn store_pages_need_the_endpoint_and_https() {
    let url = "https://buy.example/checkout";
    assert_eq!(page(true, Some(url)), Some(url));
    assert_eq!(
        page(true, Some(" https://buy.example/checkout ")),
        Some(url)
    );
    assert_eq!(page(false, Some(url)), None);
    assert_eq!(page(true, Some("http://buy.example/checkout")), None); // security-ok: the test checks plain HTTP is refused
    assert_eq!(page(true, None), None);
}

#[test]
fn the_price_needs_the_checkout_and_two_amounts() {
    let price = |monthly: &str, yearly: &str| {
        Some(Price {
            monthly: monthly.into(),
            yearly: yearly.into(),
        })
    };
    assert_eq!(price_from(true, Some("3"), Some("30")), price("$3", "$30"));
    assert_eq!(
        price_from(true, Some(" 3.50 "), Some("30.00")),
        price("$3.50", "$30.00")
    );
    assert_eq!(price_from(false, Some("3"), Some("30")), None);
    assert_eq!(price_from(true, Some("3"), None), None);
    assert_eq!(price_from(true, None, Some("30")), None);
    for bad in [
        "",
        "$3",
        "3.5",
        "3.",
        ".50",
        "3,50",
        "-3",
        "3 a month",
        "3.50.00",
    ] {
        assert_eq!(price_from(true, Some(bad), Some("30")), None, "{bad}");
        assert_eq!(price_from(true, Some("3"), Some(bad)), None, "{bad}");
    }
}

#[tokio::test]
async fn an_ended_license_is_refused_by_its_end_and_not_activated() {
    // Freemius may still answer 200 for a license past its end.
    let mut ended = granted_body();
    ended["expiration"] = "2020-01-01 00:00:00".into();
    let server = MockServer::start().await;
    let e = endpoint(&server);
    for license in [VALIDATE, VALIDATE_NEW] {
        Mock::given(method("GET"))
            .and(path(license))
            .respond_with(ResponseTemplate::new(200).set_body_json(ended.clone()))
            .expect(1)
            .mount(&server)
            .await;
    }
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    // The place a new activation took is given back.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": KEY, "install_id": NEW_INSTALL }),
        ))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    let http = reqwest::Client::new();
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let s = check(&db, &secrets, &http, &e).await.unwrap();
    assert!(matches!(s, Status::Refused { .. }), "{s:?}");

    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let err = activate(&db, &secrets, &http, &e, KEY).await.unwrap_err();
    assert_eq!(
        err.to_string(),
        CoreError::License(store::CANT_USE_HERE.into()).to_string()
    );
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn renewing_pays_only_for_a_license_the_store_says_has_ended() {
    let ended = |end: &str, cancelled: bool| {
        let mut body = granted_body();
        body["expiration"] = end.into();
        body["is_cancelled"] = cancelled.into();
        ResponseTemplate::new(200).set_body_json(body)
    };
    let past = "2020-01-01 00:00:00";
    for (answer, to, recorded) in [
        (ended(past, false), "checkout", LastAnswer::Refused),
        (no(403, "license_expired"), "checkout", LastAnswer::Refused),
        // Renewed meanwhile: no one is sent to pay again.
        (
            ended("2999-12-31 23:59:59", false),
            "none",
            LastAnswer::Granted,
        ),
        // This computer was removed, or the key is dead: the subscription may
        // still be running.
        (
            no(403, "invalid_license_key"),
            "portal",
            LastAnswer::Refused,
        ),
        (no(404, "install_not_found"), "portal", LastAnswer::Refused),
        (ended(past, true), "portal", LastAnswer::Refused),
        // No answer isn't one either.
        (
            ResponseTemplate::new(502),
            "portal",
            LastAnswer::Unreachable,
        ),
    ] {
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("GET"))
            .and(path(VALIDATE))
            .respond_with(answer)
            .expect(1)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&e, GRACE + DAY, LastAnswer::Refused);
        let page = Some("https://checkout.example/1/?trial=free");
        let http = reqwest::Client::new();
        let went = match renewal(&db, &secrets, &http, &e, page).await.unwrap() {
            Renewal::Checkout(link) => {
                assert!(link.contains("license_key=") && !link.contains("trial"));
                "checkout"
            }
            Renewal::NotNeeded => "none",
            Renewal::Portal => "portal",
        };
        assert_eq!(
            (went, record(&db.conn()).unwrap().unwrap().answer),
            (to, recorded)
        );
    }
}

#[tokio::test]
async fn renewing_without_a_license_or_a_checkout_leads_to_the_portal() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let http = reqwest::Client::new();
    let (db, secrets) = (Db::open_in_memory().unwrap(), MemoryStore::default());
    let page = Some("https://checkout.example/1/");
    let to = renewal(&db, &secrets, &http, &e, page).await.unwrap();
    assert!(matches!(to, Renewal::Portal));
    // Without a license the store isn't asked.
    assert!(server.received_requests().await.unwrap().is_empty());

    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(no(403, "license_expired"))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let to = renewal(&db, &secrets, &http, &e, None).await.unwrap();
    assert!(matches!(to, Renewal::Portal));
}

#[tokio::test]
async fn an_answer_whose_time_cant_be_read_is_compared_with_the_computers_clock() {
    for (end, granted) in [
        ("2999-12-31 23:59:59", true),
        ("2001-01-01 00:00:00", false),
    ] {
        let mut body = granted_body();
        body["expiration"] = end.into();
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("GET"))
            .and(path(VALIDATE))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("Date", "soon")
                    .set_body_json(body),
            )
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
        let s = check(&db, &secrets, &reqwest::Client::new(), &e)
            .await
            .unwrap();
        assert_eq!(matches!(s, Status::Active { .. }), granted, "{s:?}");
        assert_eq!(matches!(s, Status::Refused { .. }), !granted, "{s:?}");
    }
}

#[tokio::test]
async fn the_end_is_compared_with_the_stores_clock_not_the_computers() {
    // The license ended in 2999. By the store's clock, that has passed.
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("Date", "Wed, 01 Jan 3000 00:00:00 GMT")
                .set_body_json(granted_body()),
        )
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let s = check(&db, &secrets, &reqwest::Client::new(), &e)
        .await
        .unwrap();
    assert!(matches!(s, Status::Refused { .. }), "{s:?}");
}

#[tokio::test]
async fn a_check_told_the_license_expired_is_a_no() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("GET"))
        .and(path(VALIDATE))
        .respond_with(no(400, "license_expired"))
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let s = check(&db, &secrets, &reqwest::Client::new(), &e)
        .await
        .unwrap();
    assert!(matches!(s, Status::Refused { .. }), "{s:?}");
}

#[tokio::test]
async fn a_refusal_that_isnt_the_stores_own_counts_as_unreachable() {
    for answer in [
        ResponseTemplate::new(403).set_body_string("<html>403 Forbidden</html>"),
        no(403, "something_new"),
        no(500, "invalid_license_key"),
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "ok": true })),
    ] {
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("GET"))
            .and(path(VALIDATE))
            .respond_with(answer)
            .expect(1)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
        let s = check(&db, &secrets, &reqwest::Client::new(), &e)
            .await
            .unwrap();
        assert!(matches!(s, Status::Unverified { .. }), "{s:?}");
    }
}

#[tokio::test]
async fn no_error_carries_the_key() {
    let gone = Endpoint {
        api: "http://127.0.0.1:9".into(),
        organization_id: ORG.into(),
    };
    // The key is in this request's address.
    let err = store::validate(&reqwest::Client::new(), &gone, KEY, ACTIVATION)
        .await
        .unwrap_err();
    assert_eq!(err.kind(), "network");
    assert!(!format!("{err} {err:?}").contains(KEY), "{err:?}");
}

/// The store counts the device, then answers nothing more it's asked.
async fn counts_then_goes_away(server: &MockServer, install: &str) {
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "install_id": install })),
        )
        .up_to_n_times(1)
        .expect(1)
        .mount(server)
        .await;
    let check = format!("/v1/products/{ORG}/installs/{install}/license.json");
    for (verb, at) in [("GET", check.as_str()), ("POST", DEACTIVATE)] {
        Mock::given(method(verb))
            .and(path(at))
            .respond_with(ResponseTemplate::new(503))
            .up_to_n_times(1)
            .expect(1)
            .mount(server)
            .await;
    }
}

#[tokio::test]
async fn a_place_that_cant_be_checked_or_given_back_is_kept_apart_until_it_can_be() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    counts_then_goes_away(&server, "2003").await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let http = reqwest::Client::new();

    activate(&db, &secrets, &http, &e, KEY).await.unwrap_err();
    // Kept as a place, not as a license: the screens show none.
    assert_eq!(listed(&secrets), [place("2003", KEY)]);
    assert_eq!(current(&db, Some(&e)).unwrap(), Status::None);

    // The same key again gives that place back, then takes a new one. It isn't
    // used even though the store would say yes: the first try at giving it
    // back may have got there and be answered late.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "install_id": "2003" }),
        ))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let s = activate(&db, &secrets, &http, &e, KEY).await.unwrap();
    assert!(matches!(s, Status::Active { .. }), "{s:?}");
    assert_eq!(listed(&secrets), [place(NEW_INSTALL, KEY)]);
    assert!(is_new(&record(&db.conn()).unwrap().unwrap().activation_id));
}

#[tokio::test]
async fn without_an_answer_about_a_kept_place_no_other_is_taken_with_its_key() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    places::add(&secrets, Place::new(&e, ACTIVATION, KEY)).unwrap();
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(0)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&server)
        .await;
    activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap_err();
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
}

#[tokio::test]
async fn a_kept_place_the_store_refuses_to_free_doesnt_keep_someone_from_their_key() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    places::add(&secrets, Place::new(&e, ACTIVATION, KEY)).unwrap();
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(no(403, "invalid_license_key"))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .expect(1)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let s = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap();
    assert!(matches!(s, Status::Active { .. }), "{s:?}");
    // It may still be counted, so it stays to be given back.
    assert_eq!(
        listed(&secrets),
        [place("2001", KEY), place(NEW_INSTALL, KEY)]
    );
}

#[tokio::test]
async fn a_store_that_doesnt_answer_holds_leaving_up_only_briefly() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let arrived = Arc::new(Notify::new());
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(Held {
            arrived: arrived.clone(),
            then: serde_json::json!({ "id": "2005" }),
            delay: Duration::from_secs(60),
        })
        .mount(&server)
        .await;
    let http = reqwest::Client::new();
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    places::add(&secrets, Place::new(&e, "2005/abc", "MADEUP-OTHER")).unwrap();
    // Someone leaves while the background is giving another place back.
    let start = std::time::Instant::now();
    let (left, gone) = tokio::join!(give_back(&db, &secrets, &http, &e), async {
        arrived.notified().await;
        deactivate(&db, &secrets, &http, &e).await
    });
    assert!(left.unwrap());
    gone.unwrap();
    assert!(start.elapsed() < Duration::from_secs(30));
    assert_eq!(record(&db.conn()).unwrap(), None);
    let both = [place("2001", KEY), place("2005", "MADEUP-OTHER")];
    assert_eq!(listed(&secrets), both);
}

#[tokio::test]
async fn a_refused_place_that_cant_be_given_back_is_kept_to_give_back() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let mut canceled = granted_body();
    canceled["is_cancelled"] = true.into();
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(VALIDATE_NEW))
        .respond_with(ResponseTemplate::new(200).set_body_json(canceled))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let err = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap_err();
    assert_eq!(err.kind(), "license");
    assert_eq!(listed(&secrets), [place(NEW_INSTALL, KEY)]);
    assert_eq!(record(&db.conn()).unwrap(), None);
}

#[tokio::test]
async fn a_yes_keeps_a_later_time_recorded_while_the_store_answered() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    let (responder, arrived) = held(activated_body());
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(responder)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(Freed)
        .mount(&server)
        .await;
    new_install_is_granted(&server).await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let http = reqwest::Client::new();
    let later = now_millis() + DAY;
    let (activated, ()) = tokio::join!(activate(&db, &secrets, &http, &e, "MADEUP-NEW"), async {
        arrived.notified().await;
        db.conn()
            .execute("UPDATE license SET seen_at = ?1", params![later])
            .unwrap();
    });
    activated.unwrap();
    assert_eq!(record(&db.conn()).unwrap().unwrap().seen_at, later);
}

#[tokio::test]
async fn a_new_key_that_cant_be_checked_doesnt_replace_the_license_already_here() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    counts_then_goes_away(&server, NEW_INSTALL).await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let before = record(&db.conn()).unwrap();
    let http = reqwest::Client::new();
    activate(&db, &secrets, &http, &e, "MADEUP-NEW")
        .await
        .unwrap_err();
    assert_eq!(record(&db.conn()).unwrap(), before);
    let both = [place("2001", KEY), place(NEW_INSTALL, "MADEUP-NEW")];
    assert_eq!(listed(&secrets), both);

    // Later, only the new one is given back.
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .and(body_partial_json(
            serde_json::json!({ "license_key": "MADEUP-NEW", "install_id": NEW_INSTALL }),
        ))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    assert!(!give_back(&db, &secrets, &http, &e).await.unwrap());
    assert_eq!(listed(&secrets), [place("2001", KEY)]);
    assert_eq!(record(&db.conn()).unwrap(), before);
    assert!(allows_paid_client(&db, Some(&e)));
}

#[tokio::test]
async fn a_place_that_cant_be_checked_is_given_back_and_nothing_is_saved() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path(ACTIVATE))
        .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path(DEACTIVATE))
        .respond_with(Freed)
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    let err = activate(&db, &secrets, &reqwest::Client::new(), &e, KEY)
        .await
        .unwrap_err();
    assert!(!err.to_string().contains("Google"), "{err}");
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn only_a_missing_install_or_license_counts_as_freed() {
    let ok = ResponseTemplate::new(200);
    for (name, answer) in [
        // A wrong random ID or key: Freemius may still count this computer.
        ("site_not_found", no(403, "site_not_found")),
        ("invalid_uid", no(403, "invalid_uid")),
        ("invalid_license_key", no(403, "invalid_license_key")),
        // Not Freemius's answer, or not about this computer.
        ("a page", ok.clone().set_body_string("<html>OK</html>")),
        (
            "another install",
            ok.set_body_json(serde_json::json!({ "id": "2009" })),
        ),
    ] {
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("POST"))
            .and(path(DEACTIVATE))
            .respond_with(answer)
            .expect(1)
            .mount(&server)
            .await;
        let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
        deactivate(&db, &secrets, &reqwest::Client::new(), &e)
            .await
            .unwrap();
        assert_eq!(listed(&secrets), [place("2001", KEY)], "{name}");
    }
}

#[tokio::test]
async fn each_activation_has_a_random_id_of_its_own_that_later_requests_repeat() {
    let mut seen = Vec::new();
    for _ in 0..2 {
        let server = MockServer::start().await;
        let e = endpoint(&server);
        Mock::given(method("POST"))
            .and(path(ACTIVATE))
            .respond_with(ResponseTemplate::new(200).set_body_json(activated_body()))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path(DEACTIVATE))
            .respond_with(Freed)
            .mount(&server)
            .await;
        new_install_is_granted(&server).await;
        let db = Db::open_in_memory().unwrap();
        let secrets = MemoryStore::default();
        let http = reqwest::Client::new();
        activate(&db, &secrets, &http, &e, SHAPED).await.unwrap();
        deactivate(&db, &secrets, &http, &e).await.unwrap();
        let sent = server.received_requests().await.unwrap();
        assert_eq!(sent.len(), 3);
        let body = |i: usize| serde_json::from_slice::<serde_json::Value>(&sent[i].body).unwrap();
        let asked = |name: &str| {
            let mut pairs = sent[1].url.query_pairs();
            pairs.find(|(k, _)| k == name).unwrap().1.into_owned()
        };
        let uid = body(0)["uid"].as_str().unwrap().to_string();
        assert_eq!(asked("uid"), uid);
        assert_eq!(body(2)["uid"], uid.as_str());
        for key in [
            body(0)["license_key"].as_str().unwrap(),
            &asked("license_key"),
            body(2)["license_key"].as_str().unwrap(),
        ] {
            assert_eq!(key, SHAPED);
        }
        seen.push(uid);
    }
    assert_ne!(seen[0], seen[1]);
}
