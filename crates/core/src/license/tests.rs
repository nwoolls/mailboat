use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::*;
use crate::auth::tokens::MemoryStore;

const KEY: &str = "MADEUP-KEY-0000-1111";
const ORG: &str = "00000000-0000-4000-8000-000000000000";
const ACTIVATION: &str = "11111111-1111-4111-8111-111111111111";

fn endpoint(server: &MockServer) -> Endpoint {
    Endpoint {
        api: server.uri(),
        organization_id: ORG.into(),
    }
}

fn granted_body() -> serde_json::Value {
    serde_json::json!({ "id": "k", "display_key": "****-1111", "status": "granted" })
}

fn rec(granted_at: i64, checked_at: i64, answer: LastAnswer) -> Record {
    Record {
        api: POLAR_API.into(),
        organization_id: ORG.into(),
        activation_id: ACTIVATION.into(),
        display_key: "****-1111".into(),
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
    secrets.set(KEY_SECRET, KEY).unwrap();
    (db, secrets)
}

#[test]
fn the_paid_client_is_used_until_7_days_after_polars_last_yes() {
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

    // Then it ends, saying whether Polar said no.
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
fn polar_is_asked_daily_and_hourly_after_a_failed_try() {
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
fn the_endpoint_comes_only_from_the_build_and_only_over_https() {
    assert_eq!(Endpoint::from_parts(true, None, None), None);
    assert_eq!(
        Endpoint::from_parts(true, Some(POLAR_API), Some("  ")),
        None
    );
    assert_eq!(
        Endpoint::from_parts(true, None, Some(ORG)),
        Some(Endpoint {
            api: POLAR_API.into(),
            organization_id: ORG.into()
        })
    );
    assert_eq!(
        Endpoint::from_parts(true, Some("https://sandbox-api.polar.sh"), Some(ORG))
            .unwrap()
            .api,
        "https://sandbox-api.polar.sh"
    );
    assert_eq!(
        Endpoint::from_parts(true, Some("http://api.polar.sh"), Some(ORG)), // security-ok: checks that a plain-HTTP address is refused
        None
    );
    // A build without the paid client has none, whatever was set.
    assert_eq!(
        Endpoint::from_parts(false, Some(POLAR_API), Some(ORG)),
        None
    );
}

#[tokio::test]
async fn activating_saves_the_key_in_the_keychain_and_the_activation_in_the_database() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/activate"))
        .and(body_partial_json(serde_json::json!({
            "key": KEY,
            "organization_id": ORG,
            "label": polar::device_label(),
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": ACTIVATION,
            "label": polar::device_label(),
            "license_key": granted_body(),
        })))
        .expect(1)
        .mount(&server)
        .await;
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
    assert_eq!(secrets.get(KEY_SECRET).unwrap().as_deref(), Some(KEY));
    let r = record(&db.conn()).unwrap().unwrap();
    assert_eq!(r.activation_id, ACTIVATION);
    assert_eq!(r.display_key, "****-1111");
    assert_eq!(r.api, server.uri());
    assert!(allows_paid_client(&db, Some(&endpoint(&server))));
}

#[tokio::test]
async fn a_refused_activation_saves_nothing_and_never_shows_the_key() {
    for (status, says) in [(403, "as many computers"), (404, "recognized")] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/customer-portal/license-keys/activate"))
            .respond_with(ResponseTemplate::new(status))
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

#[tokio::test]
async fn activating_another_key_frees_the_old_place_once_the_new_one_is_saved() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/activate"))
        .and(body_partial_json(
            serde_json::json!({ "key": "MADEUP-NEW" }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "22222222-2222-4222-8222-222222222222",
            "license_key": granted_body(),
        })))
        .expect(1)
        .mount(&server)
        .await;
    // The old place is freed with the old key.
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/deactivate"))
        .and(body_partial_json(
            serde_json::json!({ "key": KEY, "activation_id": ACTIVATION }),
        ))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    activate(&db, &secrets, &reqwest::Client::new(), &e, "MADEUP-NEW")
        .await
        .unwrap();
    let r = record(&db.conn()).unwrap().unwrap();
    assert_eq!(r.activation_id, "22222222-2222-4222-8222-222222222222");
    assert_eq!(
        secrets.get(KEY_SECRET).unwrap().as_deref(),
        Some("MADEUP-NEW")
    );
}

#[tokio::test]
async fn a_refused_new_key_keeps_the_license_already_here() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/activate"))
        .respond_with(ResponseTemplate::new(403))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/deactivate"))
        .respond_with(ResponseTemplate::new(204))
        .expect(0)
        .mount(&server)
        .await;
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let before = record(&db.conn()).unwrap();
    activate(&db, &secrets, &reqwest::Client::new(), &e, "MADEUP-NEW")
        .await
        .unwrap_err();
    assert_eq!(record(&db.conn()).unwrap(), before);
    assert_eq!(secrets.get(KEY_SECRET).unwrap().as_deref(), Some(KEY));
    assert!(allows_paid_client(&db, Some(&e)));
}

#[tokio::test]
async fn entering_the_same_key_again_checks_it_without_taking_another_place() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/validate"))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/activate"))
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
        .and(path("/v1/customer-portal/license-keys/activate"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": ACTIVATION,
            "license_key": granted_body(),
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/deactivate"))
        .and(body_partial_json(
            serde_json::json!({ "key": KEY, "activation_id": ACTIVATION }),
        ))
        .respond_with(ResponseTemplate::new(204))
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
async fn a_check_records_polars_answer() {
    // Yes: the 7 days start again.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/validate"))
        .and(body_partial_json(serde_json::json!({
            "key": KEY,
            "organization_id": ORG,
            "activation_id": ACTIVATION,
        })))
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
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/validate"))
        .respond_with(ResponseTemplate::new(404))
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

    // An error on Polar's side counts as unreachable, not as a no.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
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
async fn without_a_license_polar_is_never_asked() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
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
async fn a_check_waits_until_one_is_due() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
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
    for answer in [204, 404] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/v1/customer-portal/license-keys/deactivate"))
            .and(body_partial_json(serde_json::json!({
                "key": KEY,
                "organization_id": ORG,
                "activation_id": ACTIVATION,
            })))
            .respond_with(ResponseTemplate::new(answer))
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
async fn deactivating_without_polar_keeps_the_license() {
    let gone = Endpoint {
        api: "http://127.0.0.1:9".into(),
        organization_id: ORG.into(),
    };
    let (db, secrets) = licensed(&gone, DAY, LastAnswer::Granted);
    let err = deactivate(&db, &secrets, &reqwest::Client::new(), &gone)
        .await
        .unwrap_err();
    assert!(!err.to_string().contains(KEY));
    assert!(record(&db.conn()).unwrap().is_some());
    assert_eq!(secrets.get(KEY_SECRET).unwrap().as_deref(), Some(KEY));
}

#[test]
fn deleting_all_data_forgets_the_license() {
    let e = Endpoint {
        api: POLAR_API.into(),
        organization_id: ORG.into(),
    };
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    forget(&db, &secrets).unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn deactivating_without_a_license_forgets_any_key_and_asks_nothing() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(204))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();
    secrets.set(KEY_SECRET, KEY).unwrap();
    deactivate(&db, &secrets, &reqwest::Client::new(), &endpoint(&server))
        .await
        .unwrap();
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}

#[tokio::test]
async fn an_answer_about_a_license_forgotten_or_replaced_meanwhile_is_dropped() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/validate"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(granted_body())
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server)
        .await;
    let http = reqwest::Client::new();

    // Delete all data while Polar answers: the license stays gone.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let (s, ()) = tokio::join!(check(&db, &secrets, &http, &e), async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        forget(&db, &secrets).unwrap();
    });
    assert_eq!(s.unwrap(), Status::None);
    assert_eq!(record(&db.conn()).unwrap(), None);

    // Another key activated meanwhile: its record stays as saved.
    let (db, secrets) = licensed(&e, DAY, LastAnswer::Granted);
    let mut newer = record(&db.conn()).unwrap().unwrap();
    newer.activation_id = "22222222-2222-4222-8222-222222222222".into();
    newer.answer = LastAnswer::Refused;
    let (s, ()) = tokio::join!(check(&db, &secrets, &http, &e), async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        save(&db.conn(), &newer).unwrap();
    });
    assert!(matches!(s.unwrap(), Status::Refused { .. }));
    assert_eq!(record(&db.conn()).unwrap(), Some(newer));
}

#[tokio::test]
async fn a_yes_counts_from_the_latest_time_seen() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .and(path("/v1/customer-portal/license-keys/validate"))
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
fn asking_the_license_records_the_time_so_setting_the_clock_back_doesnt_revive_it() {
    let e = Endpoint {
        api: POLAR_API.into(),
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
async fn a_license_from_another_polar_store_is_neither_honored_nor_sent_there() {
    let server = MockServer::start().await;
    let e = endpoint(&server);
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(granted_body()))
        .expect(0)
        .mount(&server)
        .await;
    let other = Endpoint {
        api: "https://sandbox-api.polar.sh".into(),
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
    // Removing it here only forgets it.
    deactivate(&db, &secrets, &http, &e).await.unwrap();
    assert_eq!(record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);
}
