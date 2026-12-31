//! Token refresh against a mock Google token endpoint.

use crate::common;

use common::http;
use std::sync::Arc;

use mail_core::auth::tokens::refresh_token_key;
use mail_core::auth::{AccountTokens, MemoryStore, OAuthClientConfig, SecretStore};
use mail_core::gmail::TokenSource;
use mail_core::CoreError;
use wiremock::matchers::{body_string_contains, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn config(server: &MockServer) -> OAuthClientConfig {
    let mut c = OAuthClientConfig::google("cid".into(), "secret".into());
    c.token_uri = format!("{}/token", server.uri());
    c
}

#[tokio::test]
async fn refreshes_caches_and_stores_rotated_token() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .and(body_string_contains("grant_type=refresh_token"))
        .and(body_string_contains("refresh_token=r1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "access_token": "a1", "expires_in": 3599, "token_type": "Bearer", "refresh_token": "r2"
        })))
        .expect(1)
        .mount(&server)
        .await;
    let secrets = Arc::new(MemoryStore::default());
    secrets.set(&refresh_token_key("sub-1"), "r1").unwrap();
    let tokens = AccountTokens::new(http(), config(&server), secrets.clone(), "sub-1");

    assert_eq!(tokens.access_token().await.unwrap(), "a1");
    // Second call uses the cache (the mock expects exactly one request).
    assert_eq!(tokens.access_token().await.unwrap(), "a1");
    assert_eq!(
        secrets.get(&refresh_token_key("sub-1")).unwrap().as_deref(),
        Some("r2")
    );
}

#[tokio::test]
async fn revoked_refresh_token_is_an_auth_error() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
            "error": "invalid_grant", "error_description": "Token has been expired or revoked."
        })))
        .mount(&server)
        .await;
    let secrets = Arc::new(MemoryStore::default());
    secrets.set(&refresh_token_key("sub-1"), "r1").unwrap();
    let tokens = AccountTokens::new(http(), config(&server), secrets, "sub-1");
    assert!(matches!(
        tokens.access_token().await,
        Err(CoreError::Auth(_))
    ));
}

/// A refresh token from another OAuth client (the client file was swapped
/// for another project's) asks to sign in again rather than failing as a
/// setup error.
#[tokio::test]
async fn refresh_token_from_another_client_is_an_auth_error() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
            "error": "unauthorized_client", "error_description": "Unauthorized"
        })))
        .mount(&server)
        .await;
    let secrets = Arc::new(MemoryStore::default());
    secrets.set(&refresh_token_key("sub-1"), "r1").unwrap();
    let tokens = AccountTokens::new(http(), config(&server), secrets, "sub-1");
    let e = tokens.access_token().await.unwrap_err();
    assert!(matches!(e, CoreError::Auth(_)), "{e:?}");
    assert!(e.to_string().contains("unauthorized_client"), "{e}");
}

#[tokio::test]
async fn missing_keychain_entry_is_an_auth_error() {
    let server = MockServer::start().await;
    let tokens = AccountTokens::new(
        http(),
        config(&server),
        Arc::new(MemoryStore::default()),
        "sub-x",
    );
    assert!(matches!(
        tokens.access_token().await,
        Err(CoreError::Auth(_))
    ));
}

#[tokio::test]
async fn code_exchange_sends_pkce_verifier_and_secret() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .and(body_string_contains("grant_type=authorization_code"))
        .and(body_string_contains("code_verifier=ver"))
        .and(body_string_contains("client_secret=secret"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "access_token": "a", "expires_in": 3599, "token_type": "Bearer", "refresh_token": "r"
        })))
        .mount(&server)
        .await;
    let t = mail_core::auth::oauth::exchange_code(
        &http(),
        &config(&server),
        "code",
        oauth2::PkceCodeVerifier::new("ver".into()),
        "http://127.0.0.1:1",
    )
    .await
    .unwrap();
    assert_eq!(t.refresh_token.as_deref(), Some("r"));
}

/// In a code exchange, `unauthorized_client` means the client itself can't
/// sign in, which signing in again won't fix: it stays a setup error.
#[tokio::test]
async fn unauthorized_client_in_a_code_exchange_is_a_setup_error() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
            "error": "unauthorized_client", "error_description": "Unauthorized"
        })))
        .mount(&server)
        .await;
    let e = mail_core::auth::oauth::exchange_code(
        &http(),
        &config(&server),
        "code",
        oauth2::PkceCodeVerifier::new("ver".into()),
        "http://127.0.0.1:1",
    )
    .await
    .unwrap_err();
    assert!(matches!(e, CoreError::Config(_)), "{e:?}");
}

/// Counts keychain reads, to prove the refresh token is read once per run.
#[derive(Default)]
struct CountingStore {
    inner: MemoryStore,
    reads: std::sync::atomic::AtomicUsize,
}

impl SecretStore for CountingStore {
    fn get(&self, key: &str) -> mail_core::Result<Option<String>> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.get(key)
    }
    fn set(&self, key: &str, value: &str) -> mail_core::Result<()> {
        self.inner.set(key, value)
    }
    fn delete(&self, key: &str) -> mail_core::Result<()> {
        self.inner.delete(key)
    }
}

#[tokio::test]
async fn keychain_is_read_once_per_run() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            // Already "expired" so every call refreshes.
            "access_token": "a", "expires_in": 0, "token_type": "Bearer"
        })))
        .mount(&server)
        .await;
    let secrets = Arc::new(CountingStore::default());
    secrets.set(&refresh_token_key("sub-1"), "r1").unwrap();
    let tokens = AccountTokens::new(http(), config(&server), secrets.clone(), "sub-1");
    for _ in 0..3 {
        tokens.access_token().await.unwrap();
    }
    assert_eq!(
        server.received_requests().await.unwrap().len(),
        3,
        "refreshed each time"
    );
    assert_eq!(
        secrets.reads.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "but read the keychain once"
    );
}

/// A keychain whose deletes fail (locked, or the owner said no).
#[derive(Default)]
struct StuckStore {
    inner: MemoryStore,
    stuck: std::sync::atomic::AtomicBool,
}

impl SecretStore for StuckStore {
    fn get(&self, key: &str) -> mail_core::Result<Option<String>> {
        self.inner.get(key)
    }
    fn set(&self, key: &str, value: &str) -> mail_core::Result<()> {
        self.inner.set(key, value)
    }
    fn delete(&self, key: &str) -> mail_core::Result<()> {
        if self.stuck.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(mail_core::CoreError::Keychain(
                "the keychain said no".into(),
            ));
        }
        self.inner.delete(key)
    }
}

/// Code review R4-05: removing an account deleted it before its refresh
/// token, so a keychain that failed left the token behind with nothing
/// left to say which one it was. The account stays until the token goes.
#[test]
fn a_failed_keychain_delete_keeps_the_account_to_try_again() {
    use mail_core::auth::tokens::remove_account;
    use mail_core::db::{accounts, Db};

    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-r",
            email: "me@example.com",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let secrets = StuckStore::default();
    secrets.set(&refresh_token_key("sub-r"), "r").unwrap();
    secrets
        .stuck
        .store(true, std::sync::atomic::Ordering::SeqCst);

    assert!(remove_account(&db, &secrets, account, std::path::Path::new("images")).is_err());
    assert!(
        accounts::get(&db.conn(), account).is_ok(),
        "the account is kept"
    );
    assert_eq!(
        secrets.get(&refresh_token_key("sub-r")).unwrap().as_deref(),
        Some("r")
    );

    // Trying again once the keychain works removes both.
    secrets
        .stuck
        .store(false, std::sync::atomic::Ordering::SeqCst);
    remove_account(&db, &secrets, account, std::path::Path::new("images")).unwrap();
    assert!(accounts::get(&db.conn(), account).is_err());
    assert_eq!(secrets.get(&refresh_token_key("sub-r")).unwrap(), None);
}

/// Code review R5-05: a token endpoint's failure text (its description,
/// an error code it made up, a value quoted by the parser) went into the
/// error and so into the sync log ("sync failed: …"). Only fixed text
/// goes now, with the standard OAuth code when it's one.
#[tokio::test]
async fn token_endpoint_text_stays_out_of_the_error() {
    let marker = "CONFIDENTIALMAILMARKER";
    let answers = [
        (
            502,
            serde_json::json!({ "error": "server_error", "error_description": marker }),
        ),
        (
            400,
            serde_json::json!({ "error": "invalid_grant", "error_description": marker }),
        ),
        (
            400,
            serde_json::json!({ "error": marker, "error_description": "x" }),
        ),
        (
            200,
            serde_json::json!({ "access_token": "a", "token_type": "Bearer", "expires_in": marker }),
        ),
    ];
    for (status, body) in answers {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/token"))
            .respond_with(ResponseTemplate::new(status).set_body_json(body.clone()))
            .mount(&server)
            .await;
        let secrets = Arc::new(MemoryStore::default());
        secrets.set(&refresh_token_key("sub-e"), "r").unwrap();
        let tokens = AccountTokens::new(http(), config(&server), secrets, "sub-e");
        let e = tokens.access_token().await.unwrap_err();
        let text = e.to_string();
        assert!(!text.contains(marker), "HTTP {status} {body}: {text}");
        if body["error"] == "invalid_grant" {
            assert!(
                matches!(e, CoreError::Auth(_)),
                "still asks to sign in again: {e:?}"
            );
            assert!(text.contains("invalid_grant"), "{text}");
        }
    }
}

/// Removing an account ends its grant at Google, best effort: the refresh
/// token goes in the request body, a token Google no longer knows (400)
/// counts as done, and a refusal or no network reports "not revoked"
/// without failing.
#[tokio::test]
async fn removing_an_account_revokes_its_refresh_token_at_google() {
    use mail_core::auth::tokens::revoke_refresh_token;
    use mail_core::db::{accounts, Db};

    let db = Db::open_in_memory().unwrap();
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-v",
            email: "me@example.com",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap();
    let account = accounts::list(&db.conn()).unwrap()[0].id;
    let secrets = MemoryStore::default();
    let http = http();

    // No token in the keychain: nothing to revoke, nothing to report.
    let server = MockServer::start().await;
    let endpoint = format!("{}/revoke", server.uri());
    assert!(revoke_refresh_token(&db, &secrets, &http, &endpoint, account).await);

    secrets
        .set(&refresh_token_key("sub-v"), "the-refresh-token")
        .unwrap();
    for (status, revoked) in [(200, true), (400, true), (500, false), (403, false)] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/revoke"))
            .and(body_string_contains("token=the-refresh-token"))
            .respond_with(ResponseTemplate::new(status))
            .expect(1)
            .mount(&server)
            .await;
        let endpoint = format!("{}/revoke", server.uri());
        assert_eq!(
            revoke_refresh_token(&db, &secrets, &http, &endpoint, account).await,
            revoked,
            "HTTP {status}"
        );
    }

    // Offline: the address answers nothing.
    assert!(
        !revoke_refresh_token(&db, &secrets, &http, "http://127.0.0.1:9/revoke", account).await
    );
    // The address the app uses is Google's, over HTTPS.
    assert_eq!(
        mail_core::auth::oauth::GOOGLE_REVOKE_URI,
        "https://oauth2.googleapis.com/revoke"
    );
}

/// Removing an account with a stored token asks Google to revoke it, and a
/// revoke that fails (a refusal, no network) never keeps the account: the
/// removal goes ahead and says it wasn't confirmed. With no endpoint (the
/// demo) nothing is asked. None of it needs the OAuth client file.
#[tokio::test]
async fn removal_goes_ahead_whether_or_not_google_confirms_the_revoke() {
    use mail_core::auth::tokens::remove_account_revoking;
    use mail_core::db::{accounts, Db};

    let http = http();
    let images = std::path::Path::new("no-images-here");
    // (status of Google's answer or None for the demo, whether it's confirmed, requests expected)
    for (answer, confirmed, requests) in [
        (Some(200), true, 1),
        (Some(400), true, 1),
        (Some(500), false, 1),
        (None, true, 0),
    ] {
        let db = Db::open_in_memory().unwrap();
        let account = accounts::upsert(
            &db.conn(),
            &accounts::NewAccount {
                google_sub: "sub-w",
                email: "me@example.com",
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id;
        let secrets = MemoryStore::default();
        secrets
            .set(&refresh_token_key("sub-w"), "the-token")
            .unwrap();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/revoke"))
            .and(body_string_contains("token=the-token"))
            .respond_with(ResponseTemplate::new(answer.unwrap_or(200)))
            .expect(requests)
            .mount(&server)
            .await;
        let endpoint = answer.map(|_| format!("{}/revoke", server.uri()));
        let revoked =
            remove_account_revoking(&db, &secrets, &http, endpoint.as_deref(), account, images)
                .await
                .unwrap();
        assert_eq!(revoked, confirmed, "answer {answer:?}");
        assert!(
            accounts::get(&db.conn(), account).is_err(),
            "the account is gone"
        );
        assert_eq!(secrets.get(&refresh_token_key("sub-w")).unwrap(), None);
    }
}

/// Switching route (docs/PAID.md → Switching route): an account moves to
/// the other client, refuses to sync until it signs in there, and the
/// sign-in that ends the move asks Google to revoke the old client's token,
/// never the new one. Moving back before signing in cancels the move.
#[tokio::test]
async fn a_moving_account_waits_for_its_sign_in_which_revokes_the_old_one() {
    use mail_core::auth::tokens::{save_sign_in, MOVING};
    use mail_core::db::{accounts, Db};

    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-m",
            email: "maya@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let secrets = Arc::new(MemoryStore::default());
    secrets
        .set(&refresh_token_key("sub-m"), "own-refresh-token")
        .unwrap();
    let http = http();

    // Moving and back again: the saved sign-in is the own client's still.
    accounts::start_move_all(&db.conn(), "paid").unwrap();
    assert!(accounts::get(&db.conn(), account).unwrap().moving);
    accounts::start_move_all(&db.conn(), "default").unwrap();
    let back = accounts::get(&db.conn(), account).unwrap();
    assert!(!back.moving);
    assert_eq!(back.oauth_client, "default");

    // Moving for real: the account's client is the new one, and its tokens
    // refuse without asking Google (nothing listens at that address).
    accounts::start_move_all(&db.conn(), "paid").unwrap();
    // A second switch the same way keeps the client the token belongs to.
    accounts::start_move_all(&db.conn(), "paid").unwrap();
    assert_eq!(
        accounts::moving_from(&db.conn(), account)
            .unwrap()
            .as_deref(),
        Some("default")
    );
    let moved = accounts::get(&db.conn(), account).unwrap();
    assert_eq!(moved.oauth_client, "paid");
    let mut config =
        OAuthClientConfig::google("456-own.apps.googleusercontent.com".into(), "s".into());
    config.token_uri = "http://127.0.0.1:9/token".into();
    let tokens = AccountTokens::new(http.clone(), config, secrets.clone(), "sub-m").moving(true);
    match tokens.access_token().await {
        Err(CoreError::Auth(message)) => assert_eq!(message, MOVING),
        other => panic!("expected the moving refusal, got {other:?}"),
    }

    // Signing in on the new client: the new token is saved, the old one
    // is revoked, and the move is over.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/revoke"))
        .and(body_string_contains("token=own-refresh-token"))
        .respond_with(ResponseTemplate::new(200))
        .expect(1)
        .mount(&server)
        .await;
    let endpoint = format!("{}/revoke", server.uri());
    let revoked = save_sign_in(
        &db,
        secrets.as_ref(),
        &http,
        &endpoint,
        "sub-m",
        "paid-token",
    )
    .await
    .unwrap();
    assert!(revoked);
    assert_eq!(
        secrets.get(&refresh_token_key("sub-m")).unwrap().as_deref(),
        Some("paid-token")
    );
    assert!(!accounts::get(&db.conn(), account).unwrap().moving);

    // Signing in again later revokes nothing: there's no move (the mock
    // above allows only the one request).
    assert!(save_sign_in(
        &db,
        secrets.as_ref(),
        &http,
        &endpoint,
        "sub-m",
        "paid-token-2"
    )
    .await
    .unwrap());
    // Nor does a new account's first sign-in.
    assert!(
        save_sign_in(&db, secrets.as_ref(), &http, &endpoint, "sub-new", "t")
            .await
            .unwrap()
    );
}

/// A refresh on an old client (a request still holding it as the route
/// switched) never writes its rotated token over a newer sign-in saved
/// meanwhile.
#[tokio::test]
async fn a_rotated_token_never_replaces_a_newer_sign_in() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/token"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "access_token": "a1", "expires_in": 3599, "token_type": "Bearer", "refresh_token": "r2"
        })))
        .mount(&server)
        .await;
    let secrets = Arc::new(MemoryStore::default());
    secrets.set(&refresh_token_key("sub-1"), "r1").unwrap();
    let tokens = AccountTokens::new(http(), config(&server), secrets.clone(), "sub-1");
    // The first refresh reads r1 and keeps the rotated r2, as before.
    tokens.access_token().await.unwrap();
    assert_eq!(
        secrets.get(&refresh_token_key("sub-1")).unwrap().as_deref(),
        Some("r2")
    );
    // A new sign-in is saved; the old client refreshes again.
    secrets
        .set(&refresh_token_key("sub-1"), "new-sign-in")
        .unwrap();
    tokens.invalidate().await;
    tokens.access_token().await.unwrap();
    assert_eq!(
        secrets.get(&refresh_token_key("sub-1")).unwrap().as_deref(),
        Some("new-sign-in")
    );
}

/// A keychain that won't save the new sign-in leaves the account moving,
/// with nothing revoked: signing in again finishes it.
#[tokio::test]
async fn a_new_sign_in_that_cant_be_saved_keeps_the_move() {
    use mail_core::auth::tokens::save_sign_in;
    use mail_core::db::{accounts, Db};

    struct NoSaving(MemoryStore);
    impl SecretStore for NoSaving {
        fn get(&self, key: &str) -> mail_core::Result<Option<String>> {
            self.0.get(key)
        }
        fn set(&self, _: &str, _: &str) -> mail_core::Result<()> {
            Err(CoreError::Keychain("locked".into()))
        }
        fn delete(&self, key: &str) -> mail_core::Result<()> {
            self.0.delete(key)
        }
    }

    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-k",
            email: "jordan@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let store = MemoryStore::default();
    store.set(&refresh_token_key("sub-k"), "own-token").unwrap();
    let secrets = NoSaving(store);
    accounts::start_move_all(&db.conn(), "paid").unwrap();
    // Nothing listens there: a revoke attempt would fail the test below.
    let err = save_sign_in(
        &db,
        &secrets,
        &http(),
        "http://127.0.0.1:9/revoke",
        "sub-k",
        "paid-token",
    )
    .await;
    assert!(err.is_err());
    assert_eq!(
        accounts::moving_from(&db.conn(), account)
            .unwrap()
            .as_deref(),
        Some("default")
    );
    assert_eq!(
        secrets.get(&refresh_token_key("sub-k")).unwrap().as_deref(),
        Some("own-token")
    );
}
