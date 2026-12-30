//! The license code against Freemius, with a real sandbox key (Freemius's
//! sandbox is the same address and product as the real store).
//! Ignored: run by hand, with the key in a file only you can read, so it's
//! never typed or printed (the tests print install IDs and answers, never the
//! key):
//!
//! ```sh
//! FREEMIUS_PRODUCT=<the product's ID> FREEMIUS_KEY_FILE=~/.freemius-test/paid1.key \
//!   cargo test -p mail-core --test license_live -- --ignored --nocapture --test-threads=1
//! ```
//!
//! Every activation a test makes is deactivated before it ends, so the
//! key's places are free again afterwards.

use mail_core::auth::pinned;
use mail_core::auth::tokens::{MemoryStore, SecretStore};
use mail_core::db::Db;
use mail_core::license::{self, store, Endpoint, LastAnswer, Status};

fn setup() -> (Endpoint, String, reqwest::Client) {
    let product = std::env::var("FREEMIUS_PRODUCT").expect("set FREEMIUS_PRODUCT");
    let file = std::env::var("FREEMIUS_KEY_FILE").expect("set FREEMIUS_KEY_FILE");
    let key = std::fs::read_to_string(file).expect("read FREEMIUS_KEY_FILE");
    assert!(!key.trim().is_empty(), "FREEMIUS_KEY_FILE is empty");
    let endpoint = Endpoint {
        api: store::API.into(),
        organization_id: product,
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
    println!("activated: {s:?}, limit {:?}", r.device_limit);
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
    assert_eq!(secrets.get(store::KEY_SECRET).unwrap(), None);

    // Freemius now refuses the removed activation, the way the app sees a
    // device removed in the customer portal.
    let answer = store::validate(&http, &endpoint, &key, &r.activation_id)
        .await
        .expect("validate");
    println!("removed activation validates as: {answer:?}");
    assert_eq!(answer, store::Answer::Refused);
}

#[tokio::test]
#[ignore]
async fn sandbox_a_fourth_computer_is_refused() {
    let (endpoint, key, http) = setup();
    let mut taken = Vec::new();
    for _ in 0..4 {
        taken.push(store::activate(&http, &endpoint, &key, store::device_label()).await);
    }
    // Before anything can fail the test: a place whose number is lost can be
    // freed only in the customer portal.
    let mut stuck = Vec::new();
    for id in taken.iter().flatten() {
        if let Err(e) = store::deactivate(&http, &endpoint, &key, id).await {
            stuck.push((id, e.to_string()));
        }
    }
    assert!(stuck.is_empty(), "still taken, free by hand: {stuck:?}");
    let fourth = taken.pop().unwrap();
    assert!(taken.iter().all(|t| t.is_ok()), "one of three was refused");
    let err = fourth.expect_err("a fourth activation");
    println!("fourth: kind {}, says: {err}", err.kind());
    assert_eq!(err.kind(), "license");
    assert!(!err.to_string().contains(&key));
}

#[tokio::test]
#[ignore]
async fn sandbox_an_unknown_key_is_not_recognized() {
    let (endpoint, _key, http) = setup();
    let err = store::activate(
        &http,
        &endpoint,
        "sk_MADEUP0000000000000000000000a",
        store::device_label(),
    )
    .await
    .expect_err("a made-up key");
    println!("unknown key: kind {}, says: {err}", err.kind());
    assert_eq!(err.kind(), "license");
}
