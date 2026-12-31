//! Full sync, incremental sync and per-account worker independence, driven
//! by Gmail JSON fixtures served from a mock server.

use crate::common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::*;
use mail_core::auth::tokens::MemoryStore;
use mail_core::db::{accounts, query, store, Db};
use mail_core::model::*;
use mail_core::sync::*;
use wiremock::matchers::{method, path};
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

fn config() -> SyncConfig {
    SyncConfig {
        body_prefetch: 0,
        ..SyncConfig::default()
    }
}

fn inbox(db: &Db, accounts: AccountFilter) -> Vec<ThreadSummary> {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts,
            view: MailView::System {
                label: SystemLabel::Inbox,
            },
            cursor: None,
            limit: 100,
        },
    )
    .unwrap()
    .threads
}

async fn run(db: &Db, server: &MockServer, account: AccountId) -> mail_core::Result<SyncOutcome> {
    let (gmail, _) = client(&server.uri());
    let cfg = config();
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
}

fn initial_batch() -> BatchResponder {
    BatchResponder(HashMap::from([
        ("t1", "thread_t1.json"),
        ("t2", "thread_t2.json"),
        ("t4", "thread_t4.json"),
    ]))
}

#[tokio::test]
async fn full_sync_fills_the_cache_and_records_history_id() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");

    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Full);

    let threads = inbox(&db, AccountFilter::All);
    assert_eq!(
        threads
            .iter()
            .map(|t| t.subject.as_str())
            .collect::<Vec<_>>(),
        vec!["Invoice #42", "Lunch Friday"]
    );
    assert!(threads[0].starred && !threads[0].has_attachments);
    assert!(threads[1].unread);
    assert_eq!(threads[1].message_count, 2);
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9000));
    let labels = query::user_labels(&db.conn(), &AccountFilter::All).unwrap();
    assert_eq!(labels[0].name, "Work");
    assert_eq!(labels[0].color_bg.as_deref(), Some("#4986e7"));
    // t2 is in both INBOX and STARRED listings but fetched once.
    let batch_calls = server
        .received_requests()
        .await
        .unwrap()
        .into_iter()
        .filter(|r| r.url.path() == "/batch/gmail/v1")
        .count();
    assert_eq!(batch_calls, 1);
}

#[tokio::test]
async fn incremental_sync_applies_history() {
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
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();

    // History: t3 added, t1 archived, t2's only message deleted.
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("history.json"), "application/json"),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(BatchResponder(HashMap::from([
            ("t1", "thread_t1_archived.json"),
            ("t3", "thread_t3.json"),
        ])))
        .with_priority(2)
        .mount(&server)
        .await;

    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Incremental);
    let threads = inbox(&db, AccountFilter::All);
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0].subject, "Hello there");
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9005));
    // Archived t1 is still cached (findable by search), just not in the inbox.
    let search = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::Search {
                text: "lunch".into(),
                with_spam_trash: false,
            },
            cursor: None,
            limit: 10,
        },
    )
    .unwrap();
    assert_eq!(search.threads.len(), 1);
    // Deleted t2 is gone everywhere.
    let starred = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::System {
                label: SystemLabel::Starred,
            },
            cursor: None,
            limit: 10,
        },
    )
    .unwrap();
    assert!(starred.threads.is_empty());
}

#[tokio::test]
async fn expired_history_falls_back_to_full_resync() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(404).set_body_raw(fixture("error_404.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    store::set_history_id(&db.conn(), account, Some(1), false).unwrap();
    // A thread that no longer exists in the mailbox window must not survive the resync.
    store::upsert_thread(
        &mut db.conn(),
        account,
        &store::IncomingThread {
            gmail_thread_id: "stale".into(),
            messages: vec![store::IncomingMessage {
                gmail_message_id: "old".into(),
                label_ids: vec!["INBOX".into()],
                ..Default::default()
            }],
        },
    )
    .unwrap();

    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Full);
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9000));
    assert_eq!(inbox(&db, AccountFilter::All).len(), 2);
}

/// A body fetched for a message whose row stopped being that message
/// during the fetch is not written to the row. IDs are no longer given out
/// again (`two_accounts::a_deleted_ids_never_come_back_for_another_account`)
/// and the database refuses an insert that would reuse one, so this is the
/// second guard: the row is made into another message by hand. Each part of the check on its own: another account with the same
/// Gmail ID, the same account with another, and both.
#[tokio::test]
async fn fetch_body_skips_a_row_that_became_another_message() {
    for (other_account, other_gmail_id) in [(true, "m3"), (false, "mb"), (true, "mb")] {
        let server = MockServer::start().await;
        mount_mailbox(&server).await;
        Mock::given(method("POST"))
            .and(path("/batch/gmail/v1"))
            .respond_with(initial_batch())
            .mount(&server)
            .await;
        // Asked for exactly once: the fetch read the row before it changed
        // (a change before that would fetch another ID and pass for the
        // wrong reason).
        Mock::given(path("/gmail/v1/users/me/messages/m3"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_raw(fixture("message_m3_full.json"), "application/json")
                    .set_delay(Duration::from_millis(300)),
            )
            .expect(1)
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        let b = add_account(&db, "b");
        run(&db, &server, a).await.unwrap();
        let t2 = inbox(&db, AccountFilter::All)[0].id;
        let m3 = query::thread_detail(&db.conn(), t2).unwrap().messages[0].id;
        let (gmail, _) = client(&server.uri());
        let owner = if other_account { b } else { a };

        let swap = async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            // The message goes, and another takes its row ID: what the
            // database now refuses (`an_insert_that_would_reuse_an_id_is_refused`),
            // so its refusal is lifted to reach the second guard.
            let conn = db.conn();
            conn.execute("DROP TRIGGER messages_refuse_used_id", [])
                .unwrap();
            conn.execute("DELETE FROM messages WHERE id = ?1", [m3])
                .unwrap();
            conn.execute(
                "INSERT INTO threads (account_id, gmail_thread_id) VALUES (?1, 'tb')",
                [owner],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO messages (id, account_id, thread_id, gmail_message_id, internal_date)
                 VALUES (?1, ?2, last_insert_rowid(), ?3, 0)",
                rusqlite::params![m3, owner, other_gmail_id],
            )
            .unwrap();
        };
        let (fetched, ()) = tokio::join!(fetch_body(&db, &gmail, m3), swap);

        let case = format!("other account: {other_account}, Gmail ID: {other_gmail_id}");
        assert!(
            matches!(fetched, Err(mail_core::CoreError::NotFound(_))),
            "{case}"
        );
        assert_eq!(store::get_body(&db.conn(), m3).unwrap(), None, "{case}");
        assert!(
            store::attachments_for(&db.conn(), m3).unwrap().is_empty(),
            "{case}"
        );
        server.verify().await;
    }
}

/// An invitation's calendar part, fetched after its body was stored, is
/// recorded only on the message it was fetched for (`calendar::invite_for`).
#[tokio::test]
async fn a_calendar_part_is_kept_only_for_its_own_message() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/messages/m3"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_raw(fixture("message_m3_full.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    run(&db, &server, a).await.unwrap();
    let t2 = inbox(&db, AccountFilter::All)[0].id;
    let m3 = query::thread_detail(&db.conn(), t2).unwrap().messages[0].id;
    let (gmail, _) = client(&server.uri());
    fetch_body(&db, &gmail, m3).await.unwrap();
    let ics = Some("BEGIN:VCALENDAR\nEND:VCALENDAR");

    // Fetched for another message than the row is now: nothing is kept.
    store::set_calendar(&db.conn(), m3, b, "m3", ics).unwrap();
    store::set_calendar(&db.conn(), m3, a, "other", ics).unwrap();
    assert_eq!(store::calendar(&db.conn(), m3).unwrap(), Some(None));
    // For this message: kept.
    store::set_calendar(&db.conn(), m3, a, "m3", ics).unwrap();
    assert_eq!(
        store::calendar(&db.conn(), m3).unwrap(),
        Some(ics.map(String::from))
    );
}

#[tokio::test]
async fn fetch_body_downloads_once_then_uses_cache() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/messages/m3"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_raw(fixture("message_m3_full.json"), "application/json"),
        )
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();
    let t2 = inbox(&db, AccountFilter::All)[0].id;
    let m3 = query::thread_detail(&db.conn(), t2).unwrap().messages[0].id;
    let (gmail, _) = client(&server.uri());

    let body = fetch_body(&db, &gmail, m3).await.unwrap();
    assert!(body.html.unwrap().contains("Pay now"));
    fetch_body(&db, &gmail, m3).await.unwrap();
    // The body is now searchable.
    let hits = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::Search {
                text: "vendor.example/pay".into(),
                with_spam_trash: false,
            },
            cursor: None,
            limit: 10,
        },
    )
    .unwrap();
    assert_eq!(hits.threads.len(), 1);
}

#[derive(Default)]
struct Recorder {
    statuses: Mutex<Vec<AccountSyncState>>,
    changed: Mutex<Vec<AccountId>>,
    profile_changed: Mutex<Vec<AccountId>>,
    lines: Mutex<Vec<String>>,
    /// Each `new_mail` call: the Inbox list and the all-mail list.
    new_mail: Mutex<Vec<(Vec<MessageId>, Vec<MessageId>)>>,
}

impl SyncEvents for Recorder {
    fn status(&self, s: AccountSyncState) {
        self.statuses.lock().unwrap().push(s);
    }
    fn progress(&self, _: SyncProgress) {}
    fn mail_changed(&self, a: AccountId) {
        self.changed.lock().unwrap().push(a);
    }
    fn log(&self, _: AccountId, line: &str) {
        self.lines.lock().unwrap().push(line.to_string());
    }
    fn account_changed(&self, a: AccountId) {
        self.profile_changed.lock().unwrap().push(a);
    }
    fn new_mail(&self, _: AccountId, inbox: &[MessageId], all: &[MessageId]) {
        self.new_mail
            .lock()
            .unwrap()
            .push((inbox.to_vec(), all.to_vec()));
    }
}

impl Recorder {
    fn last_status(&self, a: AccountId) -> Option<SyncStatus> {
        self.statuses
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|s| s.account_id == a)
            .map(|s| s.status)
    }
}

/// The sync log never carries what Google (or a proxy posing as Google)
/// wrote: an answer in Google's shape that echoes the request shows up in
/// the window, but the log line has only its status.
#[tokio::test]
async fn a_failed_sync_logs_the_status_not_googles_message() {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
            "error": {
                "code": 400,
                "message": "Invalid query from:ada@example.com subject:madeupsecret",
                "errors": [{ "reason": "invalidArgument" }]
            }
        })))
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let failed = loop {
        let found = events
            .lines
            .lock()
            .unwrap()
            .iter()
            .find(|l| l.starts_with("sync failed"))
            .cloned();
        if let Some(line) = found {
            break line;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "no failure line: {:?}",
            events.lines.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert!(failed.contains("Google API error 400"), "{failed}");
    for line in events.lines.lock().unwrap().iter() {
        assert!(!line.contains("ada@example.com"), "{line}");
        assert!(!line.contains("madeupsecret"), "{line}");
    }
}

/// New mail still notifies when a later step of the same pass fails. The
/// pass moves the history cursor past the new mail before it downloads
/// bodies, so if that download fails, the next pass starts after the mail
/// and would never see it as new.
#[tokio::test]
async fn new_mail_notifies_even_when_the_body_download_after_it_fails() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .up_to_n_times(1)
        .with_priority(1)
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();

    // The next pass finds t3, new and unread in the Inbox...
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("history.json"), "application/json"),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(BatchResponder(HashMap::from([
            ("t1", "thread_t1_archived.json"),
            ("t3", "thread_t3.json"),
        ])))
        .with_priority(2)
        .mount(&server)
        .await;
    // ...and then can't download any body: Gmail refuses for good.
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(
            r"^/gmail/v1/users/me/messages/[^/]+$",
        ))
        .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
            "error": { "code": 400, "message": "Bad request" }
        })))
        .mount(&server)
        .await;

    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        SyncConfig {
            body_prefetch: 10,
            ..SyncConfig::default()
        },
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            error_retry: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while events.last_status(account) != Some(SyncStatus::Error) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the pass didn't fail: {:?}",
            events.lines.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9005));
    let notified = events.new_mail.lock().unwrap().clone();
    assert_eq!(notified.len(), 1, "one new_mail call: {notified:?}");
    let (inbox, all) = &notified[0];
    assert_eq!(inbox.len(), 1);
    assert_eq!(all, inbox);
    let (_, thread, _) = store::message_ref(&db.conn(), inbox[0]).unwrap();
    let summary = query::thread_summary(&db.conn(), thread).unwrap();
    assert_eq!(summary.subject, "Hello there");

    // The next pass starts after t3 and fails the same way: t3 isn't
    // announced a second time.
    Mock::given(path("/gmail/v1/users/me/history"))
        .and(wiremock::matchers::query_param("startHistoryId", "9005"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "historyId": "9005" })),
        )
        .with_priority(1)
        .mount(&server)
        .await;
    supervisor.sync_now(Some(&[account]));
    let failures = || {
        events
            .lines
            .lock()
            .unwrap()
            .iter()
            .filter(|l| l.starts_with("sync failed"))
            .count()
    };
    while failures() < 2 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the second pass didn't run: {:?}",
            events.lines.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(events.new_mail.lock().unwrap().len(), 1, "no second call");
}

/// A copy whose paid client Google no longer accepts: passes go on, but the
/// status stays "update required" between them, so the notice to update
/// doesn't go and come back, until a pass works.
#[tokio::test]
async fn a_retired_client_keeps_its_status_while_passes_go_on() {
    // 0: refused; 1: offline; 2: accepted.
    struct Retired(std::sync::atomic::AtomicU8);
    #[async_trait::async_trait]
    impl mail_core::gmail::TokenSource for Retired {
        async fn access_token(&self) -> mail_core::Result<String> {
            match self.0.load(std::sync::atomic::Ordering::SeqCst) {
                0 => Err(mail_core::CoreError::ClientRetired("update".into())),
                1 => Err(mail_core::CoreError::Api {
                    status: 503,
                    message: "busy".into(),
                }),
                _ => Ok("token".into()),
            }
        }
        async fn invalidate(&self) {}
    }
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            error_retry: Duration::from_millis(10),
            backoff_base: Duration::from_millis(10),
            backoff_max: Duration::from_millis(10),
            ..WorkerTiming::default()
        },
    );
    let tokens = Arc::new(Retired(0.into()));
    supervisor.start(
        account,
        mail_core::gmail::GmailClient::with_base_url(http(), tokens.clone(), &server.uri()),
    );
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let failures = |kind: &str| {
        let start = format!("sync failed ({kind})");
        let lines = events.lines.lock().unwrap();
        lines.iter().filter(|l| l.starts_with(&start)).count()
    };
    while failures("client_retired") < 3 {
        assert!(tokio::time::Instant::now() < deadline, "no third pass");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // Google not answering says nothing about the client.
    tokens.0.store(1, std::sync::atomic::Ordering::SeqCst);
    while failures("api") < 2 {
        assert!(tokio::time::Instant::now() < deadline, "no busy pass");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let seen = events.statuses.lock().unwrap().clone();
    let syncing = seen
        .iter()
        .filter(|s| s.status == SyncStatus::Syncing)
        .count();
    assert_eq!(syncing, 1, "only the first pass says so: {seen:?}");
    let state = store::sync_states(&db.conn()).unwrap().remove(0);
    assert_eq!(state.error_kind.as_deref(), Some("client_retired"));

    tokens.0.store(2, std::sync::atomic::Ordering::SeqCst);
    while events.last_status(account) != Some(SyncStatus::Idle) {
        assert!(tokio::time::Instant::now() < deadline, "never recovered");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn one_failing_account_does_not_block_another() {
    // Account A's sign-in is revoked: every call is 401.
    let broken = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(
            ResponseTemplate::new(401).set_body_raw(fixture("error_401.json"), "application/json"),
        )
        .mount(&broken)
        .await;
    // Account B is healthy.
    let healthy = MockServer::start().await;
    mount_mailbox(&healthy).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&healthy)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(a, client(&broken.uri()).0);
    supervisor.start(b, client(&healthy.uri()).0);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !(events.last_status(a) == Some(SyncStatus::AuthError)
        && events.last_status(b) == Some(SyncStatus::Idle))
    {
        assert!(
            tokio::time::Instant::now() < deadline,
            "workers did not settle: {:?}",
            events.statuses.lock().unwrap()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(inbox(&db, AccountFilter::Only(vec![b])).len(), 2);
    assert!(inbox(&db, AccountFilter::Only(vec![a])).is_empty());
    assert!(events.changed.lock().unwrap().contains(&b));
    let states = store::sync_states(&db.conn()).unwrap();
    let a_state = states.iter().find(|s| s.account_id == a).unwrap();
    assert_eq!(a_state.status, SyncStatus::AuthError);
    assert_eq!(a_state.error_kind.as_deref(), Some("auth"));
    // A stays parked until woken; B keeps its worker too.
    assert!(supervisor.is_running(a) && supervisor.is_running(b));
}

/// Removing an account first stops its worker, even mid-request, and waits
/// for it, so a sync in flight can't write into the account being deleted.
/// The other account keeps syncing.
#[tokio::test]
async fn removing_an_account_stops_its_worker_mid_sync() {
    // A's Gmail never answers in time: its worker is stuck mid-request.
    let stalled = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_secs(60)))
        .mount(&stalled)
        .await;
    let healthy = MockServer::start().await;
    mount_mailbox(&healthy).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&healthy)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(a, client(&stalled.uri()).0);
    supervisor.start(b, client(&healthy.uri()).0);
    // Wait until A's request is actually in flight.
    while stalled
        .received_requests()
        .await
        .unwrap_or_default()
        .is_empty()
    {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    tokio::time::timeout(Duration::from_secs(5), supervisor.stop_and_wait(a))
        .await
        .expect("stopping a worker mid-request should not wait for Gmail");
    assert!(!supervisor.is_running(a));
    accounts::remove(&db.conn(), a).unwrap();

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while events.last_status(b) != Some(SyncStatus::Idle) {
        assert!(tokio::time::Instant::now() < deadline, "B did not finish");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(inbox(&db, AccountFilter::Only(vec![b])).len(), 2);
    assert!(supervisor.is_running(b));
    let remaining = accounts::list(&db.conn()).unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].id, b);
}

#[tokio::test]
async fn interrupted_full_sync_resumes_without_refetching() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    // First attempt: the batch call fails hard (as when quota runs out and
    // retries are exhausted), after t1 was already written.
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(ResponseTemplate::new(429))
        .with_priority(1)
        .up_to_n_times(4)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    // Simulate t1 having been fetched by the interrupted attempt.
    store::begin_full_sync(&db.conn(), account, 9000).unwrap();
    let t1: mail_core::gmail::types::Thread =
        serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    store::upsert_thread(
        &mut db.conn(),
        account,
        &mail_core::gmail::parse::thread_to_incoming(&t1),
    )
    .unwrap();

    assert!(matches!(
        run(&db, &server, account).await,
        Err(mail_core::CoreError::RateLimited(_))
    ));
    assert_eq!(
        store::history_id(&db.conn(), account).unwrap(),
        None,
        "not finished yet"
    );
    assert!(store::pending_full_sync(&db.conn(), account)
        .unwrap()
        .is_some());

    // Second attempt succeeds and only asks Google for t2.
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .with_priority(2)
        .mount(&server)
        .await;
    let before = server.received_requests().await.unwrap().len();
    run(&db, &server, account).await.unwrap();
    let requests = server.received_requests().await.unwrap();
    let batch_bodies: Vec<String> = requests[before..]
        .iter()
        .filter(|r| r.url.path() == "/batch/gmail/v1")
        .map(|r| String::from_utf8_lossy(&r.body).into_owned())
        .collect();
    assert_eq!(batch_bodies.len(), 1);
    assert!(batch_bodies[0].contains("/threads/t2?") && !batch_bodies[0].contains("/threads/t1?"));
    // Resumed from the original historyId, without calling getProfile again.
    assert!(!requests[before..]
        .iter()
        .any(|r| r.url.path().ends_with("/profile")));
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9000));
    assert!(store::pending_full_sync(&db.conn(), account)
        .unwrap()
        .is_none());
    assert_eq!(inbox(&db, AccountFilter::All).len(), 2);
}

#[tokio::test]
async fn full_sync_includes_archived_mail_and_records_scope() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();

    // t4 is archived: not in the inbox, but cached and searchable.
    assert_eq!(inbox(&db, AccountFilter::All).len(), 2);
    let found = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::Search {
                text: "oil".into(),
                with_spam_trash: false,
            },
            cursor: None,
            limit: 10,
        },
    )
    .unwrap();
    assert_eq!(found.threads.len(), 1);
    assert_eq!(
        store::scope_version(&db.conn(), account).unwrap(),
        SCOPE_VERSION
    );
}

#[tokio::test]
async fn account_synced_under_old_scope_is_widened_without_refetching() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(r#"{"historyId":"9000"}"#, "application/json"),
        )
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    // As if synced by the old INBOX/STARRED/SENT scope: t1 cached, cursor set.
    let t1: mail_core::gmail::types::Thread =
        serde_json::from_str(&fixture("thread_t1.json")).unwrap();
    store::upsert_thread(
        &mut db.conn(),
        account,
        &mail_core::gmail::parse::thread_to_incoming(&t1),
    )
    .unwrap();
    store::set_history_id(&db.conn(), account, Some(9000), true).unwrap();
    assert_eq!(store::scope_version(&db.conn(), account).unwrap(), 0);

    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Widened);

    // Only the missing threads were fetched; t1 was not.
    let batches: Vec<String> = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.url.path() == "/batch/gmail/v1")
        .map(|r| String::from_utf8_lossy(&r.body).into_owned())
        .collect();
    let all = batches.join("");
    assert!(all.contains("/threads/t2?") && all.contains("/threads/t4?"));
    assert!(!all.contains("/threads/t1?"));
    // No full resync: the cursor is untouched and getProfile wasn't called.
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9000));
    assert!(!server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .any(|r| r.url.path().ends_with("/profile")));
    assert_eq!(
        store::scope_version(&db.conn(), account).unwrap(),
        SCOPE_VERSION
    );

    // The one-time attachment catch-up marked t2 (its PDF), not t1.
    let has = |gmail_id: &str| -> bool {
        db.conn()
            .query_row(
                "SELECT has_attachments FROM threads WHERE gmail_thread_id = ?1",
                [gmail_id],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert!(has("t2") && !has("t1"));

    // The next pass is a plain incremental one.
    assert_eq!(
        run(&db, &server, account).await.unwrap().kind,
        SyncKind::Incremental
    );
}

/// A new account's From addresses (which carry its signatures) are read
/// before its first sync pass, not after it (owner, 2026-10-29: a message
/// written during a first sync had no signature, and Settings → Signatures
/// was empty). Gmail answers the mail slowly here, as for an account with
/// thousands of conversations; the addresses must arrive long before.
#[tokio::test]
async fn a_new_accounts_signatures_arrive_before_its_first_sync_finishes() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch_slowly(Duration::from_millis(1500)))
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/settings/sendAs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "sendAs": [{ "sendAsEmail": "a@x.example", "isPrimary": true, "signature": "<b>Sig</b>" }]
        })))
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    // Within a second, while the mail is still being fetched (it takes
    // 1.5s): the signature is stored, and the account is still syncing.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
    let signature = loop {
        let found = mail_core::compose::identities::list(&db.conn())
            .unwrap()
            .into_iter()
            .find(|i| i.account_id == account)
            .and_then(|i| i.signature);
        if found.is_some() || tokio::time::Instant::now() >= deadline {
            break found;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(signature.as_deref(), Some("<b>Sig</b>"));
    assert_eq!(events.last_status(account), Some(SyncStatus::Syncing));
    assert!(inbox(&db, AccountFilter::Only(vec![account])).is_empty());
}

/// The standard batch answers, after a delay.
fn initial_batch_slowly(delay: Duration) -> SlowBatch {
    SlowBatch(initial_batch(), delay)
}

struct SlowBatch(BatchResponder, Duration);

impl wiremock::Respond for SlowBatch {
    fn respond(&self, request: &wiremock::Request) -> ResponseTemplate {
        self.0.respond(request).set_delay(self.1)
    }
}

/// Batch answers for the standard mailbox plus the thread that history.json
/// says arrives during the sync (t3).
fn batch_with_arrival() -> BatchResponder {
    BatchResponder(HashMap::from([
        ("t1", "thread_t1.json"),
        ("t2", "thread_t2.json"),
        ("t4", "thread_t4.json"),
        ("t3", "thread_t3.json"),
    ]))
}

/// Mail that arrives while a first sync runs is picked up the moment the
/// sync ends, not a poll interval and a body prefetch later (found
/// 2026-10-29: a test message to an account still on its first sync hadn't
/// appeared). The sync reads where Gmail's history stood when it began, so
/// it replays everything since, and notifies about the new mail.
#[tokio::test]
async fn mail_that_arrived_during_a_first_sync_is_caught_up_when_it_ends() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch_with_arrival())
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("history.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");

    let outcome = run(&db, &server, account).await.unwrap();

    assert_eq!(outcome.kind, SyncKind::Full);
    // t3 wasn't in the listing: it arrived afterwards, and is here now.
    assert!(inbox(&db, AccountFilter::All)
        .iter()
        .any(|t| t.subject == "Hello there"));
    assert_eq!(outcome.new_inbox.len(), 1, "its arrival is notified");
    // The cursor is where the catch-up reached, so the next pass starts there.
    assert_eq!(store::history_id(&db.conn(), account).unwrap(), Some(9005));
}

/// A long first sync catches up as it goes, so new mail shows within
/// minutes, not after thousands of old conversations. `catch_up_every` is
/// zero here, so it catches up after every chunk of the fetch.
#[tokio::test]
async fn mail_that_arrives_during_a_long_first_sync_shows_before_it_ends() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    // 130 more conversations in the Inbox: two chunks of fetching. Gmail
    // has none of them when asked (404), which the sync treats as deleted.
    let many: Vec<serde_json::Value> = (1..=130)
        .map(|i| serde_json::json!({ "id": format!("x{i}"), "threadId": format!("x{i}") }))
        .collect();
    use wiremock::matchers::{query_param, query_param_is_missing};
    Mock::given(path("/gmail/v1/users/me/threads"))
        .and(query_param("labelIds", "INBOX"))
        .and(query_param_is_missing("pageToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "threads": many, "resultSizeEstimate": 130
        })))
        .with_priority(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(batch_with_arrival())
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("history.json"), "application/json"),
        )
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");

    // At the last report of the fetch: is the new thread already here, with
    // the first sync still unfinished (it records its cursor only at the end)?
    let seen: Arc<Mutex<Option<(bool, bool)>>> = Arc::new(Mutex::new(None));
    let progress = {
        let (db, seen) = (db.clone(), seen.clone());
        move |p: SyncProgress| {
            // The first time only: the catch-up at the end fetches too.
            if p.phase == SyncPhase::Fetching
                && p.total > 0
                && p.done == p.total
                && seen.lock().unwrap().is_none()
            {
                let ids = store::thread_ids_for_account(&db.conn(), account).unwrap();
                let unfinished = store::history_id(&db.conn(), account).unwrap().is_none();
                *seen.lock().unwrap() = Some((ids.contains("t3"), unfinished));
            }
        }
    };
    let (gmail, _) = client(&server.uri());
    let cfg = SyncConfig {
        catch_up_every: Duration::ZERO,
        ..config()
    };
    SyncEngine {
        db: &db,
        gmail: &gmail,
        account,
        config: &cfg,
        progress: &progress,
    }
    .run()
    .await
    .unwrap();

    assert_eq!(*seen.lock().unwrap(), Some((true, true)));
}

/// Sending isn't held up by a first sync (owner, 2026-10-29: "allow sending
/// while syncing if we don't currently"). Both draw on the account's quota,
/// but a send goes ahead of background sync, so a sync that is waiting on a
/// used-up quota doesn't delay it. The quota here is nearly nothing: the
/// sync's first requests use it up and then wait for tens of seconds.
#[tokio::test]
async fn sending_goes_ahead_while_a_first_sync_waits_on_its_quota() {
    use mail_core::compose::{self, OutgoingMessage};
    use mail_core::gmail::{GmailClient, QuotaPacer};

    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            serde_json::json!({ "id": "sent1", "threadId": "t1", "labelIds": ["SENT"] }),
        ))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/gmail/v1/users/me/threads/t1"))
        .respond_with(
            ResponseTemplate::new(200).set_body_raw(fixture("thread_t1.json"), "application/json"),
        )
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    let tokens = Arc::new(FakeTokens::default());
    let gmail = GmailClient::with_base_url(http(), tokens, &server.uri())
        .with_retry(fast_retry())
        .with_pacer(QuotaPacer::new(0.5, 6.0));

    // The first sync starts and soon runs out of quota.
    let sync = {
        let (db, gmail) = (db.clone(), gmail.clone());
        tokio::spawn(async move {
            let cfg = config();
            let progress = |_: SyncProgress| {};
            SyncEngine {
                db: &db,
                gmail: &gmail,
                account,
                config: &cfg,
                progress: &progress,
            }
            .run()
            .await
        })
    };
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!sync.is_finished(), "the sync should be waiting on quota");

    let message = OutgoingMessage {
        account_id: account,
        from: Address {
            name: None,
            email: "a@x.example".into(),
        },
        to: vec![Address {
            name: None,
            email: "bob@example.com".into(),
        }],
        cc: vec![],
        bcc: vec![],
        subject: "Hello".into(),
        text: "Sent while the first sync was still going".into(),
        html: None,
        attachments: vec![],
        draft: None,
        forwarded: vec![],
        inline_images: vec![],
        replying_to: None,
    };
    // As the app sends: on the interactive path.
    let sent = tokio::time::timeout(
        Duration::from_secs(3),
        compose::send(&db, &gmail.interactive(), &MemoryStore::default(), &message),
    )
    .await
    .expect("the send waited for the sync's quota")
    .unwrap();

    // It went out, was saved locally at once, and the sync is still waiting.
    assert!(sent.is_some());
    assert!(!sync.is_finished());
    sync.abort();
}

/// An account's Google profile is read again (owner request, 2026-10-27):
/// a new picture shows without signing in again, it is asked for at each
/// launch and then not again within the period (many passes, one request);
/// a refresh that fails or finds less keeps what was saved (next test, and
/// `accounts::set_profile`).
#[tokio::test]
async fn a_new_profile_picture_is_saved_and_asked_for_once_per_period() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1/userinfo"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "sub": "a", "name": "Ada Lovelace", "picture": "https://x.example/new.png"
        })))
        .expect(1)
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "a@x.example",
            display_name: Some("Ada"),
            avatar_url: Some("https://x.example/old.png"),
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            // Many passes inside the period.
            poll_interval: Duration::from_millis(60),
            profile_every: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let a = accounts::get(&db.conn(), account).unwrap();
        if a.avatar_url.as_deref() == Some("https://x.example/new.png") {
            assert_eq!(a.display_name.as_deref(), Some("Ada Lovelace"));
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the picture never changed"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(*events.profile_changed.lock().unwrap(), vec![account]);
    // Several more passes: no second request (the mock expects exactly one,
    // checked when the server drops).
    tokio::time::sleep(Duration::from_millis(400)).await;
    supervisor.stop(account);
    drop(server);
}

#[tokio::test]
async fn a_profile_that_cant_be_read_keeps_the_saved_picture() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1/userinfo"))
        .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({
            "error": { "code": 403, "message": "Request had insufficient authentication scopes." }
        })))
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "a@x.example",
            display_name: Some("Ada"),
            avatar_url: Some("https://x.example/old.png"),
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    // The pass finishes (its status is Idle) and says why the profile wasn't read.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while events.last_status(account) != Some(SyncStatus::Idle) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the pass never finished"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(
        events
            .lines
            .lock()
            .unwrap()
            .iter()
            .any(|l| l.starts_with("profile unavailable")),
        "{:?}",
        events.lines.lock().unwrap()
    );
    let a = accounts::get(&db.conn(), account).unwrap();
    assert_eq!(a.avatar_url.as_deref(), Some("https://x.example/old.png"));
    assert_eq!(a.display_name.as_deref(), Some("Ada"));
    assert!(events.profile_changed.lock().unwrap().is_empty());
}

/// A profile endpoint that answers slowly (or not at all) must not hold up
/// the mail: the pass starts after the profile read's own short deadline.
#[tokio::test]
async fn a_slow_profile_does_not_hold_up_the_mail() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/v1/userinfo"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_delay(Duration::from_secs(30))
                .set_body_json(serde_json::json!({ "picture": "https://x.example/late.png" })),
        )
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db, "a");
    let events = Arc::new(Recorder::default());
    let supervisor = Supervisor::new(
        tokio::runtime::Handle::current(),
        db.clone(),
        events.clone(),
        config(),
        WorkerTiming {
            poll_interval: Duration::from_secs(3600),
            profile_timeout: Duration::from_millis(150),
            ..WorkerTiming::default()
        },
    );
    supervisor.start(account, client(&server.uri()).0);

    // The mail arrives long before the 30-second answer would have.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    while events.last_status(account) != Some(SyncStatus::Idle) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the mail waited for the profile"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(inbox(&db, AccountFilter::Only(vec![account])).len(), 2);
    assert!(
        events
            .lines
            .lock()
            .unwrap()
            .iter()
            .any(|l| l.starts_with("profile unavailable (network)")),
        "{:?}",
        events.lines.lock().unwrap()
    );
    assert!(accounts::get(&db.conn(), account)
        .unwrap()
        .avatar_url
        .is_none());
}

/// A label recolored in Gmail leaves no history: an incremental pass reads
/// the labels again once five minutes have passed, and says when they
/// changed, so the window is told even with no conversation changed.
#[tokio::test]
async fn a_label_changed_in_gmail_is_read_again_and_reported() {
    let server = MockServer::start().await;
    mount_mailbox(&server).await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(initial_batch())
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();
    // Nothing new in the history from here on.
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!({ "historyId": "9100" })),
        )
        .with_priority(1)
        .mount(&server)
        .await;

    // Read moments ago: not read again, nothing to report.
    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Incremental);
    assert!(!outcome.labels_changed);

    // Due again, and unchanged in Gmail: read, nothing to report. (The
    // first read drops the category labels the fixture's mail mentions but
    // its label list leaves out; Gmail lists them, so a second read is the
    // unchanged one.)
    for _ in 0..2 {
        db.conn()
            .execute("UPDATE sync_state SET labels_synced_at = 0", [])
            .unwrap();
        run(&db, &server, account).await.unwrap();
    }
    db.conn()
        .execute("UPDATE sync_state SET labels_synced_at = 0", [])
        .unwrap();
    assert!(!run(&db, &server, account).await.unwrap().labels_changed);

    // Due again, and a label recolored in Gmail meanwhile.
    let mut labels: serde_json::Value = serde_json::from_str(&fixture("labels.json")).unwrap();
    let list = labels["labels"].as_array_mut().unwrap();
    list.push(serde_json::json!({
        "id": "Label_77",
        "name": "Receipts",
        "type": "user",
        "color": { "backgroundColor": "#4a86e8", "textColor": "#000000" },
    }));
    Mock::given(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(200).set_body_json(labels))
        .with_priority(1)
        .mount(&server)
        .await;
    db.conn()
        .execute("UPDATE sync_state SET labels_synced_at = 0", [])
        .unwrap();
    let outcome = run(&db, &server, account).await.unwrap();
    assert!(outcome.labels_changed);
    assert_eq!(outcome.changed_threads, 0);
}

/// A thread that only deletions touched, and that isn't cached afterwards,
/// isn't fetched: there's nothing left of it to update. One that still has
/// emails, that a record lists an undeleted email of, or that a new email
/// or a label change touched, still is.
#[tokio::test]
async fn threads_only_deletions_emptied_are_not_fetched() {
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
    let account = add_account(&db, "a");
    run(&db, &server, account).await.unwrap();
    let before = server.received_requests().await.unwrap().len();

    let deleted = |id: &str, thread: &str| {
        serde_json::json!({
            "id": "9001",
            "messages": [{ "id": id, "threadId": thread }],
            "messagesDeleted": [{ "message": { "id": id, "threadId": thread } }],
        })
    };
    let history = serde_json::json!({
        "history": [
            // t2's only email: nothing of t2 is left.
            deleted("m3", "t2"),
            // One of t1's two emails: t1 keeps m2.
            deleted("m1", "t1"),
            // An email of never-cached t9, in a record that also lists an
            // email of never-cached t7 it didn't delete.
            {
                "id": "9002",
                "messages": [
                    { "id": "m9", "threadId": "t9" },
                    { "id": "m7", "threadId": "t7" },
                ],
                "messagesDeleted": [{ "message": { "id": "m9", "threadId": "t9" } }],
            },
            // t4's only email goes and a new one arrives, in one record:
            // only the typed addition says t4 lives on.
            {
                "id": "9003",
                "messages": [{ "id": "m5", "threadId": "t4" }],
                "messagesAdded": [{ "message": { "id": "m6", "threadId": "t4", "labelIds": ["INBOX"] } }],
                "messagesDeleted": [{ "message": { "id": "m5", "threadId": "t4" } }],
            },
            // A label change on an email of never-cached t8.
            {
                "id": "9004",
                "messages": [{ "id": "m8", "threadId": "t8" }],
                "labelsAdded": [{ "message": { "id": "m8", "threadId": "t8", "labelIds": ["STARRED"] }, "labelIds": ["STARRED"] }],
            },
        ],
        "historyId": "9005",
    });
    Mock::given(path("/gmail/v1/users/me/history"))
        .respond_with(ResponseTemplate::new(200).set_body_json(history))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(BatchResponder(HashMap::from([
            ("t1", "thread_t1_m2_only.json"),
            ("t4", "thread_t4_m6_only.json"),
        ])))
        .with_priority(2)
        .mount(&server)
        .await;

    let outcome = run(&db, &server, account).await.unwrap();
    assert_eq!(outcome.kind, SyncKind::Incremental);
    assert_eq!(
        outcome.changed_threads, 6,
        "skipped threads still count as changed"
    );

    let asked: String = server.received_requests().await.unwrap()[before..]
        .iter()
        .filter(|r| r.url.path() == "/batch/gmail/v1")
        .map(|r| String::from_utf8_lossy(&r.body).into_owned())
        .collect();
    for (thread, why) in [
        ("t1", "t1 still has an email"),
        ("t4", "t4 got a new email"),
        ("t7", "the record lists t7's email without deleting it"),
        ("t8", "t8 had a label change"),
    ] {
        assert!(asked.contains(&format!("/threads/{thread}?")), "{why}");
    }
    assert!(!asked.contains("/threads/t2?"), "nothing of t2 is left");
    assert!(!asked.contains("/threads/t9?"), "t9 was never cached");

    let conn = db.conn();
    let emails = |thread: &str| -> Vec<String> {
        conn.prepare(
            "SELECT m.gmail_message_id FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE t.account_id = ?1 AND t.gmail_thread_id = ?2 ORDER BY m.gmail_message_id",
        )
        .unwrap()
        .query_map(rusqlite::params![account, thread], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap()
    };
    assert!(store::thread_id_for(&conn, account, "t2")
        .unwrap()
        .is_none());
    assert_eq!(emails("t1"), ["m2"]);
    assert_eq!(emails("t4"), ["m6"]);
}
