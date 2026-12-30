//! Find in this conversation reads emails nobody has opened
//! (`sync::document_to_search`).

mod common;

use common::*;
use mail_core::db::{accounts, store, Db};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::MessageId;
use mail_core::sync::document_to_search;
use mail_core::CoreError;
use wiremock::MockServer;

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
    db.conn()
        .execute("DELETE FROM message_bodies WHERE message_id = ?1", [m2])
        .unwrap();
    assert!(document_to_search(&db, signed_out(), m2).await.is_err());
}
