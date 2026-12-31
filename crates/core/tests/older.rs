//! Loading mail older than the cache on demand (`sync::older`), against
//! Gmail fixtures on a mock server.

use crate::common;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::*;
use mail_core::db::{accounts, store, Db};
use mail_core::gmail::{parse, types::Thread};
use mail_core::model::*;
use mail_core::sync::{load_older, OlderCursor};
use wiremock::matchers::{method, path, query_param, query_param_is_missing};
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

/// Puts a fixture thread in the cache, as an earlier sync would have.
fn cache(db: &Db, account: AccountId, file: &str) {
    let thread: Thread = serde_json::from_str(&fixture(file)).unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&thread)).unwrap();
}

fn cached_ids(db: &Db, account: AccountId) -> Vec<String> {
    let mut ids: Vec<String> = store::thread_ids_for_account(&db.conn(), account)
        .unwrap()
        .into_iter()
        .collect();
    ids.sort();
    ids
}

fn batch() -> BatchResponder {
    BatchResponder(HashMap::from([
        ("t1", "thread_t1.json"),
        ("t2", "thread_t2.json"),
        ("t4", "thread_t4.json"),
    ]))
}

fn json(file: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(fixture(file), "application/json")
}

async fn list_calls(server: &MockServer) -> usize {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.url.path() == "/gmail/v1/users/me/threads")
        .count()
}

const ALL_MAIL: MailView = MailView::AllMail;

#[tokio::test]
async fn skips_cached_threads_and_resumes_where_it_stopped() {
    let server = MockServer::start().await;
    // All Mail, newest first: t2, t4, t1. Only t2 is cached.
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param_is_missing("labelIds"))
        .respond_with(json("threads_allmail.json"))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t2.json");
    let (gmail, _) = client(&server.uri());
    let chunks = AtomicUsize::new(0);
    let on_chunk = || {
        chunks.fetch_add(1, Ordering::SeqCst);
    };
    let mut cursor = OlderCursor::default();

    // One at a time: the first missing thread in Gmail's order is t4.
    let added = load_older(&db, &gmail, a, &ALL_MAIL, 1, &mut cursor, &on_chunk)
        .await
        .unwrap();
    assert_eq!(added, 1);
    assert_eq!(cached_ids(&db, a), ["t2", "t4"]);
    assert!(!cursor.exhausted);
    assert_eq!(chunks.load(Ordering::SeqCst), 1);

    // The next load carries on from the remembered page: no new listing.
    let added = load_older(&db, &gmail, a, &ALL_MAIL, 25, &mut cursor, &on_chunk)
        .await
        .unwrap();
    assert_eq!(added, 1);
    assert_eq!(cached_ids(&db, a), ["t1", "t2", "t4"]);
    assert!(cursor.exhausted, "Gmail has nothing older");
    assert_eq!(list_calls(&server).await, 1);

    // Exhausted: nothing more is asked of Gmail.
    let added = load_older(&db, &gmail, a, &ALL_MAIL, 25, &mut cursor, &on_chunk)
        .await
        .unwrap();
    assert_eq!(added, 0);
    assert_eq!(list_calls(&server).await, 1);
}

#[tokio::test]
async fn follows_gmail_pages_for_a_label() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await; // INBOX: page 1 has t1, page 2 has t2.
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    let inbox = MailView::System {
        label: SystemLabel::Inbox,
    };

    let added = load_older(&db, &gmail, a, &inbox, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(added, 2);
    assert_eq!(cached_ids(&db, a), ["t1", "t2"]);
    assert!(cursor.exhausted);
}

#[tokio::test]
async fn archive_asks_gmail_for_mail_outside_the_inbox() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "-in:inbox"))
        .and(query_param_is_missing("labelIds"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(
            r#"{"threads":[{"id":"t4","historyId":"8995"}]}"#,
            "application/json",
        ))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();

    let added = load_older(&db, &gmail, a, &MailView::Archive, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(added, 1);
    assert_eq!(cached_ids(&db, a), ["t4"]);
}

/// Local search and other accounts' labels have nothing to load (rule 1:
/// a label ID from account B never becomes a Gmail query in account A).
#[tokio::test]
async fn other_accounts_labels_load_nothing() {
    let server = MockServer::start().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    store::sync_labels(
        &mut db.conn(),
        b,
        &[store::IncomingLabel {
            gmail_label_id: "Label_1".into(),
            name: "Work".into(),
            kind: LabelKind::User,
            color_bg: None,
            color_fg: None,
            list_visibility: "labelShow".into(),
            message_visibility: "show".into(),
        }],
    )
    .unwrap();
    let b_label = mail_core::db::query::user_labels(&db.conn(), &AccountFilter::All).unwrap()[0].id;
    let (gmail, _) = client(&server.uri());

    // (Search asks Gmail since Milestone 5: see the search test below.)
    for view in [MailView::UserLabel { label_id: b_label }] {
        let mut cursor = OlderCursor::default();
        let added = load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
            .await
            .unwrap();
        assert_eq!(added, 0);
        assert!(cursor.exhausted);
    }
    assert!(server.received_requests().await.unwrap().is_empty());
}

/// If fetching fails, the threads it was about to add are tried again by
/// the next load instead of being skipped.
#[tokio::test]
async fn a_failed_fetch_is_retried_next_time() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param_is_missing("labelIds"))
        .respond_with(json("threads_allmail.json"))
        .mount(&server)
        .await;
    // Google is down for the first fetch (and its retries).
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(ResponseTemplate::new(503))
        .up_to_n_times(4)
        .with_priority(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();

    let first = load_older(&db, &gmail, a, &ALL_MAIL, 25, &mut cursor, &|| {}).await;
    assert!(first.is_err());
    assert!(cached_ids(&db, a).is_empty());

    let added = load_older(&db, &gmail, a, &ALL_MAIL, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(added, 3);
    assert_eq!(cached_ids(&db, a), ["t1", "t2", "t4"]);
    assert!(cursor.exhausted);
}

#[tokio::test]
async fn searching_gmail_shows_what_it_matched_in_the_search_view() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    // Gmail's search for "zebra" matches t1 (cached, but on a word only in
    // its body) and t2 (not cached yet).
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "Zebra"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t2" }, { "id": "t1" }]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "Zebra".into(),
        with_spam_trash: false,
    };
    let list = |db: &Db| {
        query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: view.clone(),
                cursor: None,
                limit: 50,
            },
        )
        .unwrap()
        .threads
        .len()
    };
    assert_eq!(list(&db), 0, "nothing local mentions zebra");

    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    let added = load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(added, 1, "t2 fetched");
    assert_eq!(
        list(&db),
        2,
        "both Gmail matches show, whatever the case typed"
    );
    assert!(cursor.exhausted);
}

/// A search the cache answers (`in:`, `is:`, `label:`, `from:`, `subject:`
/// and `cc:` alone)
/// checks what Gmail sends against the cache and records no hits: a cached
/// conversation Gmail matched shows only once the cache agrees, as for a
/// saved search; the next sync brings a change made in Gmail meanwhile.
#[tokio::test]
async fn a_search_the_cache_answers_records_no_hits() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    // Gmail says both are starred; the cache's t1 isn't (not synced yet).
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "is:starred"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t2" }, { "id": "t1" }]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "is:starred".into(),
        with_spam_trash: false,
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    let added = load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(added, 1, "t2 fetched");
    let hits: i64 = db
        .conn()
        .query_row("SELECT COUNT(*) FROM search_hits", [], |r| r.get(0))
        .unwrap();
    assert_eq!(hits, 0);
    let page = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view,
            cursor: None,
            limit: 50,
        },
    )
    .unwrap();
    let subjects: Vec<&str> = page.threads.iter().map(|t| t.subject.as_str()).collect();
    assert_eq!(subjects, ["Invoice #42"], "t2 only");
}

/// A `to:` search is answered by the cache, but Gmail's matches are still
/// recorded for it: an email cached before Bcc was kept can match only on
/// a Bcc line the cache doesn't know yet.
#[tokio::test]
async fn a_to_search_records_gmails_hits() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "to:jordan"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t2" }, { "id": "t1" }]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "to:jordan".into(),
        with_spam_trash: false,
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    let hits: i64 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM search_hits WHERE query = ?1",
            [mail_core::db::query::search_key("to:jordan", false)],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(hits, 2);
}

/// Gmail's matches for conversations already cached change what the list
/// and a saved search's count show, so the app is told, as when a chunk is
/// fetched.
#[tokio::test]
async fn matches_on_cached_conversations_say_the_mail_changed() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "to:jordan"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t1" }]
        })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "to:jordan".into(),
        with_spam_trash: false,
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    let told = std::sync::atomic::AtomicUsize::new(0);
    let added = load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {
        told.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    })
    .await
    .unwrap();
    assert_eq!(added, 0);
    assert_eq!(told.load(std::sync::atomic::Ordering::Relaxed), 1);
    // Walked again, nothing new is noted, and nothing is said.
    let mut cursor = OlderCursor::default();
    load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {
        told.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    })
    .await
    .unwrap();
    assert_eq!(told.into_inner(), 1);
}

/// A match already noted is said even when the next page fails.
#[tokio::test]
async fn matches_noted_before_a_failure_still_say_the_mail_changed() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "to:jordan"))
        .and(query_param("pageToken", "p2"))
        .respond_with(ResponseTemplate::new(400))
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "to:jordan"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t1" }],
            "nextPageToken": "p2"
        })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "to:jordan".into(),
        with_spam_trash: false,
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    let told = std::sync::atomic::AtomicUsize::new(0);
    let result = load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {
        told.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    })
    .await;
    assert!(result.is_err());
    assert_eq!(told.into_inner(), 1);
}

#[tokio::test]
async fn searching_spam_and_trash_asks_gmail_for_them() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "invoice"))
        .and(query_param("includeSpamTrash", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "invoice"))
        .and(query_param_is_missing("includeSpamTrash"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    for with_spam_trash in [true, false] {
        let view = MailView::Search {
            text: "invoice".into(),
            with_spam_trash,
        };
        let mut cursor = OlderCursor::default();
        load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
            .await
            .unwrap();
        assert!(cursor.exhausted);
    }
}

/// Code review R5-03: a conversation Gmail's search matched kept that hit
/// after one of its emails went to Trash or Spam, so a search without them
/// still found it, perhaps only by that email's words (Gmail's hits don't
/// say which email matched). A hit now counts only for conversations with
/// nothing in Spam or Trash; mixed ones must match on their visible emails.
#[tokio::test]
async fn gmails_hit_stops_counting_once_an_email_in_it_is_hidden() {
    use mail_core::db::query;
    for hidden in ["TRASH", "SPAM"] {
        let server = MockServer::start().await;
        Mock::given(path("/gmail/v1/users/me/threads"))
            .and(query_param("q", "Zebra"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "threads": [{ "id": "t1" }]
            })))
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        cache(&db, a, "thread_t1.json");
        let view = MailView::Search {
            text: "Zebra".into(),
            with_spam_trash: false,
        };
        let found = |db: &Db| {
            query::list_threads(
                &db.conn(),
                &ListQuery {
                    accounts: AccountFilter::All,
                    view: view.clone(),
                    cursor: None,
                    limit: 50,
                },
            )
            .unwrap()
            .threads
            .len()
        };
        let (gmail, _) = client(&server.uri());
        let mut cursor = OlderCursor::default();
        load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
            .await
            .unwrap();
        assert_eq!(found(&db), 1, "{hidden}: Gmail's hit shows");

        // One of its two emails moves to Trash (or Spam); the other stays.
        let mut thread: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
        thread.messages[1].label_ids = vec![hidden.into()];
        store::upsert_thread(&mut db.conn(), a, &parse::thread_to_incoming(&thread)).unwrap();
        assert_eq!(found(&db), 0, "{hidden}: the hit no longer counts");

        // R6-05: once the hidden email is deleted for good, Gmail's old
        // hit (perhaps for its words) mustn't count again.
        thread.messages.pop();
        store::upsert_thread(&mut db.conn(), a, &parse::thread_to_incoming(&thread)).unwrap();
        assert_eq!(
            found(&db),
            0,
            "{hidden}: deleting it doesn't bring the hit back"
        );
    }
}

/// R6-05 by the other route: `history.list` reports the hidden email
/// deleted (`delete_messages`), not a whole new copy of the thread.
#[tokio::test]
async fn a_deleted_email_takes_gmails_hit_with_it() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "Zebra"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t1" }]
        })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::Search {
        text: "Zebra".into(),
        with_spam_trash: false,
    };
    let found = |db: &Db| {
        query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: view.clone(),
                cursor: None,
                limit: 50,
            },
        )
        .unwrap()
        .threads
        .len()
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(found(&db), 1, "Gmail's hit shows");
    let thread: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    let gone = thread.messages[1].id.clone();
    store::delete_messages(&mut db.conn(), a, &[gone]).unwrap();
    assert_eq!(found(&db), 0, "the hit went with the email");
}

/// Code review R7-03: storage lets an email move to another thread, but
/// the thread it left kept Gmail's saved hits (and its old counts), so a
/// hit that may have matched the moved, hidden email counted again.
#[test]
fn an_email_moving_threads_takes_the_old_threads_hits_with_it() {
    use mail_core::db::query;
    use mail_core::db::store::{IncomingMessage, IncomingThread};
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let email = |id: &str, labels: &[&str]| IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: labels.iter().map(|l| l.to_string()).collect(),
        internal_date: 1_000,
        subject: "Plans".into(),
        snippet: format!("{id} words"),
        from: Some(Address {
            name: None,
            email: "probe@example.com".into(),
        }),
        ..Default::default()
    };
    let thread = |gid: &str, messages: Vec<IncomingMessage>| {
        store::upsert_thread(
            &mut db.conn(),
            a,
            &IncomingThread {
                gmail_thread_id: gid.into(),
                messages,
            },
        )
        .unwrap()
    };
    let old = thread(
        "old",
        vec![email("keep", &["INBOX"]), email("moving", &["TRASH"])],
    );
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id) VALUES (?1, ?2, ?3)",
            rusqlite::params![a, query::search_key("Zebra", false), old],
        )
        .unwrap();
    let found = || {
        query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: MailView::Search {
                    text: "Zebra".into(),
                    with_spam_trash: false,
                },
                cursor: None,
                limit: 50,
            },
        )
        .unwrap()
        .threads
        .len()
    };
    assert_eq!(found(), 0, "the hidden email holds the hit back");
    // R8-04: a summary and reply ideas written while the moving email was
    // in the old thread. They're kept while the newest email is the same,
    // so they'd outlive an older email leaving.
    let newest: i64 = db
        .conn()
        .query_row(
            "SELECT MAX(id) FROM messages WHERE thread_id = ?1",
            [old],
            |r| r.get(0),
        )
        .unwrap();
    db.conn()
        .execute_batch(&format!(
            "INSERT INTO ai_summaries (account_id, thread_id, kind, provider, newest_message_id, text, created_at)
               VALUES ({a}, {old}, 'full', 'apple', {newest}, 'covers both', 0);
             INSERT INTO ai_reply_ideas (account_id, thread_id, forward, newest_message_id, ideas, created_at)
               VALUES ({a}, {old}, 0, {newest}, '[\"covers both\"]', 0);",
            a = a.0,
            old = old.0
        ))
        .unwrap();
    let cached = || -> i64 {
        db.conn()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM ai_summaries WHERE thread_id = ?1)
                      + (SELECT COUNT(*) FROM ai_reply_ideas WHERE thread_id = ?1)",
                [old],
                |r| r.get(0),
            )
            .unwrap()
    };
    let count = || -> i64 {
        db.conn()
            .query_row(
                "SELECT message_count FROM threads WHERE id = ?1",
                [old],
                |r| r.get(0),
            )
            .unwrap()
    };

    // Checked straight after the move, before anything else stores the
    // old thread (question 4: so its own refresh is what's tested).
    thread("new", vec![email("moving", &["TRASH"])]);
    assert_eq!(found(), 0, "the hit went when the email left");
    assert_eq!(count(), 1, "the old thread's count follows");
    assert_eq!(cached(), 0, "its AI results went too (R8-04)");

    thread("old", vec![email("keep", &["INBOX"])]);
    assert_eq!(found(), 0);
    assert_eq!(count(), 1);
}

/// Code review R9-01: a normal sync deleting an older email (a fresh copy
/// of the thread without it, or `history.list`'s deletion) left the
/// thread's cached AI summary and reply ideas, which covered that email;
/// they're only rechecked against the newest email, which didn't change.
#[test]
fn a_deleted_email_takes_the_threads_ai_results_with_it() {
    use mail_core::db::store::{IncomingMessage, IncomingThread};
    for by_history in [false, true] {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let email = |id: &str, at: i64| IncomingMessage {
            gmail_message_id: id.into(),
            label_ids: vec!["INBOX".into()],
            internal_date: at,
            subject: "Plans".into(),
            snippet: format!("{id} words"),
            from: Some(Address {
                name: None,
                email: "probe@example.com".into(),
            }),
            ..Default::default()
        };
        let store = |messages: Vec<IncomingMessage>| {
            store::upsert_thread(
                &mut db.conn(),
                a,
                &IncomingThread {
                    gmail_thread_id: "t".into(),
                    messages,
                },
            )
            .unwrap()
        };
        let thread = store(vec![email("older", 1_000), email("newest", 2_000)]);
        let newest: i64 = db
            .conn()
            .query_row(
                "SELECT MAX(id) FROM messages WHERE thread_id = ?1",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        db.conn()
            .execute_batch(&format!(
                "INSERT INTO ai_summaries (account_id, thread_id, kind, provider, newest_message_id, text, created_at)
                   VALUES ({a}, {t}, 'full', 'apple', {newest}, 'covers both', 0);
                 INSERT INTO ai_reply_ideas (account_id, thread_id, forward, newest_message_id, ideas, created_at)
                   VALUES ({a}, {t}, 0, {newest}, '[\"covers both\"]', 0);",
                a = a.0,
                t = thread.0
            ))
            .unwrap();
        if by_history {
            store::delete_messages(&mut db.conn(), a, &["older".to_string()]).unwrap();
        } else {
            store(vec![email("newest", 2_000)]);
        }
        let cached: i64 = db
            .conn()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM ai_summaries WHERE thread_id = ?1)
                      + (SELECT COUNT(*) FROM ai_reply_ideas WHERE thread_id = ?1)",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cached, 0, "by_history={by_history}");
    }
}

/// A draft leaving a conversation (each save replaces its message, and a
/// discarded one goes) doesn't touch its AI summary or reply ideas: both
/// leave drafts out. Forgetting them made every save of a reply throw the
/// summary away, so it was written again (a cloud request for Claude or
/// ChatGPT) the next time it was needed.
#[test]
fn a_draft_leaving_keeps_the_threads_ai_results() {
    use mail_core::db::store::{IncomingMessage, IncomingThread};
    for by_history in [false, true] {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let email = |id: &str, at: i64, label: &str| IncomingMessage {
            gmail_message_id: id.into(),
            label_ids: vec![label.into()],
            internal_date: at,
            subject: "Plans".into(),
            snippet: format!("{id} words"),
            from: Some(Address {
                name: None,
                email: "probe@example.com".into(),
            }),
            ..Default::default()
        };
        let store = |messages: Vec<IncomingMessage>| {
            store::upsert_thread(
                &mut db.conn(),
                a,
                &IncomingThread {
                    gmail_thread_id: "t".into(),
                    messages,
                },
            )
            .unwrap()
        };
        let thread = store(vec![
            email("older", 1_000, "INBOX"),
            email("newest", 2_000, "INBOX"),
            email("draft1", 3_000, "DRAFT"),
        ]);
        // Saved results for the conversation, written in SQL alone (no
        // values from the test's code go into it).
        db.conn()
            .execute_batch(
                "INSERT INTO ai_summaries (account_id, thread_id, kind, provider, newest_message_id, text, created_at)
                   SELECT account_id, thread_id, 'full', 'apple', id, 'covers both', 0
                   FROM messages WHERE gmail_message_id = 'newest';
                 INSERT INTO ai_reply_ideas (account_id, thread_id, forward, newest_message_id, ideas, created_at)
                   SELECT account_id, thread_id, 0, id, '[\"covers both\"]', 0
                   FROM messages WHERE gmail_message_id = 'newest';",
            )
            .unwrap();
        if by_history {
            store::delete_messages(&mut db.conn(), a, &["draft1".to_string()]).unwrap();
        } else {
            // The draft saved again: Gmail gave it a new message.
            store(vec![
                email("older", 1_000, "INBOX"),
                email("newest", 2_000, "INBOX"),
                email("draft2", 3_500, "DRAFT"),
            ]);
        }
        let cached: i64 = db
            .conn()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM ai_summaries WHERE thread_id = ?1)
                      + (SELECT COUNT(*) FROM ai_reply_ideas WHERE thread_id = ?1)",
                [thread],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(cached, 2, "by_history={by_history}");
    }
}

/// A saved search only Gmail can answer (`has:` here) records what Gmail
/// matched, so its list shows it, as a search does.
#[tokio::test]
async fn a_saved_search_gmail_answers_lists_what_gmail_matched() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "has:attachment"))
        .and(query_param_is_missing("includeSpamTrash"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t2" }, { "id": "t1" }]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    cache(&db, a, "thread_t1.json");
    let view = MailView::SavedSearchDraft {
        query: "has:attachment".into(),
    };
    let list = |db: &Db| {
        query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: view.clone(),
                cursor: None,
                limit: 50,
            },
        )
        .unwrap()
        .threads
        .len()
    };
    assert_eq!(list(&db), 0, "nothing recorded yet");
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    assert_eq!(list(&db), 2, "the cached and the fetched match both show");
}

/// A saved search the cache answers that looks in Trash asks Gmail for
/// Spam and Trash too when it pages, and one that doesn't, without them.
#[tokio::test]
async fn a_saved_search_for_trash_pages_gmail_with_spam_and_trash() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "in:trash from:maya"))
        .and(query_param("includeSpamTrash", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "in:inbox from:maya"))
        .and(query_param_is_missing("includeSpamTrash"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    for query in ["in:trash from:maya", "in:inbox from:maya"] {
        let view = MailView::SavedSearchDraft {
            query: query.into(),
        };
        let mut cursor = OlderCursor::default();
        load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
            .await
            .unwrap();
        assert!(cursor.exhausted);
    }
}

/// A saved search only Gmail answers that names Trash asks Gmail for Spam
/// and Trash, and its list shows a match that's wholly in Trash.
#[tokio::test]
async fn a_saved_search_gmail_answers_that_names_trash_keeps_trashed_matches() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "in:trash has:attachment"))
        .and(query_param("includeSpamTrash", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t1" }]
        })))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    // t1 cached, every email of it in Trash.
    let mut thread: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    for m in thread.messages.iter_mut() {
        m.label_ids = vec!["TRASH".into()];
    }
    store::upsert_thread(&mut db.conn(), a, &parse::thread_to_incoming(&thread)).unwrap();
    let view = MailView::SavedSearchDraft {
        query: "in:trash has:attachment".into(),
    };
    let (gmail, _) = client(&server.uri());
    let mut cursor = OlderCursor::default();
    load_older(&db, &gmail, a, &view, 25, &mut cursor, &|| {})
        .await
        .unwrap();
    let shown = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view,
            cursor: None,
            limit: 50,
        },
    )
    .unwrap();
    assert_eq!(shown.threads.len(), 1);
}

#[test]
fn only_the_accounts_a_search_names_are_asked() {
    use mail_core::sync::older::accounts_to_ask;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a");
    let b = add_account(&db, "sub-b");
    let email: String = db
        .conn()
        .query_row("SELECT email FROM accounts WHERE id = ?1", [a], |r| {
            r.get(0)
        })
        .unwrap();
    let view = MailView::Search {
        text: format!("account:{email} invoice"),
        with_spam_trash: false,
    };
    let both = AccountFilter::Only(vec![a, b]);
    assert_eq!(accounts_to_ask(&db.conn(), &both, &view).unwrap(), [a]);
    assert_eq!(
        accounts_to_ask(&db.conn(), &AccountFilter::All, &view).unwrap(),
        [a]
    );
    let all = MailView::Search {
        text: "invoice".into(),
        with_spam_trash: false,
    };
    assert_eq!(accounts_to_ask(&db.conn(), &both, &all).unwrap(), [a, b]);
    assert_eq!(
        accounts_to_ask(&db.conn(), &AccountFilter::All, &all).unwrap(),
        [a, b]
    );
}

#[test]
fn older_mail_is_asked_only_of_the_accounts_a_view_covers() {
    use mail_core::sync::older::accounts_to_ask;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a");
    let b = add_account(&db, "sub-b");
    let c = add_account(&db, "sub-c");
    let folder = MailView::System {
        label: SystemLabel::Inbox,
    };
    let search = MailView::Search {
        text: "invoice".into(),
        with_spam_trash: false,
    };
    let saved = MailView::SavedSearchDraft {
        query: "invoice".into(),
    };
    let asked = |view: &MailView| accounts_to_ask(&db.conn(), &AccountFilter::All, view).unwrap();
    for view in [&folder, &search, &saved] {
        assert_eq!(asked(view), [a, b, c], "{view:?}");
    }

    // Left out of All accounts: out of its folders, still searched.
    accounts::set_in_all(&db.conn(), b, false).unwrap();
    assert_eq!(asked(&folder), [a, c]);
    assert_eq!(asked(&search), [a, b, c]);
    assert_eq!(asked(&saved), [a, b, c]);

    // Turned off: not asked for anything.
    accounts::set_active(&db.conn(), c, false).unwrap();
    assert_eq!(asked(&folder), [a]);
    assert_eq!(asked(&search), [a, b]);
    assert_eq!(asked(&saved), [a, b]);
}

#[test]
fn account_terms_stay_out_of_gmails_search() {
    use mail_core::sync::older::gmail_filter;
    let db = Db::open_in_memory().unwrap();
    let home = add_account(&db, "sub-home");
    let view = |text: &str| MailView::Search {
        text: text.into(),
        with_spam_trash: false,
    };
    let email: String = db
        .conn()
        .query_row("SELECT email FROM accounts WHERE id = ?1", [home], |r| {
            r.get(0)
        })
        .unwrap();
    let piece = email.split('@').next().unwrap().to_string();
    // Its own account: Gmail gets the rest, or All Mail when nothing's left.
    assert_eq!(
        gmail_filter(&db.conn(), home, &view(&format!("account:{piece} invoice"))).unwrap(),
        Some((None, Some("invoice".into())))
    );
    assert_eq!(
        gmail_filter(&db.conn(), home, &view(&format!("account:{piece}"))).unwrap(),
        Some((None, None))
    );
    // Another account's, or left out with `-`: nothing to ask Gmail.
    assert_eq!(
        gmail_filter(&db.conn(), home, &view("account:nowhere.example invoice")).unwrap(),
        None
    );
    assert_eq!(
        gmail_filter(
            &db.conn(),
            home,
            &view(&format!("-account:{piece} invoice"))
        )
        .unwrap(),
        None
    );
}

/// A search from the box with `account:` and `in:trash`, with Spam and
/// Trash off in Settings: only the account it names asks Gmail, without
/// the account term and with Spam and Trash (the text names Trash), and
/// the list shows the match that's wholly in Trash, under the key it was
/// recorded with.
#[tokio::test]
async fn a_search_with_account_asks_only_that_account_and_keeps_its_trash() {
    use mail_core::db::query;
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("q", "in:trash has:attachment"))
        .and(query_param("includeSpamTrash", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": [{ "id": "t1" }]
        })))
        // One request: the account left out asks nothing.
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let email: String = db
        .conn()
        .query_row("SELECT email FROM accounts WHERE id = ?1", [a], |r| {
            r.get(0)
        })
        .unwrap();
    let mut thread: Thread = serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    for m in thread.messages.iter_mut() {
        m.label_ids = vec!["TRASH".into()];
    }
    store::upsert_thread(&mut db.conn(), a, &parse::thread_to_incoming(&thread)).unwrap();
    // As the desktop's commands pass it on (`search_box_view`).
    let view = mail_core::db::local_search::search_box_view(MailView::Search {
        text: format!("account:{email} in:trash has:attachment"),
        with_spam_trash: false,
    });
    let (gmail, _) = client(&server.uri());
    for account in [a, b] {
        let mut cursor = OlderCursor::default();
        load_older(&db, &gmail, account, &view, 25, &mut cursor, &|| {})
            .await
            .unwrap();
    }
    let shown = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view,
            cursor: None,
            limit: 50,
        },
    )
    .unwrap();
    assert_eq!(shown.threads.len(), 1);
}
