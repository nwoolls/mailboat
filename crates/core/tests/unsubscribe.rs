//! Unsubscribing from a mailing list (`mail_core::unsubscribe`): what sync
//! keeps, what the reader is offered, and what each kind does. The
//! one-click request itself is tested in the module, against a stand-in
//! server.

use crate::common;

use common::*;
use mail_core::auth::tokens::MemoryStore;
use mail_core::db::{accounts, query, store, Db};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::unsubscribe::{self, OneClick, Outcome, Unsubscribe, UnsubscribeKind};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn add_account(db: &Db, sub: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email: &format!("{sub}@x.example"),
            display_name: Some("Maya Chen"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

/// Gmail's result for a signature over the list headers (`SIGNED`).
const PASS: (&str, &str) = (
    "Authentication-Results",
    "mx.google.com; dkim=pass header.i=@news.x.example header.s=s1 header.b=Q1w2E3r4; spf=pass",
);
const SIGNED: (&str, &str) = (
    "DKIM-Signature",
    "v=1; a=rsa-sha256; d=news.x.example; s=s1; h=from:subject:list-unsubscribe:list-unsubscribe-post; bh=abc=; b=Q1w2E3r4T5y6U7i8=",
);

/// The fixture thread, with m2 sent by a mailing list carrying `headers`.
fn list_thread(headers: &[(&str, &str)]) -> serde_json::Value {
    let mut t = fixture_json("thread_t1.json");
    let m2 = t["messages"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|m| m["id"] == "m2")
        .unwrap();
    let list = m2["payload"]["headers"].as_array_mut().unwrap();
    for (name, value) in headers {
        list.push(serde_json::json!({ "name": name, "value": value }));
    }
    t
}

fn load(db: &Db, account: AccountId, t: &serde_json::Value) -> ThreadId {
    let t: Thread = serde_json::from_value(t.clone()).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&t)).unwrap()
}

fn message_id(db: &Db, account: AccountId, gmail_id: &str) -> MessageId {
    db.conn()
        .query_row(
            "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
            rusqlite::params![account, gmail_id],
            |r| r.get(0),
        )
        .unwrap()
}

fn state(db: &Db, thread: ThreadId, message: MessageId) -> Unsubscribe {
    query::thread_detail(&db.conn(), thread)
        .unwrap()
        .messages
        .into_iter()
        .find(|m| m.id == message)
        .unwrap()
        .unsubscribe
}

fn label(db: &Db, account: AccountId, message: MessageId, label: &str) {
    let conn = db.conn();
    conn.execute(
        "INSERT OR IGNORE INTO labels (account_id, gmail_label_id, name, kind) VALUES (?1, ?2, ?2, 'system')",
        rusqlite::params![account, label],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO message_labels (account_id, message_id, label_id)
         SELECT ?1, ?2, id FROM labels WHERE account_id = ?1 AND gmail_label_id = ?3",
        rusqlite::params![account, message, label],
    )
    .unwrap();
}

fn offered(kind: UnsubscribeKind) -> Unsubscribe {
    Unsubscribe::Offered { kind }
}

#[test]
fn sync_keeps_the_list_headers_and_the_reader_is_offered_the_best_kind() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let thread = load(
        &db,
        a,
        &list_thread(&[
            PASS,
            SIGNED,
            (
                "List-Unsubscribe",
                "<mailto:leave@news.x.example>, <https://news.x.example/u?t=1>",
            ),
            ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click"),
        ]),
    );
    let (m1, m2) = (message_id(&db, a, "m1"), message_id(&db, a, "m2"));
    assert_eq!(state(&db, thread, m2), offered(UnsubscribeKind::OneClick));
    // Read with the headers, and not from a list: nothing, and known.
    assert_eq!(state(&db, thread, m1), Unsubscribe::None);
}

#[test]
fn nothing_is_offered_in_spam_or_trash_or_for_unauthenticated_mail() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let headers = [("List-Unsubscribe", "<https://news.x.example/u>")];
    let thread = load(&db, a, &list_thread(&headers));
    let m2 = message_id(&db, a, "m2");
    assert_eq!(state(&db, thread, m2), Unsubscribe::None, "no dkim=pass");

    let thread = load(&db, a, &list_thread(&[headers[0], PASS, SIGNED]));
    assert_eq!(state(&db, thread, m2), offered(UnsubscribeKind::Website));
    for box_ in ["SPAM", "TRASH"] {
        label(&db, a, m2, box_);
        assert_eq!(state(&db, thread, m2), Unsubscribe::None, "{box_}");
        db.conn()
            .execute("DELETE FROM message_labels WHERE message_id = ?1", [m2])
            .unwrap();
    }
}

#[tokio::test]
async fn an_email_synced_before_is_asked_once() {
    let server = MockServer::start().await;
    let t = list_thread(&[
        PASS,
        SIGNED,
        ("List-Unsubscribe", "<mailto:leave@news.x.example>"),
    ]);
    let m2_json = t["messages"][1].clone();
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .and(query_param("format", "metadata"))
        .and(query_param("metadataHeaders", "List-Unsubscribe"))
        .and(query_param("metadataHeaders", "Authentication-Results"))
        .and(query_param("metadataHeaders", "DKIM-Signature"))
        .respond_with(ResponseTemplate::new(200).set_body_json(m2_json))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let thread = load(&db, a, &fixture_json("thread_t1.json"));
    let m2 = message_id(&db, a, "m2");
    db.conn()
        .execute("UPDATE messages SET list_json = NULL WHERE id = ?1", [m2])
        .unwrap();
    assert_eq!(state(&db, thread, m2), Unsubscribe::Unknown);
    let (gmail, _) = client(&server.uri());
    for _ in 0..2 {
        let now = unsubscribe::fill(&db, &gmail, m2).await.unwrap();
        assert_eq!(now, offered(UnsubscribeKind::Email));
    }
    assert_eq!(state(&db, thread, m2), offered(UnsubscribeKind::Email));
    // A later sync read without the headers keeps what's known.
    let mut incoming = parse::thread_to_incoming(&serde_json::from_value(t).unwrap());
    for m in &mut incoming.messages {
        m.list = None;
    }
    store::upsert_thread(&mut db.conn(), a, &incoming).unwrap();
    assert_eq!(state(&db, thread, m2), offered(UnsubscribeKind::Email));
}

#[tokio::test]
async fn an_answer_with_no_headers_leaves_it_unknown() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m2"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "id": "m2", "threadId": "t1" })),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let thread = load(&db, a, &fixture_json("thread_t1.json"));
    let m2 = message_id(&db, a, "m2");
    db.conn()
        .execute("UPDATE messages SET list_json = NULL WHERE id = ?1", [m2])
        .unwrap();
    let (gmail, _) = client(&server.uri());
    assert!(unsubscribe::fill(&db, &gmail, m2).await.is_err());
    assert_eq!(state(&db, thread, m2), Unsubscribe::Unknown);
}

async fn mount_send(server: &MockServer) {
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            serde_json::json!({ "id": "sent1", "threadId": "t9", "labelIds": ["SENT"] }),
        ))
        .expect(1)
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/threads/t9"))
        .respond_with(ResponseTemplate::new(404))
        .mount(server)
        .await;
}

#[tokio::test]
async fn the_email_kind_sends_from_the_account_and_remembers_the_list_for_that_account_only() {
    let server = MockServer::start().await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    let t = list_thread(&[
        PASS,
        SIGNED,
        (
            "List-Unsubscribe",
            "<mailto:leave@news.x.example?subject=Remove%20me>",
        ),
        ("List-Id", "Harbor Weekly <weekly.news.x.example>"),
    ]);
    let (ta, tb) = (load(&db, a, &t), load(&db, b, &t));
    let (ma, mb) = (message_id(&db, a, "m2"), message_id(&db, b, "m2"));
    let (gmail, _) = client(&server.uri());
    let outcome = unsubscribe::run(
        &db,
        &gmail,
        &MemoryStore::default(),
        &OneClick::new().unwrap(),
        ma,
    )
    .await
    .unwrap();
    assert_eq!(outcome, Outcome::Unsubscribed);

    let requests = server.received_requests().await.unwrap();
    let send = requests
        .iter()
        .find(|r| r.url.path().ends_with("/messages/send"))
        .unwrap();
    let body = String::from_utf8_lossy(&send.body);
    assert!(body.contains("To: <leave@news.x.example>"), "{body}");
    assert!(body.contains("Subject: Remove me"), "{body}");
    assert!(body.contains("a@x.example"), "{body}");

    assert!(matches!(state(&db, ta, ma), Unsubscribe::Done { .. }));
    // The same list in another account is that account's to leave.
    assert_eq!(state(&db, tb, mb), offered(UnsubscribeKind::Email));
}

#[tokio::test]
async fn the_website_kind_hands_back_the_page_and_isnt_remembered() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let thread = load(
        &db,
        a,
        &list_thread(&[
            PASS,
            SIGNED,
            ("List-Unsubscribe", "<https://news.x.example/u?t=1>"),
        ]),
    );
    let m2 = message_id(&db, a, "m2");
    let server = MockServer::start().await;
    let (gmail, _) = client(&server.uri());
    let outcome = unsubscribe::run(
        &db,
        &gmail,
        &MemoryStore::default(),
        &OneClick::new().unwrap(),
        m2,
    )
    .await
    .unwrap();
    assert_eq!(
        outcome,
        Outcome::Website("https://news.x.example/u?t=1".into())
    );
    assert_eq!(state(&db, thread, m2), offered(UnsubscribeKind::Website));
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn nothing_is_done_for_an_email_in_spam_or_trash() {
    for box_ in ["SPAM", "TRASH"] {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        load(
            &db,
            a,
            &list_thread(&[
                PASS,
                SIGNED,
                ("List-Unsubscribe", "<mailto:leave@news.x.example>"),
            ]),
        );
        let m2 = message_id(&db, a, "m2");
        label(&db, a, m2, box_);
        let server = MockServer::start().await;
        let (gmail, _) = client(&server.uri());
        let result = unsubscribe::run(
            &db,
            &gmail,
            &MemoryStore::default(),
            &OneClick::new().unwrap(),
            m2,
        )
        .await;
        assert!(result.is_err(), "{box_}");
        assert!(
            server.received_requests().await.unwrap().is_empty(),
            "{box_}"
        );
    }
}
