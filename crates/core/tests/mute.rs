//! Mute (`mail_core::mute`): a label of the app's in Gmail, made the first
//! time; muting archives, unmuting only takes the label off; and a reply
//! that syncs into a muted conversation leaves the Inbox before it can
//! notify.

use crate::common;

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
    // Undo moves it back to the Inbox because it was there.
    let before = &applied.before[..];
    assert!(matches!(before, [b] if b.thread == t1 && b.in_inbox && !b.muted));
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(summary.muted && !summary.in_inbox);
    // The label is in the cache now, so muting again doesn't make another.
    let again = actions::set_muted(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert!(matches!(&again.before[..], [b] if !b.in_inbox && b.muted));
}

/// With no mute label in the account nothing is sent, and `before` says it
/// wasn't muted, so Undo leaves it alone rather than muting it.
#[tokio::test]
async fn unmuting_where_nothing_is_muted_says_so() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    let t1 = load_t1(&db, a, [&["INBOX"], &["INBOX"]]);
    let gmail_for = |_| -> Result<GmailClient, CoreError> { unreachable!("nothing to send") };
    let applied = actions::set_muted(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![t1]);
    assert!(matches!(&applied.before[..], [b] if b.thread == t1 && !b.muted));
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
    // Only the new email leaves the Inbox, never the whole conversation.
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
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
    // A refusal Gmail means (not one retried): the request is made, once.
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
        .respond_with(ResponseTemplate::new(400))
        .expect(1)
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
    let notified = store::new_inbox_messages(&db.conn(), a, &["m2".into()]).unwrap();
    assert_eq!(notified.len(), 1, "it notifies as any other");
}

#[tokio::test]
async fn a_reply_deleted_in_gmail_meanwhile_is_quiet() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
        .respond_with(ResponseTemplate::new(404))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    add_mute_label(&db, a);
    load_t1(&db, a, [&["Label_9"], &["INBOX", "UNREAD"]]);
    let (gmail, _) = client(&server.uri());
    let quiet = mute::archive_arrivals(&db, &gmail, a, &["m2".into()])
        .await
        .unwrap();
    assert_eq!(quiet, vec!["m2".to_string()]);
}

#[tokio::test]
async fn a_reply_a_filter_kept_out_of_the_inbox_is_quiet_without_a_request() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db);
    add_mute_label(&db, a);
    // A Gmail filter skipped the Inbox: nothing to archive, but under
    // "All new mail" it still mustn't notify.
    load_t1(&db, a, [&["Label_9"], &["UNREAD"]]);
    let (gmail, _) = client(&server.uri());
    let quiet = mute::archive_arrivals(&db, &gmail, a, &["m2".into()])
        .await
        .unwrap();
    assert_eq!(quiet, vec!["m2".to_string()]);
}

mod sync_pass {
    use super::*;
    use mail_core::sync::{SyncConfig, SyncEngine, SyncKind, SyncProgress};
    use std::collections::HashMap;

    fn initial_batch() -> BatchResponder {
        BatchResponder(HashMap::from([
            ("t1", "thread_t1.json"),
            ("t2", "thread_t2.json"),
            ("t4", "thread_t4.json"),
        ]))
    }

    async fn run(db: &Db, server: &MockServer, account: AccountId) -> mail_core::sync::SyncOutcome {
        let (gmail, _) = client(&server.uri());
        let cfg = SyncConfig {
            body_prefetch: 0,
            ..SyncConfig::default()
        };
        let progress = |_: SyncProgress| {};
        SyncEngine {
            db,
            gmail: &gmail,
            account,
            config: &cfg,
            progress: &progress,
        }
        .run()
        .await
        .unwrap()
    }

    /// A muted conversation (t9) gets two replies in one pass: one to
    /// everyone (m92), which leaves the Inbox and doesn't notify, and one to
    /// this account alone (m93), which stays and notifies, as in Gmail.
    #[tokio::test]
    async fn a_sync_archives_the_muted_reply_and_keeps_the_one_sent_to_you() {
        let server = MockServer::start().await;
        mount_mailbox(&server).await;
        Mock::given(method("POST"))
            .and(path("/batch/gmail/v1"))
            .respond_with(initial_batch())
            .up_to_n_times(1)
            .with_priority(1)
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db);
        run(&db, &server, a).await;
        add_mute_label(&db, a);

        Mock::given(path("/gmail/v1/users/me/history"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(fixture("history_t9_muted.json"), "application/json"),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/batch/gmail/v1"))
            .respond_with(BatchResponder(HashMap::from([(
                "t9",
                "thread_t9_muted.json",
            )])))
            .with_priority(2)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gmail/v1/users/me/messages/m92/modify"))
            .and(body_json(
                serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["INBOX"] }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path("/gmail/v1/users/me/messages/m93/modify"))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .expect(0)
            .mount(&server)
            .await;
        Mock::given(path("/gmail/v1/users/me/threads/t9/modify"))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .expect(0)
            .mount(&server)
            .await;

        let outcome = run(&db, &server, a).await;
        assert_eq!(outcome.kind, SyncKind::Incremental);
        let gmail_ids = |ids: &[MessageId]| -> Vec<String> {
            ids.iter()
                .map(|m| store::message_ref(&db.conn(), *m).unwrap().2)
                .collect()
        };
        assert_eq!(gmail_ids(&outcome.new_inbox), vec!["m93".to_string()]);
        assert_eq!(gmail_ids(&outcome.new_unread), vec!["m93".to_string()]);
        let thread = store::message_ref(&db.conn(), outcome.new_inbox[0])
            .unwrap()
            .1;
        let summary = query::thread_summary(&db.conn(), thread).unwrap();
        assert!(
            summary.muted && summary.in_inbox,
            "m93 keeps it in the Inbox"
        );
        assert_eq!(store::history_id(&db.conn(), a).unwrap(), Some(9100));
    }
}
