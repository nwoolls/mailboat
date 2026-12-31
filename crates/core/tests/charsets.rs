//! Text parts Gmail sends in UTF-8 under an older charset's header, and the
//! bodies cached before the app read them as UTF-8 (marked by
//! `MIGRATION_V28`, and `MIGRATION_V31` for the multi-byte charsets, to be
//! fetched again).

use crate::common;

use base64::Engine;
use common::*;
use mail_core::db::{accounts, store, Db};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::sync::{fetch_body, open_body};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// What the shop's email says, made up.
const TEXT: &str = "Zircon pen\u{a0}× 1";
/// The same text as an older version stored it: decoded a second time.
const TWICE: &str = "Zircon pen\u{c2}\u{a0}\u{c3}\u{2014} 1";

fn setup() -> (Db, MessageId) {
    setup_with(TWICE)
}

/// A meeting note in Japanese, made up.
const JAPANESE: &str = "会議は木曜 3 時から";

/// `stored`: the body as an older version cached it.
fn setup_with(stored: &str) -> (Db, MessageId) {
    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "a@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let t: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&t)).unwrap();
    let m2: MessageId = db
        .conn()
        .query_row(
            "SELECT id FROM messages WHERE gmail_message_id = 'm2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    // Cached by an older version and marked as `MIGRATION_V28` marks it
    // (its own test in `db` checks which bodies it marks).
    db.conn()
        .execute(
            "INSERT INTO message_bodies (message_id, account_id, html, text, fetched_at, parts_version)
             VALUES (?1, ?2, NULL, ?3, 0, 0)",
            rusqlite::params![m2, account, stored],
        )
        .unwrap();
    db.conn()
        .execute(
            "UPDATE messages_fts SET body = ?2 WHERE rowid = ?1",
            rusqlite::params![m2, stored],
        )
        .unwrap();
    (db, m2)
}

/// Gmail's answer: the text part already in UTF-8, its header still
/// naming Latin-1.
fn message() -> serde_json::Value {
    message_in(TEXT, "iso-8859-1")
}

/// `text` in UTF-8, its header naming `charset`.
fn message_in(text: &str, charset: &str) -> serde_json::Value {
    let data = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(text.as_bytes());
    serde_json::json!({
        "id": "m2",
        "threadId": "t1",
        "labelIds": ["INBOX"],
        "snippet": "Zircon pen",
        "internalDate": "1760000500000",
        "payload": {
            "partId": "",
            "mimeType": "text/plain",
            "filename": "",
            "headers": [{ "name": "Content-Type", "value": format!("text/plain; charset={charset}") }],
            "body": { "size": text.len(), "data": data }
        }
    })
}

fn search_text(db: &Db, message: MessageId) -> String {
    db.conn()
        .query_row(
            "SELECT body FROM messages_fts WHERE rowid = ?1",
            [message],
            |r| r.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn a_body_decoded_twice_is_fetched_again_once_and_read_as_utf8() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .and(query_param("format", "full"))
        .respond_with(ResponseTemplate::new(200).set_body_json(message()))
        .expect(1)
        .mount(&server)
        .await;
    let (db, m2) = setup();
    let gmail = client(&server.uri()).0;

    assert!(store::get_body(&db.conn(), m2).unwrap().is_none());
    let body = fetch_body(&db, &gmail, m2).await.unwrap();
    assert_eq!(body.text.as_deref(), Some(TEXT));
    assert_eq!(search_text(&db, m2), TEXT);
    // Cached now: no second request (the mock expects one).
    let again = fetch_body(&db, &gmail, m2).await.unwrap();
    assert_eq!(again.text.as_deref(), Some(TEXT));
}

/// #380: Japanese in UTF-8 under a `Windows-31J` header, cached by an
/// older version decoded as Shift_JIS, reads right once fetched again.
#[tokio::test]
async fn japanese_in_utf8_under_a_shift_jis_header_is_fetched_again_and_read_as_utf8() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .and(query_param("format", "full"))
        .respond_with(ResponseTemplate::new(200).set_body_json(message_in(JAPANESE, "Windows-31J")))
        .expect(1)
        .mount(&server)
        .await;
    let misread = encoding_rs::SHIFT_JIS
        .decode(JAPANESE.as_bytes())
        .0
        .into_owned();
    assert_ne!(misread, JAPANESE);
    let (db, m2) = setup_with(&misread);
    let gmail = client(&server.uri()).0;

    let body = fetch_body(&db, &gmail, m2).await.unwrap();
    assert_eq!(body.text.as_deref(), Some(JAPANESE));
    assert_eq!(search_text(&db, m2), JAPANESE);
    // Cached now: no second request (the mock expects one).
    let again = fetch_body(&db, &gmail, m2).await.unwrap();
    assert_eq!(again.text.as_deref(), Some(JAPANESE));
}

async fn unreachable(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .respond_with(ResponseTemplate::new(503))
        .mount(server)
        .await;
}

#[tokio::test]
async fn a_marked_body_still_opens_when_gmail_cant_be_reached() {
    let server = MockServer::start().await;
    unreachable(&server).await;
    let (db, m2) = setup();
    let gmail = client(&server.uri()).0;

    let body = open_body(&db, &gmail, m2).await.unwrap();
    assert_eq!(body.text.as_deref(), Some(TWICE));
    // Still marked, so the next open tries again.
    assert!(store::get_body(&db.conn(), m2).unwrap().is_none());
}

/// Sync's prefetch uses `fetch_body`: a failed download is an error there,
/// so the account's sync fails and backs off instead of looking done.
#[tokio::test]
async fn fetching_a_marked_body_for_sync_still_fails_when_gmail_cant_be_reached() {
    let server = MockServer::start().await;
    unreachable(&server).await;
    let (db, m2) = setup();
    let gmail = client(&server.uri()).0;
    assert!(fetch_body(&db, &gmail, m2).await.is_err());
}

#[tokio::test]
async fn a_body_never_fetched_still_fails_to_open_when_gmail_cant_be_reached() {
    let server = MockServer::start().await;
    unreachable(&server).await;
    let (db, m2) = setup();
    db.conn()
        .execute("DELETE FROM message_bodies WHERE message_id = ?1", [m2])
        .unwrap();
    let gmail = client(&server.uri()).0;
    assert!(open_body(&db, &gmail, m2).await.is_err());
}
