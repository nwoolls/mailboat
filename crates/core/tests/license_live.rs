//! The license code against Polar's sandbox, with a real sandbox key.
//! Ignored: run by hand, with the key on the clipboard so it's never typed
//! or printed (the tests print activation IDs and answers, never the key):
//!
//! ```sh
//! POLAR_SANDBOX_ORG=<the sandbox organization's ID> POLAR_SANDBOX_KEY="$(pbpaste)" \
//!   cargo test -p mail-core --test license_live -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Every activation a test makes is deactivated before it ends, so the
//! key's places are free again afterwards.

use mail_core::auth::pinned;
use mail_core::auth::tokens::{MemoryStore, SecretStore};
use mail_core::db::Db;
use mail_core::license::{self, polar, Endpoint, LastAnswer, Status, KEY_SECRET};

const SANDBOX: &str = "https://sandbox-api.polar.sh";

fn setup() -> (Endpoint, String, reqwest::Client) {
    let org = std::env::var("POLAR_SANDBOX_ORG").expect("set POLAR_SANDBOX_ORG");
    let key = std::env::var("POLAR_SANDBOX_KEY").expect("set POLAR_SANDBOX_KEY");
    assert!(!key.trim().is_empty(), "POLAR_SANDBOX_KEY is empty");
    let endpoint = Endpoint {
        api: SANDBOX.into(),
        organization_id: org,
    };
    // The client the app uses: Mozilla's roots only, no redirects.
    let http = pinned::client().expect("pinned client");
    (endpoint, key.trim().to_string(), http)
}

#[tokio::test]
#[ignore]
async fn sandbox_activate_check_again_and_deactivate() {
    let (endpoint, key, http) = setup();
    let db = Db::open_in_memory().unwrap();
    let secrets = MemoryStore::default();

    let s = license::activate(&db, &secrets, &http, &endpoint, &key)
        .await
        .expect("activate");
    let r = license::record(&db.conn()).unwrap().expect("a record");
    println!("activated: {s:?}, display key {}", r.display_key);
    assert!(matches!(s, Status::Active { .. }));
    assert!(!r.display_key.contains(&key));

    let s = license::check(&db, &secrets, &http, &endpoint)
        .await
        .expect("check");
    println!("checked: {s:?}");
    assert!(matches!(s, Status::Active { .. }));
    assert_eq!(
        license::record(&db.conn()).unwrap().unwrap().answer,
        LastAnswer::Granted
    );

    // The same key again: checked, not counted twice.
    license::activate(&db, &secrets, &http, &endpoint, &key)
        .await
        .expect("same key again");
    let again = license::record(&db.conn()).unwrap().unwrap();
    println!(
        "same key again keeps activation: {}",
        again.activation_id == r.activation_id
    );
    assert_eq!(again.activation_id, r.activation_id);

    license::deactivate(&db, &secrets, &http, &endpoint)
        .await
        .expect("deactivate");
    assert_eq!(license::record(&db.conn()).unwrap(), None);
    assert_eq!(secrets.get(KEY_SECRET).unwrap(), None);

    // Polar now refuses the removed activation, the way the app sees a
    // device removed in the customer portal.
    let answer = polar::validate(&http, &endpoint, &key, &r.activation_id)
        .await
        .expect("validate");
    println!("removed activation validates as: {answer:?}");
    assert_eq!(answer, polar::Answer::Refused);
}

#[tokio::test]
#[ignore]
async fn sandbox_a_fourth_computer_is_refused() {
    let (endpoint, key, http) = setup();
    let mut ids = Vec::new();
    for _ in 0..3 {
        let a = polar::activate(&http, &endpoint, &key, polar::device_label())
            .await
            .expect("one of three");
        ids.push(a.activation_id);
    }
    let fourth = polar::activate(&http, &endpoint, &key, polar::device_label()).await;
    for id in &ids {
        polar::deactivate(&http, &endpoint, &key, id)
            .await
            .expect("cleanup");
    }
    let err = fourth.expect_err("a fourth activation");
    println!("fourth: kind {}, says: {err}", err.kind());
    assert_eq!(err.kind(), "license");
    assert!(!err.to_string().contains(&key));
}

#[tokio::test]
#[ignore]
async fn sandbox_an_unknown_key_is_not_recognized() {
    let (endpoint, _key, http) = setup();
    let err = polar::activate(
        &http,
        &endpoint,
        "MADEUP-00000000-0000-0000-0000-000000000000",
        polar::device_label(),
    )
    .await
    .expect_err("a made-up key");
    println!("unknown key: kind {}, says: {err}", err.kind());
    assert_eq!(err.kind(), "license");
}
