//! Find in this conversation reads emails nobody has opened
//! (`sync::document_to_search`).

use crate::common;

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use common::*;
use mail_core::db::{accounts, store, Db};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::MessageId;
use mail_core::sync::document_to_search;
use mail_core::CoreError;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn setup(html: &str) -> (Db, MessageId) {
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
    let body = store::StoredBody {
        html: Some(html.into()),
        text: None,
    };
    store::set_body(&mut db.conn(), m2, &body, &[]).unwrap();
    (db, m2)
}

#[tokio::test]
async fn a_cached_email_is_read_without_its_images_or_a_mark_that_it_opened() {
    // Answers nothing: any request would show up below.
    let server = MockServer::start().await;
    let (db, m2) = setup(
        r#"<p>The deposit</p><img src="https://images.x.example/a.png"><img src="cid:logo">"#,
    );
    let gmail = client(&server.uri()).0;
    let document = document_to_search(&db, Ok(gmail), m2).await.unwrap();
    assert!(document.contains("The deposit"));
    assert!(!document.contains(r#"src="https://images.x.example"#));
    assert!(server.received_requests().await.unwrap().is_empty());
    let marked: bool = db
        .conn()
        .query_row(
            "SELECT images_prefetched FROM message_bodies WHERE message_id = ?1",
            [m2],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!marked);
}

#[tokio::test]
async fn a_cached_email_is_read_while_its_account_is_signed_out() {
    let (db, m2) = setup("<p>The deposit</p>");
    let signed_out = || Err(CoreError::Other("signed out".into()));
    assert!(document_to_search(&db, signed_out(), m2).await.is_ok());
    // One marked to be fetched again too: the reader still shows it.
    db.conn()
        .execute(
            "UPDATE message_bodies SET parts_version = 0 WHERE message_id = ?1",
            [m2],
        )
        .unwrap();
    let document = document_to_search(&db, signed_out(), m2).await.unwrap();
    assert!(document.contains("The deposit"));
    db.conn()
        .execute("DELETE FROM message_bodies WHERE message_id = ?1", [m2])
        .unwrap();
    assert!(document_to_search(&db, signed_out(), m2).await.is_err());
}

#[tokio::test]
async fn an_email_not_downloaded_yet_is_asked_for_without_its_attached_images() {
    let server = MockServer::start().await;
    let (db, m2) = setup("<p>Replaced</p>");
    db.conn()
        .execute("DELETE FROM message_bodies WHERE message_id = ?1", [m2])
        .unwrap();
    let html = r#"<p>The balance</p><img src="cid:logo">"#;
    let message = serde_json::json!({
        "id": "m2", "threadId": "t1", "payload": {
            "partId": "", "mimeType": "multipart/related", "headers": [], "body": { "size": 0 },
            "parts": [
                { "partId": "0", "mimeType": "text/html", "headers": [],
                  "body": { "size": html.len(), "data": URL_SAFE_NO_PAD.encode(html) } },
                { "partId": "1", "mimeType": "image/png", "filename": "logo.png",
                  "headers": [{ "name": "Content-ID", "value": "<logo>" }],
                  "body": { "size": 9, "attachmentId": "logo-id" } }
            ]
        }
    });
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(message))
        .mount(&server)
        .await;
    let gmail = client(&server.uri()).0;
    let document = document_to_search(&db, Ok(gmail), m2).await.unwrap();
    assert!(document.contains("The balance"));
    // The email's text, and nothing else.
    let asked = server.received_requests().await.unwrap();
    let paths: Vec<_> = asked.iter().map(|r| r.url.path()).collect();
    assert_eq!(paths, ["/gmail/v1/users/me/messages/m2"]);
}
