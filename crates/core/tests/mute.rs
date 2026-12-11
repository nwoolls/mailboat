//! Mute (`mail_core::mute`): a label of the app's in Gmail, made the first
//! time; muting archives, unmuting only takes the label off; and a reply
//! that syncs into a muted conversation leaves the Inbox before it can
//! notify.

mod common;

use common::*;
use mail_core::actions;
use mail_core::db::{accounts, query, store, Db};
use mail_core::gmail::types::Thread;
use mail_core::gmail::{parse, GmailClient};
use mail_core::model::*;
use mail_core::mute;
use mail_core::CoreError;
use wiremock::matchers::{body_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn add_account(db: &Db) -> AccountId {
    accounts::upsert(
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
    .id
}

/// Fixture thread t1 (two emails, both in the Inbox) with each email's
/// labels replaced.
fn load_t1(db: &Db, account: AccountId, labels: [&[&str]; 2]) -> ThreadId {
    let mut json: serde_json::Value = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    for (message, ids) in json["messages"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(labels)
    {
        message["labelIds"] = serde_json::json!(ids);
    }
    let t: Thread = serde_json::from_value(json).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&t)).unwrap()
}

/// The account's mute label, as Gmail already has it.
fn add_mute_label(db: &Db, account: AccountId) {
    db.conn()
        .execute(
            "INSERT INTO labels (account_id, gmail_label_id, name, kind) VALUES (?1, 'Label_9', ?2, 'user')",
            rusqlite::params![account, mute::LABEL],
        )
        .unwrap();
}

#[tokio::test]
async fn muting_makes_the_label_once_and_archives() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "id": "Label_9", "name": mute::LABEL })),
        )
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": ["Label_9"], "removeLabelIds": ["INBOX"] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(2)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    let t1 = load_t1(&db, a, [&["INBOX"], &["INBOX", "UNREAD"]]);
    let uri = server.uri();
    let gmail_for = |_| Ok::<GmailClient, CoreError>(client(&uri).0);

    let applied = actions::set_muted(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![t1]);
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(summary.muted && !summary.in_inbox);
    // The label is in the cache now, so muting again doesn't make another.
    actions::set_muted(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
}

#[tokio::test]
async fn unmuting_only_takes_the_label_off() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["Label_9"] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    add_mute_label(&db, a);
    let t1 = load_t1(&db, a, [&["Label_9"], &["Label_9"]]);
    let uri = server.uri();
    let gmail_for = |_| Ok::<GmailClient, CoreError>(client(&uri).0);
    assert!(query::thread_summary(&db.conn(), t1).unwrap().muted);

    actions::set_muted(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(
        !summary.muted && !summary.in_inbox,
        "stays archived, as in Gmail"
    );
}

#[tokio::test]
async fn a_reply_in_a_muted_conversation_is_archived_before_it_notifies() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["INBOX"] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    add_mute_label(&db, a);
    // Muted and archived; then a reply (m2) arrives in the Inbox, to
    // everyone (not to this account alone).
    let t1 = load_t1(&db, a, [&["Label_9"], &["INBOX", "UNREAD"]]);
    let (gmail, _) = client(&server.uri());

    let archived = mute::archive_arrivals(&db, &gmail, a, &["m2".into()])
        .await
        .unwrap();
    assert_eq!(archived, vec!["m2".to_string()]);
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(summary.muted && !summary.in_inbox);
    assert!(store::new_inbox_messages(&db.conn(), a, &["m2".into()])
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn arrivals_outside_muted_conversations_are_left_alone() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    // No mute label in the account at all, then one that isn't on t1.
    let t1 = load_t1(&db, a, [&["INBOX"], &["INBOX", "UNREAD"]]);
    let (gmail, _) = client(&server.uri());
    let none = mute::archive_arrivals(&db, &gmail, a, &["m2".into()]).await;
    assert!(none.unwrap().is_empty());
    add_mute_label(&db, a);
    let none = mute::archive_arrivals(&db, &gmail, a, &["m2".into()]).await;
    assert!(none.unwrap().is_empty());
    assert!(query::thread_summary(&db.conn(), t1).unwrap().in_inbox);
}

#[tokio::test]
async fn a_reply_gmail_wont_archive_stays_and_notifies() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    add_mute_label(&db, a);
    let t1 = load_t1(&db, a, [&["Label_9"], &["INBOX", "UNREAD"]]);
    let (gmail, _) = client(&server.uri());
    let archived = mute::archive_arrivals(&db, &gmail, a, &["m2".into()])
        .await
        .unwrap();
    assert!(archived.is_empty());
    assert!(query::thread_summary(&db.conn(), t1).unwrap().in_inbox);
}
