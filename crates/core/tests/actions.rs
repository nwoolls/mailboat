//! Actions go to the owning account only, apply locally at once, and are
//! undone locally if Gmail refuses.

mod common;

use std::collections::HashMap;

use common::*;
use mail_core::actions;
use mail_core::db::{accounts, query, store, Db};
use mail_core::gmail::types::Thread;
use mail_core::gmail::{parse, GmailClient};
use mail_core::model::*;
use mail_core::CoreError;
use wiremock::matchers::{body_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn add_account(db: &Db, sub: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email: &format!("{sub}@x.example"),
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

/// Loads fixture thread t1 (one read and one unread message) into an account.
fn load_t1(db: &Db, account: AccountId) -> ThreadId {
    let t: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&t)).unwrap()
}

fn unread(db: &Db, thread: ThreadId) -> bool {
    query::thread_summary(&db.conn(), thread).unwrap().unread
}

#[tokio::test]
async fn marking_read_goes_only_to_the_owning_account() {
    // Two accounts, each with its own Gmail server, and colliding thread IDs.
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["UNREAD"] }),
        ))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("thread_t1.json"), "application/json"),
        )
        .expect(1)
        .mount(&server_a)
        .await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server_b)
        .await;

    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    assert!(unread(&db, a_t1) && unread(&db, b_t1));

    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let touched = actions::set_read(&db, gmail_for, &[a_t1], true)
        .await
        .unwrap();

    assert_eq!(touched.accounts, vec![a]);
    assert!(!unread(&db, a_t1), "A's thread is read");
    assert!(
        unread(&db, b_t1),
        "B's thread with the same Gmail ID is untouched"
    );
    // wiremock verifies the expectations (A called once, B never) on drop.
}

#[tokio::test]
async fn a_selection_spanning_accounts_is_split_per_account() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    for server in [&server_a, &server_b] {
        Mock::given(method("POST"))
            .and(path("/gmail/v1/users/me/threads/t1/modify"))
            .and(body_json(
                serde_json::json!({ "addLabelIds": ["UNREAD"], "removeLabelIds": [] }),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .expect(1)
            .mount(server)
            .await;
    }
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);

    let touched = actions::set_read(&db, gmail_for, &[a_t1, b_t1], false)
        .await
        .unwrap();
    assert_eq!(touched.accounts, vec![a, b]);
    // Every message of both threads is now unread.
    for t in [a_t1, b_t1] {
        let detail = query::thread_detail(&db.conn(), t).unwrap();
        assert!(detail.messages.iter().all(|m| m.unread));
    }
}

/// Gmail takes one conversation and refuses another: the action reports
/// both, keeps the one that changed and puts the other back, so Undo can
/// still put back what went through.
#[tokio::test]
async fn a_half_refused_action_reports_what_changed_and_what_was_refused() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server_a)
        .await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);

    let applied = actions::set_read(&db, gmail_for, &[a_t1, b_t1], true)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![a_t1]);
    assert_eq!(applied.refused, vec![b_t1]);
    assert_eq!(applied.accounts, vec![a]);
    assert!(applied.error.is_some(), "the refusal is reported");
    assert!(!unread(&db, a_t1), "A's conversation keeps its change");
    assert!(unread(&db, b_t1), "B's is put back as it was");
}

/// An account that can't be reached refuses its part, and the other
/// account's still goes through.
#[tokio::test]
async fn an_account_that_cant_be_reached_refuses_only_its_own_part() {
    let server_a = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server_a)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let gmail_for = |acct: AccountId| {
        if acct == a {
            Ok(client(&server_a.uri()).0)
        } else {
            Err(CoreError::Auth("signed out".into()))
        }
    };

    let applied = actions::set_archived(&db, gmail_for, &[a_t1, b_t1], true)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![a_t1]);
    assert_eq!(applied.refused, vec![b_t1]);
    assert!(matches!(applied.error, Some(CoreError::Auth(_))));

    // With every account refusing, nothing changed: an error, as before.
    let gmail_for = |_: AccountId| -> Result<GmailClient, CoreError> {
        Err(CoreError::Auth("signed out".into()))
    };
    assert!(actions::set_archived(&db, gmail_for, &[b_t1], true)
        .await
        .is_err());
}

#[tokio::test]
async fn refused_change_is_undone_locally() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let before = query::thread_detail(&db.conn(), t1).unwrap();

    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(actions::set_read(&db, gmail_for, &[t1], true)
        .await
        .is_err());

    // Exactly as before: only the second message unread.
    let after = query::thread_detail(&db.conn(), t1).unwrap();
    assert_eq!(
        after.messages.iter().map(|m| m.unread).collect::<Vec<_>>(),
        vec![false, true]
    );
    assert_eq!(after.thread, before.thread);
}

/// Move to Inbox on a conversation in Trash is Gmail's move: out of the
/// Trash (untrash, which doesn't bring INBOX back) and into the Inbox
/// (owner's choice, 2026-11-12).
#[tokio::test]
async fn moving_a_trashed_thread_to_the_inbox_takes_it_out_of_the_trash() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let trashed = expect_post("/gmail/v1/users/me/threads/t1/trash", None).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&trashed.uri()).0);
    actions::set_trashed(&db, gmail_for, &[t1], true)
        .await
        .unwrap();

    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/untrash"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": ["INBOX"], "removeLabelIds": [] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    // Untrash first, then the add (code review).
    assert_eq!(
        posted(&server).await,
        [
            "/gmail/v1/users/me/threads/t1/untrash",
            "/gmail/v1/users/me/threads/t1/modify"
        ]
    );
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(summary.in_inbox && !summary.in_trash);
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
    let trash = MailView::System {
        label: SystemLabel::Trash,
    };
    assert!(in_view(&db, a, trash).is_empty());
}

/// Moving a conversation that isn't in Trash to the Inbox stays one
/// `modify`, with no untrash call.
#[tokio::test]
async fn moving_to_the_inbox_outside_the_trash_is_one_modify() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/untrash"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(0)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
}

/// A trash Gmail refuses is undone locally: INBOX, which trashing removes
/// from the cached copy, comes back, and TRASH goes (code review).
#[tokio::test]
async fn refused_trash_is_undone_locally() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    assert!(query::thread_summary(&db.conn(), t1).unwrap().in_inbox);

    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(actions::set_trashed(&db, gmail_for, &[t1], true)
        .await
        .is_err());
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(summary.in_inbox && !summary.in_trash);
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
}

/// Loads fixture thread t1 with each message's labels replaced.
fn load_t1_labeled(db: &Db, account: AccountId, labels: [&[&str]; 2]) -> ThreadId {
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

/// The paths POSTed to `server`, in order.
async fn posted(server: &MockServer) -> Vec<String> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(|r| r.url.path().to_string())
        .collect()
}

const TRASH: MailView = MailView::System {
    label: SystemLabel::Trash,
};

/// A Move to Inbox of a conversation in the Trash and one archived, in two
/// accounts: the Trash one is refused, the other still goes through, and
/// the action reports both.
#[tokio::test]
async fn a_move_to_inbox_refused_from_the_trash_still_moves_the_archived_one() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server_a)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let trashed = load_t1_labeled(&db, a, [&["TRASH"], &["TRASH"]]);
    let archived = load_t1_labeled(&db, b, [&[], &[]]);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);

    let applied = actions::set_archived(&db, gmail_for, &[trashed, archived], false)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![archived]);
    assert_eq!(applied.refused, vec![trashed]);
    assert!(applied.error.is_some());
    assert_eq!(in_view(&db, a, TRASH), vec![trashed]);
    assert_eq!(in_view(&db, b, INBOX), vec![archived]);
    // Undo reads where each was from here.
    let was = |t| applied.before.iter().find(|b| b.thread == t).unwrap();
    assert!(was(trashed).in_trash && !was(trashed).in_inbox);
    assert!(!was(archived).in_trash && !was(archived).in_inbox);
}

/// `before` counts a single email's change made earlier: its only Inbox
/// email deleted, the conversation wasn't in the Inbox, so Undo of Mute or
/// Archive doesn't put it there.
#[tokio::test]
async fn before_counts_an_email_deleted_on_its_own() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&[], &["INBOX"]]);
    let uri = server.uri();
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&uri).0);
    let m2 = emails(&db, t1)[1].id;
    actions::set_messages_trashed(&db, gmail_for, &[m2], true, false)
        .await
        .unwrap();
    let applied = actions::set_archived(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert!(matches!(&applied.before[..], [b] if !b.in_inbox && !b.in_trash));
}

/// What `before` says after Gmail refused an earlier change to the same
/// conversation: where it is, not where that change would have left it.
#[tokio::test]
async fn before_leaves_out_a_change_gmail_refused() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["INBOX", "UNREAD"], &["INBOX", "STARRED"]]);
    let uri = server.uri();
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&uri).0);
    assert!(actions::set_archived(&db, gmail_for, &[t1], true)
        .await
        .is_err());
    let applied = actions::set_trashed(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert_eq!(
        applied.before,
        vec![actions::ThreadBefore {
            thread: t1,
            unread: true,
            starred: true,
            in_inbox: true,
            in_trash: false,
            in_spam: false,
            muted: false,
            important: false,
        }]
    );
}

/// A conversation a sync removes while Gmail is refusing it doesn't stop
/// the rest of the action (code review).
#[tokio::test]
async fn a_conversation_removed_while_gmail_refuses_it_does_not_stop_the_others() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400)
                .set_body_string("{}")
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server_a)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1_labeled(&db, a, [&["INBOX"], &["INBOX"]]);
    let b_t1 = load_t1_labeled(&db, b, [&["INBOX"], &["INBOX"]]);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let both = [a_t1, b_t1];
    let action = actions::set_archived(&db, gmail_for, &both, true);
    // A sync takes A's conversation away while Gmail is still answering.
    let sync = async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let conn = db.conn();
        conn.execute("DELETE FROM messages WHERE thread_id = ?1", [a_t1])
            .unwrap();
        conn.execute("DELETE FROM threads WHERE id = ?1", [a_t1])
            .unwrap();
    };
    let (result, ()) = tokio::join!(action, sync);
    let applied = result.unwrap();
    assert_eq!(applied.changed, vec![b_t1]);
    assert_eq!(applied.refused, vec![a_t1]);
    assert!(in_view(&db, b, INBOX).is_empty(), "B's was still archived");
}

/// A Move to Inbox sends the Trash part first. A conversation of the second
/// part that a sync removes meanwhile is skipped and counted as refused; the
/// first part's result stands (code review).
#[tokio::test]
async fn a_conversation_removed_before_its_part_is_sent_does_not_undo_the_first_part() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string("{}")
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server_a)
        .await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(0)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1_labeled(&db, a, [&["TRASH"], &["TRASH"]]);
    let b_t1 = load_t1_labeled(&db, b, [&[], &[]]);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let both = [a_t1, b_t1];
    let action = actions::set_archived(&db, gmail_for, &both, false);
    // A sync takes B's conversation away while A's part is with Gmail.
    let sync = async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let conn = db.conn();
        conn.execute("DELETE FROM messages WHERE thread_id = ?1", [b_t1])
            .unwrap();
        conn.execute("DELETE FROM threads WHERE id = ?1", [b_t1])
            .unwrap();
    };
    let (result, ()) = tokio::join!(action, sync);
    let applied = result.unwrap();
    assert_eq!(applied.changed, vec![a_t1]);
    assert_eq!(applied.refused, vec![b_t1]);
    assert_eq!(in_view(&db, a, INBOX), vec![a_t1]);
}

/// Putting labels back after a refusal skips an email a sync deleted
/// meanwhile, rather than failing on it (code review).
#[tokio::test]
async fn a_refusal_puts_labels_back_around_an_email_removed_meanwhile() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server_a)
        .await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400)
                .set_body_string("{}")
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1_labeled(&db, a, [&["INBOX"], &["INBOX"]]);
    let b_t1 = load_t1_labeled(&db, b, [&["INBOX"], &["INBOX"]]);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let both = [a_t1, b_t1];
    let action = actions::set_archived(&db, gmail_for, &both, true);
    // A sync deletes one of B's two emails while Gmail is still answering.
    let sync = async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        db.conn()
            .execute(
                "DELETE FROM messages WHERE id = (SELECT MIN(id) FROM messages WHERE thread_id = ?1)",
                [b_t1],
            )
            .unwrap();
    };
    let (result, ()) = tokio::join!(action, sync);
    let applied = result.unwrap();
    assert_eq!(applied.changed, vec![a_t1]);
    assert_eq!(applied.refused, vec![b_t1]);
    assert_eq!(
        in_view(&db, b, INBOX),
        vec![b_t1],
        "the email left is back in the Inbox"
    );
}

/// A refused untrash sends no add and changes nothing locally: the
/// conversation stays in the Trash (code review).
#[tokio::test]
async fn refused_untrash_on_move_to_inbox_changes_nothing() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["TRASH"], &["TRASH", "UNREAD"]]);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .is_err());
    assert_eq!(
        posted(&server).await,
        ["/gmail/v1/users/me/threads/t1/untrash"]
    );
    assert_eq!(in_view(&db, a, TRASH), vec![t1]);
    assert!(in_view(&db, a, INBOX).is_empty());
}

/// When the untrash goes through and the add is refused, only the Inbox
/// change is undone: Gmail has the conversation out of the Trash, in All
/// Mail, and so does the cache (code review).
#[tokio::test]
async fn refused_add_after_untrash_leaves_it_in_all_mail() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/untrash"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["TRASH"], &["TRASH", "UNREAD"]]);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .is_err());
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    assert!(!summary.in_inbox && !summary.in_trash);
    assert_eq!(in_view(&db, a, MailView::AllMail), vec![t1]);
}

/// A conversation with only some messages in the Trash isn't "in the
/// Trash" (as the list counts it): Move to Inbox is the plain add, and the
/// trashed message stays trashed (code review).
#[tokio::test]
async fn moving_a_partly_trashed_thread_to_the_inbox_is_the_plain_add() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": ["INBOX"], "removeLabelIds": [] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&[], &["TRASH", "UNREAD"]]);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert_eq!(
        posted(&server).await,
        ["/gmail/v1/users/me/threads/t1/modify"]
    );
    let trashed = store::label_snapshot(&db.conn(), t1, "TRASH").unwrap();
    assert_eq!(trashed.messages_with_label.len(), 1);
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
}

fn in_view(db: &Db, account: AccountId, view: MailView) -> Vec<ThreadId> {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::Only(vec![account]),
            view,
            cursor: None,
            limit: 50,
        },
    )
    .unwrap()
    .threads
    .into_iter()
    .map(|t| t.id)
    .collect()
}

const INBOX: MailView = MailView::System {
    label: SystemLabel::Inbox,
};

/// A server that accepts one POST to `path` (with `body`, if given).
async fn expect_post(path_str: &str, body: Option<serde_json::Value>) -> MockServer {
    let server = MockServer::start().await;
    let mut mock = Mock::given(method("POST")).and(path(path_str.to_string()));
    if let Some(body) = body {
        mock = mock.and(body_json(body));
    }
    mock.respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    server
}

#[tokio::test]
async fn archive_leaves_the_inbox_and_moving_back_returns() {
    let server = expect_post(
        "/gmail/v1/users/me/threads/t1/modify",
        Some(serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["INBOX"] })),
    )
    .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);

    actions::set_archived(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert!(in_view(&db, a, INBOX).is_empty());
    assert_eq!(in_view(&db, a, MailView::Archive), vec![t1]);
    assert!(!query::thread_summary(&db.conn(), t1).unwrap().in_inbox);

    let back = expect_post(
        "/gmail/v1/users/me/threads/t1/modify",
        Some(serde_json::json!({ "addLabelIds": ["INBOX"], "removeLabelIds": [] })),
    )
    .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&back.uri()).0);
    actions::set_archived(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
}

#[tokio::test]
async fn star_and_unstar() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let starred = MailView::System {
        label: SystemLabel::Starred,
    };

    let server = expect_post(
        "/gmail/v1/users/me/threads/t1/modify",
        Some(serde_json::json!({ "addLabelIds": ["STARRED"], "removeLabelIds": [] })),
    )
    .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_starred(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    assert!(query::thread_summary(&db.conn(), t1).unwrap().starred);
    assert_eq!(in_view(&db, a, starred.clone()), vec![t1]);

    let server = expect_post(
        "/gmail/v1/users/me/threads/t1/modify",
        Some(serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["STARRED"] })),
    )
    .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_starred(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert!(!query::thread_summary(&db.conn(), t1).unwrap().starred);
    assert!(in_view(&db, a, starred).is_empty());
}

/// How many of the conversation's emails have Gmail's IMPORTANT.
fn important_emails(db: &Db, thread: ThreadId) -> i64 {
    db.conn()
        .query_row(
            "SELECT count(*) FROM message_labels ml JOIN labels l ON l.id = ml.label_id
             JOIN messages m ON m.id = ml.message_id
             WHERE m.thread_id = ?1 AND l.gmail_label_id = 'IMPORTANT'",
            [thread],
            |r| r.get(0),
        )
        .unwrap()
}

#[tokio::test]
async fn one_already_important_is_left_alone() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    // Gmail marked one of its two emails, as sync can just before the key.
    store::set_thread_label(&mut db.conn(), t1, "IMPORTANT", true).unwrap();
    db.conn()
        .execute(
            "DELETE FROM message_labels
             WHERE message_id = (SELECT max(id) FROM messages WHERE thread_id = ?1)
               AND label_id = (SELECT id FROM labels
                               WHERE account_id = ?2 AND gmail_label_id = 'IMPORTANT')",
            rusqlite::params![t1, a],
        )
        .unwrap();
    assert_eq!(important_emails(&db, t1), 1);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let applied = actions::set_important(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    // Nothing sent and nothing changed; `before` says so, for Undo.
    assert_eq!(applied.changed, vec![t1]);
    assert!(applied.before[0].important);
    assert_eq!(important_emails(&db, t1), 1);
}

#[tokio::test]
async fn mark_important_and_not_important() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let view = MailView::System {
        label: SystemLabel::Important,
    };
    for (important, body) in [
        (
            true,
            serde_json::json!({ "addLabelIds": ["IMPORTANT"], "removeLabelIds": [] }),
        ),
        (
            false,
            serde_json::json!({ "addLabelIds": [], "removeLabelIds": ["IMPORTANT"] }),
        ),
    ] {
        let was = query::thread_summary(&db.conn(), t1).unwrap().important;
        let server = expect_post("/gmail/v1/users/me/threads/t1/modify", Some(body)).await;
        let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
        let applied = actions::set_important(&db, gmail_for, &[t1], important)
            .await
            .unwrap();
        // For Undo: as it was, not as it is.
        assert_eq!(applied.before[0].important, was);
        let now = query::thread_summary(&db.conn(), t1).unwrap();
        assert_eq!(now.important, important);
        assert!(now.in_inbox, "it stays where it is");
        assert_eq!(important_emails(&db, t1), if important { 2 } else { 0 });
        let listed = in_view(&db, a, view.clone());
        assert_eq!(listed == vec![t1], important);
    }
}

#[tokio::test]
async fn trash_uses_gmails_trash_call_and_hides_the_thread_from_other_views() {
    let server = expect_post("/gmail/v1/users/me/threads/t1/trash", None).await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);

    actions::set_trashed(&db, gmail_for, &[t1], true)
        .await
        .unwrap();
    let trash = MailView::System {
        label: SystemLabel::Trash,
    };
    assert_eq!(in_view(&db, a, trash.clone()), vec![t1]);
    let summary = query::thread_summary(&db.conn(), t1).unwrap();
    // Gmail drops INBOX when it trashes a conversation (checked by the owner
    // in Gmail, 2026-11-12), so the cached copy does too. It no longer
    // shows in its user label, nor in the Inbox unread count.
    assert!(summary.in_trash && !summary.in_inbox);
    assert!(in_view(&db, a, INBOX).is_empty());
    assert!(in_view(
        &db,
        a,
        MailView::UserLabel {
            label_id: label_id_of(&db, a, "Label_1")
        }
    )
    .is_empty());
    let counts = query::unread_counts(&db.conn(), &AccountFilter::All).unwrap();
    assert!(!counts.iter().any(|c| c.gmail_label_id == "INBOX"));

    let back = expect_post("/gmail/v1/users/me/threads/t1/untrash", None).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&back.uri()).0);
    actions::set_trashed(&db, gmail_for, &[t1], false)
        .await
        .unwrap();
    assert!(in_view(&db, a, trash).is_empty());
    // Gmail's untrash doesn't bring INBOX back (checked by the owner, for a
    // conversation trashed from the Inbox and for one archived first): it
    // is in All Mail only.
    assert!(in_view(&db, a, INBOX).is_empty());
    assert_eq!(in_view(&db, a, MailView::AllMail), vec![t1]);
}

fn label_id_of(db: &Db, account: AccountId, gmail_label_id: &str) -> LabelId {
    db.conn()
        .query_row(
            "SELECT id FROM labels WHERE account_id = ?1 AND gmail_label_id = ?2",
            rusqlite::params![account, gmail_label_id],
            |r| r.get(0),
        )
        .unwrap()
}

fn create_label(db: &Db, account: AccountId, gmail_label_id: &str, name: &str) -> LabelId {
    // Inserted directly: `sync_labels` replaces the whole list.
    db.conn()
        .execute(
            "INSERT INTO labels (account_id, gmail_label_id, name, kind) VALUES (?1, ?2, ?3, 'user')",
            rusqlite::params![account, gmail_label_id, name],
        )
        .unwrap();
    label_id_of(db, account, gmail_label_id)
}

#[tokio::test]
async fn labels_go_to_the_owning_account_by_gmail_id() {
    let server_a = expect_post(
        "/gmail/v1/users/me/threads/t1/modify",
        Some(serde_json::json!({ "addLabelIds": ["Label_7"], "removeLabelIds": ["Label_1"] })),
    )
    .await;
    let server_b = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let work_a = label_id_of(&db, a, "Label_1");
    // B has a label with the same Gmail ID and name; it must stay untouched.
    create_label(&db, b, "Label_7", "Travel");

    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    actions::change_labels(&db, gmail_for, &[a_t1], &[travel], &[work_a])
        .await
        .unwrap();

    let names = |t| {
        query::thread_detail(&db.conn(), t)
            .unwrap()
            .labels
            .into_iter()
            .map(|l| l.gmail_label_id)
            .collect::<Vec<_>>()
    };
    assert_eq!(names(a_t1), vec!["Label_7"]);
    assert_eq!(
        query::thread_summary(&db.conn(), a_t1).unwrap().label_ids,
        vec![travel]
    );
    assert_eq!(names(b_t1), vec!["Label_1"]);
}

/// Undo of a label change puts back only the emails it changed: an email
/// that already had an added label, or lacked a removed one, isn't among
/// them. Another account's conversation with the same Gmail IDs isn't
/// touched.
#[test]
fn label_changes_name_only_the_emails_that_change() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let travel = create_label(&db, a, "Label_7", "Travel");
    create_label(&db, b, "Label_7", "Travel");
    // The first email has Travel, the second doesn't.
    let a_t1 = load_t1_labeled(&db, a, [&["INBOX", "Label_7"], &["INBOX"]]);
    let b_t1 = load_t1_labeled(&db, b, [&["INBOX"], &["INBOX"]]);
    let [first, second] = store::thread_message_ids(&db.conn(), a_t1).unwrap()[..] else {
        panic!("two emails");
    };

    let added = actions::label_changes(&db, &[a_t1, b_t1], &[travel], &[]).unwrap();
    assert_eq!(
        added,
        [actions::LabelChanged {
            thread: a_t1,
            label: travel,
            added: true,
            messages: vec![second],
            already_on: true,
        }]
    );
    let removed = actions::label_changes(&db, &[a_t1, b_t1], &[], &[travel]).unwrap();
    assert_eq!(
        removed,
        [actions::LabelChanged {
            thread: a_t1,
            label: travel,
            added: false,
            messages: vec![first],
            already_on: false,
        }]
    );
    // Every email already has it: nothing to change, nothing to undo.
    let both = load_t1_labeled(&db, a, [&["Label_7"], &["Label_7"]]);
    assert_eq!(
        actions::label_changes(&db, &[both], &[travel], &[]).unwrap(),
        []
    );
    // A draft is left out: Gmail gives it no user label (code review).
    let drafted = load_t1_labeled(&db, a, [&["INBOX"], &["DRAFT"]]);
    let [email] = store::thread_message_ids(&db.conn(), drafted).unwrap()[..] else {
        panic!("one email besides the draft");
    };
    assert_eq!(
        actions::label_changes(&db, &[drafted], &[travel], &[]).unwrap(),
        [actions::LabelChanged {
            thread: drafted,
            label: travel,
            added: true,
            messages: vec![email],
            already_on: false,
        }]
    );
    // And the cache doesn't put a user label on the draft either, so an
    // Undo that takes it off the email leaves the conversation without it.
    store::set_thread_label(&mut db.conn(), drafted, "Label_7", true).unwrap();
    store::set_message_label(&mut db.conn(), email, "Label_7", false).unwrap();
    let left = query::thread_summary(&db.conn(), drafted)
        .unwrap()
        .label_ids;
    assert!(
        !left.contains(&travel),
        "the draft kept the label: {left:?}"
    );
}

#[tokio::test]
async fn a_label_from_another_account_is_refused() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_label = create_label(&db, b, "Label_9", "B only");
    let gmail_for = |_: AccountId| -> Result<GmailClient, CoreError> { unreachable!() };
    let err = actions::change_labels(&db, gmail_for, &[a_t1], &[b_label], &[])
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Invalid(_)), "{err}");
}

#[tokio::test]
async fn a_refused_label_change_restores_every_label_it_touched() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(400).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let work = label_id_of(&db, a, "Label_1");
    let before = query::thread_detail(&db.conn(), t1).unwrap();

    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(
        actions::change_labels(&db, gmail_for, &[t1], &[travel], &[work])
            .await
            .is_err()
    );
    assert_eq!(query::thread_detail(&db.conn(), t1).unwrap(), before);
}

#[tokio::test]
async fn reporting_spam_moves_it_out_of_the_inbox_for_its_own_account() {
    let server_a = MockServer::start().await;
    let server_b = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": ["SPAM"], "removeLabelIds": ["INBOX"] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_raw("{}", "application/json"))
        .expect(1)
        .mount(&server_a)
        .await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);

    actions::set_spam(&db, gmail_for, &[a_t1], true)
        .await
        .unwrap();
    let after = query::thread_summary(&db.conn(), a_t1).unwrap();
    assert!(after.in_spam && !after.in_inbox);
    assert!(!query::thread_summary(&db.conn(), b_t1).unwrap().in_spam);
}

#[test]
fn only_unread_inbox_mail_from_others_counts_as_new() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    load_t1(&db, a);
    // In t1, m1 is read and m2 unread; both in the Inbox.
    let new = store::new_inbox_messages(&db.conn(), a, &["m1".into(), "m2".into()]).unwrap();
    let m2: MessageId = db
        .conn()
        .query_row(
            "SELECT id FROM messages WHERE gmail_message_id = 'm2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(new, vec![m2]);
    assert!(store::new_inbox_messages(&db.conn(), a, &[])
        .unwrap()
        .is_empty());
}

#[test]
fn clearing_an_accounts_mail_leaves_the_other_account_and_starts_sync_over() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    load_t1(&db, a);
    load_t1(&db, b);
    store::set_history_id(&db.conn(), a, Some(42), false).unwrap();
    let count = |table: &str, account: AccountId| -> i64 {
        db.conn()
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE account_id = ?1"),
                [account],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert!(count("messages", a) > 0);
    store::clear_mail(&mut db.conn(), a).unwrap();
    for table in ["threads", "messages", "message_labels", "thread_labels"] {
        assert_eq!(count(table, a), 0, "{table} of a");
        assert!(count(table, b) > 0, "{table} of b");
    }
    assert_eq!(store::history_id(&db.conn(), a).unwrap(), None);
    assert!(count("labels", a) > 0, "labels stay");
    let fts: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(fts, count("messages", b), "search index follows");
}

#[test]
fn all_new_mail_includes_archived_but_not_spam_or_trash() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    load_t1(&db, a);
    let ids = ["m1".to_string(), "m2".to_string()];
    let m2: MessageId = db
        .conn()
        .query_row(
            "SELECT id FROM messages WHERE gmail_message_id = 'm2'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    // Skipped the Inbox (a rule archived it): new, but not new in the Inbox.
    db.conn()
        .execute(
            "DELETE FROM message_labels WHERE message_id = ?1 AND label_id IN
               (SELECT id FROM labels WHERE gmail_label_id = 'INBOX')",
            [m2],
        )
        .unwrap();
    assert!(store::new_inbox_messages(&db.conn(), a, &ids)
        .unwrap()
        .is_empty());
    assert_eq!(
        store::new_unread_messages(&db.conn(), a, &ids).unwrap(),
        vec![m2]
    );
    // In Spam: never.
    db.conn()
        .execute(
            "INSERT OR IGNORE INTO labels (account_id, gmail_label_id, name, kind)
             VALUES (?1, 'SPAM', 'SPAM', 'system')",
            [a],
        )
        .unwrap();
    db.conn()
        .execute(
            "INSERT INTO message_labels (account_id, message_id, label_id)
             SELECT ?1, ?2, id FROM labels WHERE account_id = ?1 AND gmail_label_id = 'SPAM'",
            rusqlite::params![a, m2],
        )
        .unwrap();
    assert!(store::new_unread_messages(&db.conn(), a, &ids)
        .unwrap()
        .is_empty());
}

/// The sync log's note on new mail reads the internal date of exactly the
/// emails asked for, by surrogate ID, even when another account caches the
/// same Gmail IDs.
#[test]
fn internal_dates_read_only_the_emails_asked_for() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    load_t1(&db, a);
    load_t1(&db, b);
    db.conn()
        .execute(
            "UPDATE messages SET internal_date = internal_date + 5000 WHERE account_id = ?1",
            [b],
        )
        .unwrap();
    let (m1, date): (MessageId, i64) = db
        .conn()
        .query_row(
            "SELECT id, internal_date FROM messages
             WHERE account_id = ?1 AND gmail_message_id = 'm1'",
            [a],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        store::internal_dates(&db.conn(), &[m1]).unwrap(),
        vec![date]
    );
    assert!(store::internal_dates(&db.conn(), &[]).unwrap().is_empty());
}

#[tokio::test]
async fn senders_say_who_has_unread_mail_and_follow_read_changes() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_raw("{}", "application/json"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    // In t1, Jane's message is read and Bob's isn't.
    let who = |db: &Db| -> Vec<(String, bool)> {
        query::thread_summary(&db.conn(), t1)
            .unwrap()
            .senders
            .into_iter()
            .map(|s| (s.email, s.unread))
            .collect()
    };
    assert_eq!(
        who(&db),
        vec![
            ("jane@example.com".into(), false),
            ("bob@example.com".into(), true)
        ]
    );
    let uri = server.uri();
    actions::set_read(&db, |_| Ok(client(&uri).0), &[t1], true)
        .await
        .unwrap();
    assert!(who(&db).iter().all(|(_, unread)| !unread));
}

#[tokio::test]
async fn emptying_spam_moves_every_spam_message_to_trash_per_account() {
    let server = MockServer::start().await;
    // Gmail's Spam over two pages, more than the cache holds.
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages"))
        .and(wiremock::matchers::query_param("labelIds", "SPAM"))
        .and(wiremock::matchers::query_param("includeSpamTrash", "true"))
        .and(wiremock::matchers::query_param_is_missing("pageToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "messages": [{ "id": "m2", "threadId": "t1" }, { "id": "x1", "threadId": "x" }],
            "nextPageToken": "p2"
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages"))
        .and(wiremock::matchers::query_param("pageToken", "p2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "messages": [{ "id": "x2", "threadId": "y" }]
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/batchModify"))
        .and(body_json(serde_json::json!({
            "ids": ["m2", "x1", "x2"],
            "addLabelIds": ["TRASH"],
            "removeLabelIds": ["SPAM"],
        })))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&server)
        .await;

    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let t1 = load_t1(&db, a);
    // m2 of t1 is spam in the cache; m1 isn't.
    db.conn()
        .execute(
            "INSERT OR IGNORE INTO labels (account_id, gmail_label_id, name, kind)
             VALUES (?1, 'SPAM', 'SPAM', 'system')",
            [a],
        )
        .unwrap();
    db.conn()
        .execute(
            "INSERT INTO message_labels (account_id, message_id, label_id)
             SELECT ?1, m.id, l.id FROM messages m, labels l
             WHERE m.account_id = ?1 AND m.gmail_message_id = 'm2'
               AND l.account_id = ?1 AND l.gmail_label_id = 'SPAM'",
            [a],
        )
        .unwrap();
    let has = |gmail_msg: &str, label: &str| -> bool {
        db.conn()
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                   JOIN messages m ON m.id = ml.message_id
                   WHERE m.account_id = ?1 AND m.gmail_message_id = ?2 AND l.gmail_label_id = ?3)",
                rusqlite::params![a, gmail_msg, label],
                |r| r.get(0),
            )
            .unwrap()
    };

    // B can't be reached; A is emptied all the same.
    let uri = server.uri();
    let gmail_for = |acct: AccountId| {
        if acct == a {
            Ok(client(&uri).0)
        } else {
            Err(CoreError::Auth("signed out".into()))
        }
    };
    let done = actions::empty_spam(&db, gmail_for, &[a, b]).await.unwrap();
    assert_eq!(
        done,
        actions::EmptiedSpam {
            moved: 3,
            failed: 1
        }
    );
    assert!(has("m2", "TRASH") && !has("m2", "SPAM"));
    assert!(
        !has("m1", "TRASH"),
        "only the spam email of the conversation"
    );
    let _ = t1;
}

#[tokio::test]
async fn emptying_spam_fails_only_if_every_account_does() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let gmail_for = |_: AccountId| Err::<GmailClient, _>(CoreError::Auth("signed out".into()));
    assert!(actions::empty_spam(&db, gmail_for, &[a]).await.is_err());
}

// ---- One email at a time ----

/// Fixture t1's emails, oldest first (m1 read, m2 unread).
fn emails(db: &Db, thread: ThreadId) -> Vec<MessageMeta> {
    query::thread_detail(&db.conn(), thread).unwrap().messages
}

#[tokio::test]
async fn marking_one_email_unread_changes_only_it_in_its_own_account() {
    let server_a = expect_post(
        "/gmail/v1/users/me/messages/m1/modify",
        Some(serde_json::json!({ "addLabelIds": ["UNREAD"], "removeLabelIds": [] })),
    )
    .await;
    let server_b = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server_b)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    // Both start with m2 unread; marking it read first makes the change visible.
    let a_t1 = load_t1_labeled(&db, a, [&["INBOX"], &["INBOX"]]);
    let b_t1 = load_t1_labeled(&db, b, [&["INBOX"], &["INBOX"]]);
    let m1 = emails(&db, a_t1)[0].id;

    let servers = HashMap::from([(a, server_a.uri()), (b, server_b.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let touched = actions::set_messages_read(&db, gmail_for, &[m1], false)
        .await
        .unwrap();

    assert_eq!(touched, vec![a]);
    let unread_flags = |t| emails(&db, t).iter().map(|m| m.unread).collect::<Vec<_>>();
    assert_eq!(unread_flags(a_t1), vec![true, false]);
    assert!(
        unread(&db, a_t1),
        "the conversation's row follows its emails"
    );
    assert_eq!(unread_flags(b_t1), vec![false, false]);
}

#[tokio::test]
async fn deleting_one_email_trashes_it_alone_and_undo_brings_it_back_to_the_inbox() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let m2 = emails(&db, t1)[1].id;
    let server = expect_post("/gmail/v1/users/me/messages/m2/trash", None).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_messages_trashed(&db, gmail_for, &[m2], true, false)
        .await
        .unwrap();

    let after = emails(&db, t1);
    assert_eq!(
        after
            .iter()
            .map(|m| (m.trashed, m.in_inbox))
            .collect::<Vec<_>>(),
        vec![(false, true), (true, false)]
    );
    // The conversation is in both: m1 keeps it in the Inbox, m2 puts it in
    // the Trash, as Gmail shows it.
    assert_eq!(in_view(&db, a, INBOX), vec![t1]);
    assert_eq!(in_view(&db, a, TRASH), vec![t1]);
    assert!(!query::thread_summary(&db.conn(), t1).unwrap().in_trash);

    // Undo: out of the Trash, then back into the Inbox.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/untrash"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    // The second call is what puts it back in the Inbox.
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
        .and(body_json(
            serde_json::json!({ "addLabelIds": ["INBOX"], "removeLabelIds": [] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::set_messages_trashed(&db, gmail_for, &[m2], false, true)
        .await
        .unwrap();
    assert_eq!(
        posted(&server).await,
        [
            "/gmail/v1/users/me/messages/m2/untrash",
            "/gmail/v1/users/me/messages/m2/modify"
        ]
    );
    let back = emails(&db, t1);
    assert!(back.iter().all(|m| !m.trashed && m.in_inbox));
    assert!(in_view(&db, a, TRASH).is_empty());
}

#[tokio::test]
async fn a_refused_email_trash_is_undone_locally() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(400).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let before = query::thread_detail(&db.conn(), t1).unwrap();
    let m2 = before.messages[1].id;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(
        actions::set_messages_trashed(&db, gmail_for, &[m2], true, false)
            .await
            .is_err()
    );
    assert_eq!(query::thread_detail(&db.conn(), t1).unwrap(), before);
}

#[tokio::test]
async fn labeling_one_email_leaves_the_others_and_the_conversation_shows_both() {
    let server = expect_post(
        "/gmail/v1/users/me/messages/m1/modify",
        Some(serde_json::json!({ "addLabelIds": ["Label_7"], "removeLabelIds": [] })),
    )
    .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let work = label_id_of(&db, a, "Label_1");
    let m1 = emails(&db, t1)[0].id;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::change_message_labels(&db, gmail_for, &[m1], &[travel], &[])
        .await
        .unwrap();

    let after = emails(&db, t1);
    assert_eq!(after[0].label_ids, vec![travel]);
    assert_eq!(after[1].label_ids, vec![work]);
    let mut on_conversation = query::thread_summary(&db.conn(), t1).unwrap().label_ids;
    on_conversation.sort();
    let mut both = vec![travel, work];
    both.sort();
    assert_eq!(on_conversation, both);
}

#[tokio::test]
async fn a_label_from_another_account_is_refused_for_an_email() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let a_t1 = load_t1(&db, a);
    let m1 = emails(&db, a_t1)[0].id;
    let b_label = create_label(&db, b, "Label_9", "B only");
    let gmail_for = |_: AccountId| -> Result<GmailClient, CoreError> { unreachable!() };
    let err = actions::change_message_labels(&db, gmail_for, &[m1], &[b_label], &[])
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Invalid(_)), "{err}");
}

#[tokio::test]
async fn a_refused_email_label_change_restores_it() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(400).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let work = label_id_of(&db, a, "Label_1");
    let before = query::thread_detail(&db.conn(), t1).unwrap();
    let m2 = before.messages[1].id;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(
        actions::change_message_labels(&db, gmail_for, &[m2], &[travel], &[work])
            .await
            .is_err()
    );
    assert_eq!(query::thread_detail(&db.conn(), t1).unwrap(), before);
}

#[tokio::test]
async fn an_email_removed_while_gmail_refuses_it_does_not_stop_the_others() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .respond_with(
            ResponseTemplate::new(400)
                .set_body_string("{}")
                .set_delay(std::time::Duration::from_millis(300)),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["INBOX"], &["INBOX"]]);
    let ids: Vec<MessageId> = emails(&db, t1).iter().map(|m| m.id).collect();
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let action = actions::set_messages_read(&db, gmail_for, &ids, false);
    // A sync takes m1 away while Gmail is still answering for it.
    let sync = async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        db.conn()
            .execute("DELETE FROM messages WHERE id = ?1", [ids[0]])
            .unwrap();
    };
    let (result, ()) = tokio::join!(action, sync);
    assert!(result.is_err(), "m1's refusal is still reported");
    let left = emails(&db, t1);
    assert_eq!(left.len(), 1);
    assert!(left[0].unread, "m2 was still marked unread");
}

#[tokio::test]
async fn an_email_already_gone_does_not_stop_the_others() {
    // Removed by a sync before the change reached Rust: the other email
    // still changes, here and at Gmail (code review).
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["INBOX"], &["INBOX"]]);
    let m1 = emails(&db, t1)[0].id;
    let server = expect_post(
        "/gmail/v1/users/me/messages/m1/modify",
        Some(serde_json::json!({ "addLabelIds": ["UNREAD"], "removeLabelIds": [] })),
    )
    .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let gone = MessageId(i64::MAX);
    actions::set_messages_read(&db, &gmail_for, &[gone, m1], false)
        .await
        .unwrap();
    assert!(emails(&db, t1)[0].unread);

    // With none of them left, it's an error.
    let err = actions::set_messages_read(&db, &gmail_for, &[gone], false)
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::NotFound(_)), "{err}");
}

/// A list's rows kept after they were read (the Unread view) are read again
/// as the cache has them: a refused star shows put back, and a conversation
/// gone or moved to the Trash is left out. Thread IDs collide across the
/// two accounts; each row is asked for by its own surrogate id.
#[tokio::test]
async fn kept_rows_read_again_show_the_cache_as_it_is() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(
            ResponseTemplate::new(400).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let in_a = load_t1(&db, a);
    let in_b = load_t1(&db, b);
    let gone = ThreadId(in_a.0.max(in_b.0) + 100);

    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    assert!(actions::set_starred(&db, gmail_for, &[in_a], true)
        .await
        .is_err());
    let kept = query::threads_still_there(&db.conn(), &[in_a, in_b, gone], false).unwrap();
    let mut ids: Vec<ThreadId> = kept.iter().map(|t| t.id).collect();
    ids.sort_by_key(|t| t.0);
    assert_eq!(ids, vec![in_a, in_b]);
    assert!(kept.iter().all(|t| !t.starred));

    store::set_thread_label(&mut db.conn(), in_b, "TRASH", true).unwrap();
    let kept = query::threads_still_there(&db.conn(), &[in_a, in_b], false).unwrap();
    assert_eq!(kept.iter().map(|t| t.id).collect::<Vec<_>>(), vec![in_a]);
    // A saved search that takes in the Trash keeps it.
    let kept = query::threads_still_there(&db.conn(), &[in_a, in_b], true).unwrap();
    assert_eq!(kept.len(), 2);
    assert!(query::threads_still_there(&db.conn(), &[], false)
        .unwrap()
        .is_empty());
}

/// Fixture thread t1 with each of its two emails' labels replaced.
fn load_t1_with(db: &Db, account: AccountId, labels: [&[&str]; 2]) -> ThreadId {
    let mut json: serde_json::Value = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    let messages = json["messages"].as_array_mut().unwrap();
    for (message, ids) in messages.iter_mut().zip(labels) {
        message["labelIds"] = serde_json::json!(ids);
    }
    let t: Thread = serde_json::from_value(json).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&t)).unwrap()
}

/// Each email's labels as Gmail IDs, sorted, oldest email first.
fn email_labels(db: &Db, thread: ThreadId) -> Vec<Vec<String>> {
    store::thread_email_labels(&db.conn(), thread)
        .unwrap()
        .into_iter()
        .map(|email| {
            let mut ids: Vec<String> = email.labels.into_iter().map(|l| l.gmail_label_id).collect();
            ids.sort();
            ids
        })
        .collect()
}

/// A `modify` request's path and body, as `asked` gives them.
fn modify(what: &str, add: &[&str], remove: &[&str]) -> (String, serde_json::Value) {
    (
        format!("{what}/modify"),
        serde_json::json!({ "addLabelIds": add, "removeLabelIds": remove }),
    )
}

/// Accepts any change, for tests that read the requests back.
async fn accepting() -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    server
}

/// What a server was asked, in order: each request's last two path parts
/// and body.
async fn asked(server: &MockServer) -> Vec<(String, serde_json::Value)> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(|r| {
            let mut parts: Vec<&str> = r.url.path().rsplit('/').take(2).collect();
            parts.reverse();
            let body = serde_json::from_slice(&r.body).unwrap_or(serde_json::Value::Null);
            (parts.join("/"), body)
        })
        .collect()
}

/// As Gmail's Move to (checked by the owner, 2026-12-24): the label takes
/// the place of every other one and the Inbox, in one request. Unread, star
/// and the app's mute label stay. Undo gives each email back its own.
#[tokio::test]
async fn move_to_replaces_every_label_in_one_request_and_undo_puts_each_email_back() {
    let server = accepting().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    create_label(&db, a, "Label_1", "Work");
    create_label(&db, a, "Label_2", "Receipts");
    create_label(&db, a, "Label_9", mail_core::mute::LABEL);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let t1 = load_t1_with(
        &db,
        a,
        [
            &["INBOX", "Label_1", "Label_9", "STARRED"],
            &["INBOX", "Label_2", "Label_7", "UNREAD"],
        ],
    );
    let before = email_labels(&db, t1);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);

    let (applied, moved) = actions::move_to_label(&db, gmail_for, &[t1], travel)
        .await
        .unwrap();
    assert_eq!(applied.changed, vec![t1]);
    assert_eq!(
        email_labels(&db, t1),
        [
            vec!["Label_7", "Label_9", "STARRED"],
            vec!["Label_7", "UNREAD"]
        ]
    );
    assert_eq!(
        asked(&server).await,
        [modify("t1", &["Label_7"], &["INBOX", "Label_1", "Label_2"])]
    );

    actions::undo_move(&db, gmail_for, &moved).await.unwrap();
    assert_eq!(email_labels(&db, t1), before);
    // One request an email. The second had Travel before, so it keeps it.
    let mut undo = asked(&server).await.split_off(1);
    undo.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        undo,
        [
            modify("m1", &["INBOX", "Label_1"], &["Label_7"]),
            modify("m2", &["INBOX", "Label_2"], &[]),
        ]
    );
}

#[tokio::test]
async fn move_to_takes_a_conversation_out_of_the_trash_and_spam_and_undo_returns_it() {
    for (place, calls) in [
        ("TRASH", &["t1/untrash", "t1/modify"][..]),
        ("SPAM", &["t1/modify"][..]),
    ] {
        let server = accepting().await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let travel = create_label(&db, a, "Label_7", "Travel");
        let t1 = load_t1_with(&db, a, [&[place], &[place]]);
        let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
        let (_, moved) = actions::move_to_label(&db, gmail_for, &[t1], travel)
            .await
            .unwrap();
        assert_eq!(email_labels(&db, t1), [["Label_7"], ["Label_7"]]);
        let sent = asked(&server).await;
        let paths: Vec<&str> = sent.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(paths, calls);

        actions::undo_move(&db, gmail_for, &moved).await.unwrap();
        assert_eq!(email_labels(&db, t1), [[place], [place]]);
        assert_eq!(
            asked(&server).await.split_off(calls.len()),
            [
                modify("m1", &[place], &["Label_7"]),
                modify("m2", &[place], &["Label_7"])
            ]
        );
    }
}

#[tokio::test]
async fn move_to_leaves_the_deleted_emails_of_a_partly_trashed_conversation_there() {
    let server = accepting().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let travel = create_label(&db, a, "Label_7", "Travel");
    let t1 = load_t1_with(&db, a, [&["TRASH"], &["INBOX"]]);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::move_to_label(&db, gmail_for, &[t1], travel)
        .await
        .unwrap();
    assert_eq!(
        email_labels(&db, t1),
        [vec!["Label_7", "TRASH"], vec!["Label_7"]]
    );
    // Never untrashed.
    assert_eq!(
        asked(&server).await,
        [modify("t1", &["Label_7"], &["INBOX"])]
    );
}

#[tokio::test]
async fn a_refused_move_to_puts_everything_back_but_keeps_a_finished_untrash() {
    // The change itself is refused.
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/untrash"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(400))
        .mount(&server)
        .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    for (had, left) in [
        (&["INBOX", "Label_1"][..], &["INBOX", "Label_1"][..]),
        // Out of the Trash in Gmail already, so here too.
        (&["Label_1", "TRASH"][..], &["Label_1"][..]),
    ] {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        create_label(&db, a, "Label_1", "Work");
        let travel = create_label(&db, a, "Label_7", "Travel");
        let t1 = load_t1_with(&db, a, [had, had]);
        assert!(actions::move_to_label(&db, gmail_for, &[t1], travel)
            .await
            .is_err());
        assert_eq!(email_labels(&db, t1), [left, left]);
    }
}

#[tokio::test]
async fn move_to_refuses_another_accounts_conversation_and_labels_that_arent_places() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    let a_t1 = load_t1(&db, a);
    let b_t1 = load_t1(&db, b);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let inbox = label_id_of(&db, a, "INBOX");
    let mute = create_label(&db, a, "Label_9", mail_core::mute::LABEL);
    let before = email_labels(&db, a_t1);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    for (threads, label) in [
        (&[a_t1, b_t1][..], travel),
        (&[a_t1][..], inbox),
        (&[a_t1][..], mute),
    ] {
        let refused = actions::move_to_label(&db, gmail_for, threads, label).await;
        assert!(matches!(refused, Err(CoreError::Invalid(_))));
    }
    assert_eq!(email_labels(&db, a_t1), before);
}

/// A reply that reached Gmail but not the cache moves with the rest. Undo
/// brings it back to the Inbox too, whether or not it has synced since.
#[tokio::test]
async fn undo_of_move_to_returns_a_reply_the_cache_had_not_seen() {
    let server = MockServer::start().await;
    let email = |id: &str, labels: &[&str]| serde_json::json!({ "id": id, "threadId": "t1", "labelIds": labels });
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "t1",
            "messages": [
                email("m1", &["Label_7"]),
                email("m2", &["Label_7"]),
                email("m3", &["Label_7", "UNREAD"]),
                // One sent from another device was never in the Inbox, and
                // an unsent draft got no label.
                email("m4", &["Label_7", "SENT"]),
                email("m5", &["DRAFT"]),
            ]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let travel = create_label(&db, a, "Label_7", "Travel");
    let t1 = load_t1_with(&db, a, [&["INBOX"], &["INBOX"]]);
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let (_, moved) = actions::move_to_label(&db, gmail_for, &[t1], travel)
        .await
        .unwrap();
    actions::undo_move(&db, gmail_for, &moved).await.unwrap();
    let mut undo = asked(&server).await.split_off(1);
    undo.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        undo,
        [
            modify("m1", &["INBOX"], &["Label_7"]),
            modify("m2", &["INBOX"], &["Label_7"]),
            modify("m3", &["INBOX"], &["Label_7"]),
            modify("m4", &[], &["Label_7"]),
        ]
    );
}

/// Undo of a spam report gives each email back what it had: one that was
/// archived stays out of the Inbox, one already in Spam stays there, and a
/// draft comes out with the rest.
#[tokio::test]
async fn undo_of_a_spam_report_puts_each_email_back() {
    for labels in [
        [&["INBOX"][..], &["INBOX", "UNREAD"][..]],
        [&[], &["Label_1"]],
        [&["SPAM"], &["INBOX"]],
        [&["SPAM"], &["SPAM"]],
        [&["TRASH"], &["TRASH"]],
        [&["INBOX"], &["DRAFT"]],
    ] {
        let server = accepting().await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        create_label(&db, a, "Label_1", "Work");
        let t1 = load_t1_with(&db, a, labels);
        let before = email_labels(&db, t1);
        let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
        let (applied, moved) = actions::set_spam(&db, gmail_for, &[t1], true)
            .await
            .unwrap();
        assert_eq!(applied.changed, vec![t1]);
        assert!(query::thread_summary(&db.conn(), t1).unwrap().in_spam);

        actions::undo_move(&db, gmail_for, &moved).await.unwrap();
        assert_eq!(email_labels(&db, t1), before, "{labels:?}");
        // Gmail is asked for the same, and nothing about an email that was
        // already as the report left it.
        let mut undo = asked(&server).await.split_off(1);
        undo.sort_by(|a, b| a.0.cmp(&b.0));
        let expected: Vec<_> = ["m1", "m2"]
            .into_iter()
            .zip(labels)
            .filter(|(_, had)| !had.contains(&"SPAM"))
            .map(|(id, had)| {
                let inbox: &[&str] = if had.contains(&"INBOX") {
                    &["INBOX"]
                } else {
                    &[]
                };
                modify(id, inbox, &["SPAM"])
            })
            .collect();
        assert_eq!(undo, expected, "{labels:?}");
    }
}

/// A reply that reached Gmail but not the cache was reported with the rest,
/// and goes back to the Inbox, unless the conversation had emails in Spam
/// before: then it may have been there too.
#[tokio::test]
async fn undo_of_a_spam_report_returns_a_reply_the_cache_had_not_seen() {
    for (had, back) in [(&[][..], true), (&["SPAM"][..], false)] {
        let server = MockServer::start().await;
        let email = |id: &str, labels: &[&str]| serde_json::json!({ "id": id, "threadId": "t1", "labelIds": labels });
        Mock::given(method("POST"))
            .and(path("/gmail/v1/users/me/threads/t1/modify"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id": "t1",
                "messages": [
                    email("m1", &["SPAM"]),
                    email("m2", &["SPAM"]),
                    email("m3", &["SPAM", "UNREAD"]),
                    email("m4", &["SPAM", "SENT"]),
                ]
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let t1 = load_t1_with(&db, a, [had, had]);
        let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
        let (_, moved) = actions::set_spam(&db, gmail_for, &[t1], true)
            .await
            .unwrap();
        actions::undo_move(&db, gmail_for, &moved).await.unwrap();
        let mut undo = asked(&server).await.split_off(1);
        undo.sort_by(|a, b| a.0.cmp(&b.0));
        let expected = if back {
            vec![
                modify("m1", &[], &["SPAM"]),
                modify("m2", &[], &["SPAM"]),
                modify("m3", &["INBOX"], &["SPAM"]),
                modify("m4", &[], &["SPAM"]),
            ]
        } else {
            Vec::new()
        };
        assert_eq!(undo, expected);
    }
}

/// A conversation Gmail refused to report has nothing to undo, and each
/// account's emails are listed under their own account.
#[tokio::test]
async fn a_spam_report_lists_only_the_emails_gmail_took_by_account() {
    let good = accepting().await;
    let bad = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(400))
        .mount(&bad)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let c = add_account(&db, "c");
    let threads = [a, b, c].map(|x| load_t1_with(&db, x, [&["INBOX"], &[]]));
    let servers = HashMap::from([(a, good.uri()), (b, bad.uri()), (c, good.uri())]);
    let gmail_for = |acct: AccountId| Ok::<GmailClient, CoreError>(client(&servers[&acct]).0);
    let (applied, moved) = actions::set_spam(&db, gmail_for, &threads, true)
        .await
        .unwrap();
    assert_eq!(applied.refused, vec![threads[1]]);
    let of: Vec<_> = moved
        .iter()
        .map(|m| (m.account, m.thread, m.gmail_message_id.as_str()))
        .collect();
    assert_eq!(
        of,
        [
            (a, threads[0], "m1"),
            (a, threads[0], "m2"),
            (c, threads[2], "m1"),
            (c, threads[2], "m2"),
        ]
    );
}

/// SQLite gives a deleted label's ID to the next one made, so Undo goes by
/// Gmail's IDs: the new label isn't put on mail that never had it.
#[tokio::test]
async fn undo_of_move_to_never_puts_on_a_label_made_since() {
    let server = accepting().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let travel = create_label(&db, a, "Label_7", "Travel");
    let t1 = load_t1_with(&db, a, [&["INBOX"], &["INBOX"]]);
    let old = create_label(&db, a, "Label_8", "Old");
    store::set_thread_label(&mut db.conn(), t1, "Label_8", true).unwrap();
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let (_, moved) = actions::move_to_label(&db, gmail_for, &[t1], travel)
        .await
        .unwrap();
    db.conn()
        .execute("DELETE FROM labels WHERE id = ?1", [old])
        .unwrap();
    assert_eq!(create_label(&db, a, "Label_12", "New"), old, "ID reused");
    actions::undo_move(&db, gmail_for, &moved).await.unwrap();
    assert_eq!(email_labels(&db, t1), [["INBOX"], ["INBOX"]]);
}

/// What an unseen email had isn't known. In a conversation that came out of
/// Spam or the Trash, Undo doesn't guess that it was in the Inbox.
#[tokio::test]
async fn undo_of_move_to_leaves_an_unseen_email_of_spam_or_trash_out_of_the_inbox() {
    for hidden in ["SPAM", "TRASH"] {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/gmail/v1/users/me/threads/t1/modify"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id": "t1",
                "messages": [{ "id": "m3", "threadId": "t1", "labelIds": ["Label_7"] }]
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200).set_body_string("{}"))
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let travel = create_label(&db, a, "Label_7", "Travel");
        let t1 = load_t1_with(&db, a, [&[hidden], &[hidden]]);
        let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
        let (_, moved) = actions::move_to_label(&db, gmail_for, &[t1], travel)
            .await
            .unwrap();
        let emails: Vec<_> = moved.iter().map(|m| m.gmail_message_id.as_str()).collect();
        assert_eq!(emails, ["m1", "m2"], "{hidden}");
    }
}

/// A label deleted elsewhere while Gmail has the move isn't made again when
/// Gmail refuses; the others go back on.
#[tokio::test]
async fn a_refused_move_to_never_brings_back_a_deleted_label() {
    let server = MockServer::start().await;
    let db = std::sync::Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "a");
    let travel = create_label(&db, a, "Label_7", "Travel");
    let t1 = load_t1_with(&db, a, [&["INBOX"], &["INBOX"]]);
    let old = create_label(&db, a, "Label_8", "Old");
    store::set_thread_label(&mut db.conn(), t1, "Label_8", true).unwrap();
    let during = db.clone();
    Mock::given(method("POST"))
        .respond_with(move |_: &wiremock::Request| {
            during
                .conn()
                .execute("DELETE FROM labels WHERE id = ?1", [old])
                .unwrap();
            ResponseTemplate::new(400)
        })
        .mount(&server)
        .await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    actions::move_to_label(&db, gmail_for, &[t1], travel)
        .await
        .unwrap_err();
    assert_eq!(email_labels(&db, t1), [["INBOX"], ["INBOX"]]);
    assert!(store::label_deleted(&db.conn(), a, "Label_8").unwrap());
}

// ---- Several changes to one conversation at once ----

/// A Gmail that answers each change after a moment, long enough for the
/// others to get as far as they can: with a refusal the first `refused`
/// times, and then by taking it.
async fn slow_gmail(refused: u64) -> MockServer {
    let server = MockServer::start().await;
    let slow = |status| {
        ResponseTemplate::new(status)
            .set_body_string("{}")
            .set_delay(std::time::Duration::from_millis(150))
    };
    if refused > 0 {
        Mock::given(method("POST"))
            .respond_with(slow(400))
            .up_to_n_times(refused)
            .with_priority(1)
            .mount(&server)
            .await;
    }
    Mock::given(method("POST"))
        .respond_with(slow(200))
        .mount(&server)
        .await;
    server
}

#[tokio::test]
async fn changes_to_one_conversation_at_once_that_all_fail_leave_it_as_it_was() {
    let server = slow_gmail(100).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1_labeled(&db, a, [&["INBOX", "Label_1"], &["INBOX"]]);
    let work = label_id_of(&db, a, "Label_1");
    let emails = store::thread_message_ids(&db.conn(), t1).unwrap();
    let before = query::thread_detail(&db.conn(), t1).unwrap();
    let (threads, labels) = ([t1], [work]);
    // Each takes the conversation, or an email of it, out of the Inbox or
    // off the label, as the window, a notification and an AI app might.
    let (one, two, three, four, five, six) = tokio::join!(
        actions::set_archived(&db, gmail_for, &threads, true),
        actions::set_trashed(&db, gmail_for, &threads, true),
        actions::set_messages_trashed(&db, gmail_for, &emails, true, false),
        actions::move_to_label(&db, gmail_for, &threads, work),
        actions::set_spam(&db, gmail_for, &threads, true),
        actions::change_message_labels(&db, gmail_for, &emails, &[], &labels),
    );
    assert!(one.is_err() && two.is_err() && three.is_err());
    assert!(four.is_err() && five.is_err() && six.is_err());
    assert_eq!(query::thread_detail(&db.conn(), t1).unwrap(), before);
}

#[tokio::test]
async fn a_label_change_that_waited_says_what_it_changed_after_the_other_was_put_back() {
    let server = slow_gmail(1).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let t1 = load_t1(&db, a);
    let travel = create_label(&db, a, "Label_7", "Travel");
    let emails = store::thread_message_ids(&db.conn(), t1).unwrap();
    let (threads, labels) = ([t1], [travel]);
    let add = || actions::change_labels(&db, gmail_for, &threads, &labels, &[]);
    let (first, second) = tokio::join!(add(), add());
    assert!(first.is_err());
    let (_, changes) = second.unwrap();
    assert_eq!(changes.len(), 1, "Undo has something to put back");
    assert_eq!(changes[0].messages, emails);
    assert!(!changes[0].already_on);
}

/// Two bulk changes that share conversations, given in opposite orders, don't
/// wait for each other forever, and one to another conversation doesn't wait.
#[tokio::test]
async fn changes_wait_only_for_those_to_the_same_conversations() {
    let server = slow_gmail(0).await;
    let gmail_for = |_: AccountId| Ok::<GmailClient, CoreError>(client(&server.uri()).0);
    let db = Db::open_in_memory().unwrap();
    let ids: Vec<ThreadId> = ["a", "b", "c"]
        .iter()
        .map(|sub| load_t1(&db, add_account(&db, sub)))
        .collect();
    let (there, back, other) = ([ids[0], ids[1]], [ids[1], ids[0]], [ids[2]]);
    let order = std::sync::Mutex::new(Vec::new());
    let done = |what| order.lock().unwrap().push(what);
    let all = async {
        tokio::join!(
            async {
                actions::set_archived(&db, gmail_for, &there, true)
                    .await
                    .unwrap();
                done("first");
            },
            async {
                actions::set_starred(&db, gmail_for, &back, true)
                    .await
                    .unwrap();
                done("second");
            },
            async {
                actions::set_archived(&db, gmail_for, &other, true)
                    .await
                    .unwrap();
                done("other");
            },
        )
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), all)
        .await
        .expect("they wait for each other");
    assert_eq!(*order.lock().unwrap(), ["other", "first", "second"]);
}
