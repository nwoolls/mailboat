//! Importing an Apple Mail export into Gmail (`mail_core::import`), against
//! a stand-in for Gmail. Every email here is made up.

mod common;

use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use common::client;
use mail_core::db::{accounts, Db};
use mail_core::import::run::{self, Control, Report};
use mail_core::import::{
    self, ImportOptions, ImportProgress, ImportState, LabelStyle, NewImport, PauseReason,
    SkipReason,
};
use mail_core::model::{AccountId, ImportId};
use wiremock::matchers::{method, path, path_regex, query_param};
use wiremock::{Mock, MockServer, Request, Respond, ResponseTemplate};

fn add_account(db: &Db) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "maya.chen@x.example",
            display_name: Some("Maya Chen"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

fn email(subject: &str, id: &str) -> String {
    format!(
        "From priya@x.example Mon Mar  4 09:00:00 2024\n\
From: Priya Raman <priya@x.example>\n\
To: maya.chen@x.example\n\
Subject: {subject}\n\
Message-ID: <{id}@x.example>\n\
Date: Mon, 4 Mar 2024 09:00:00 +0000\n\
\n\
Made-up text for {subject}.\n\
>From the archive.\n\
\n"
    )
}

/// An Apple Mail export: an Inbox with Clients inside it, and Fernhill
/// inside Clients.
fn export(dir: &Path, inbox: &str, clients: &str, fernhill: &str) -> std::path::PathBuf {
    let root = dir.join("Inbox.mbox");
    for (folder, content) in [
        (root.clone(), inbox),
        (root.join("Clients.mbox"), clients),
        (root.join("Clients.mbox/Fernhill.mbox"), fernhill),
    ] {
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("mbox"), content).unwrap();
        std::fs::write(folder.join("table_of_contents"), "").unwrap();
    }
    root
}

fn all_paths() -> Vec<Vec<String>> {
    vec![
        vec!["Inbox".into()],
        vec!["Inbox".into(), "Clients".into()],
        vec!["Inbox".into(), "Clients".into(), "Fernhill".into()],
    ]
}

fn options() -> ImportOptions {
    ImportOptions {
        labels: LabelStyle::Nested,
        top_to_inbox: true,
        mark_read: true,
    }
}

/// Gives each request the next ID: `{prefix}1`, `{prefix}2`, …
struct Ids {
    prefix: &'static str,
    next: AtomicUsize,
}

impl Respond for Ids {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        let n = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        ResponseTemplate::new(200).set_body_json(
            serde_json::json!({ "id": format!("{}{n}", self.prefix), "threadId": "t" }),
        )
    }
}

fn ids(prefix: &'static str) -> Ids {
    Ids {
        prefix,
        next: AtomicUsize::new(0),
    }
}

/// A new label gets its name as its ID, so a test can read which was used.
struct LabelByName;

impl Respond for LabelByName {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let body: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
        let name = body["name"].as_str().unwrap().to_string();
        ResponseTemplate::new(200)
            .set_body_json(serde_json::json!({ "id": format!("L:{name}"), "name": name }))
    }
}

async fn mount_labels(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "labels": [{ "id": "INBOX", "name": "INBOX", "type": "system" }]
        })))
        .mount(server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(LabelByName)
        .mount(server)
        .await;
}

fn collector() -> (Report, Arc<Mutex<Vec<ImportProgress>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let keep = seen.clone();
    (
        Arc::new(move |p: ImportProgress| keep.lock().unwrap().push(p)),
        seen,
    )
}

/// The JSON metadata part of a multipart upload.
fn metadata(request: &Request) -> serde_json::Value {
    let body = String::from_utf8_lossy(&request.body);
    let start = body.find("\r\n\r\n").unwrap() + 4;
    let end = start + body[start..].find("\r\n--").unwrap();
    serde_json::from_str(&body[start..end]).unwrap()
}

fn start(db: &Db, account: AccountId, source: &Path, opts: ImportOptions) -> ImportId {
    run::create(
        db,
        &NewImport {
            account_id: account,
            source: source.to_string_lossy().into_owned(),
            mailboxes: all_paths(),
            options: opts,
        },
    )
    .unwrap()
}

#[tokio::test]
async fn imports_each_mailbox_with_its_label_and_never_twice() {
    let dir = tempfile::tempdir().unwrap();
    // The same email is in the Inbox and in Fernhill: Gmail gets it once,
    // with both places' labels.
    let shared = email("Site visit", "shared");
    let source = export(
        dir.path(),
        &format!("{}{shared}", email("Invoice", "a")),
        &email("Board deck", "b"),
        &shared,
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .and(query_param("uploadType", "multipart"))
        .and(query_param("internalDateSource", "dateHeader"))
        .and(query_param("neverMarkSpam", "true"))
        .respond_with(ids("m"))
        .expect(3)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m2/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "m2" })))
        .expect(1)
        .mount(&server)
        .await;

    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, seen) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();

    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!(
        (progress.emails, progress.done, progress.skipped),
        (4, 4, 0)
    );
    assert_eq!(progress.bytes_done, progress.bytes);
    let labels: Vec<_> = progress.mailboxes.iter().map(|m| m.label.clone()).collect();
    assert_eq!(
        labels,
        [
            None,
            Some("Clients".into()),
            Some("Clients/Fernhill".into())
        ]
    );

    let requests = server.received_requests().await.unwrap();
    let made: Vec<String> = requests
        .iter()
        .filter(|r| r.method.as_str() == "POST" && r.url.path() == "/gmail/v1/users/me/labels")
        .map(|r| {
            serde_json::from_slice::<serde_json::Value>(&r.body).unwrap()["name"]
                .as_str()
                .unwrap()
                .to_string()
        })
        .collect();
    assert_eq!(made, ["Clients", "Clients/Fernhill"]);
    let imports: Vec<_> = requests
        .iter()
        .filter(|r| r.url.path().ends_with("/messages/import"))
        .collect();
    // Inbox emails go to Gmail's Inbox, read; Clients gets its label.
    assert_eq!(
        metadata(imports[0])["labelIds"],
        serde_json::json!(["INBOX"])
    );
    assert_eq!(
        metadata(imports[2])["labelIds"],
        serde_json::json!(["L:Clients"])
    );
    // The ">From" line went to Gmail as it was written.
    let body = String::from_utf8_lossy(&imports[0].body);
    assert!(body.contains("\nFrom the archive."), "{body}");
    assert!(!body.contains(">From the archive."));
    let modify = requests
        .iter()
        .find(|r| r.url.path().ends_with("/modify"))
        .unwrap();
    let added: serde_json::Value = serde_json::from_slice(&modify.body).unwrap();
    assert_eq!(
        added["addLabelIds"],
        serde_json::json!(["L:Clients/Fernhill"])
    );

    let reports = seen.lock().unwrap();
    assert!(reports.iter().any(|p| p
        .current
        .as_ref()
        .is_some_and(|c| c.subject.as_deref() == Some("Board deck"))));
    assert_eq!(reports.last().unwrap().state, ImportState::Done);
}

#[tokio::test]
async fn archived_and_unread_when_asked_and_flat_labels() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", &email("Two", "2"));
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(ids("m"))
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let opts = ImportOptions {
        labels: LabelStyle::Flat,
        top_to_inbox: false,
        mark_read: false,
    };
    let id = start(&db, account, &source, opts);
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    let requests = server.received_requests().await.unwrap();
    let imports: Vec<_> = requests
        .iter()
        .filter(|r| r.url.path().ends_with("/messages/import"))
        .collect();
    assert_eq!(
        metadata(imports[0])["labelIds"],
        serde_json::json!(["UNREAD"])
    );
    assert_eq!(
        metadata(imports[1])["labelIds"],
        serde_json::json!(["L:Fernhill", "UNREAD"])
    );
}

#[tokio::test]
async fn an_email_gmail_refuses_is_listed_and_the_rest_go_on() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!("{}{}", email("Broken", "x"), email("Fine", "y")),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
            "error": { "code": 400, "message": "Invalid message", "errors": [] }
        })))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(ids("m"))
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (1, 1));
    let skipped = import::skipped(&db.conn(), id).unwrap();
    assert_eq!(skipped.len(), 1);
    assert_eq!(skipped[0].reason, SkipReason::Refused);
    assert_eq!(skipped[0].subject.as_deref(), Some("Broken"));
    assert_eq!(skipped[0].from.as_deref(), Some("Priya Raman"));
    assert_eq!(skipped[0].mailbox, ["Inbox"]);
    assert!(skipped[0]
        .detail
        .as_deref()
        .unwrap()
        .contains("Invalid message"));
}

#[tokio::test]
async fn an_email_that_may_have_gone_in_is_looked_up_before_sending_again() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Maybe in", "maybe"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    // Gmail's servers fail mid-import: the email may or may not be in.
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let control = Arc::new(Control::default());
    let (report, seen) = collector();
    let task = tokio::spawn(run::run(
        db.clone(),
        gmail.clone(),
        id,
        control.clone(),
        report,
    ));
    // It waits to try again; the person pauses it (or the app quits).
    for _ in 0..200 {
        if seen.lock().unwrap().iter().any(|p| p.waiting) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert!(
        seen.lock().unwrap().iter().any(|p| p.waiting),
        "never waited"
    );
    control.pause();
    task.await.unwrap().unwrap();
    let paused = import::progress(&db.conn(), id).unwrap();
    assert_eq!(paused.state, ImportState::Paused);
    assert_eq!(paused.pause_reason, Some(PauseReason::Asked));

    // Gmail did get it: going on finds it by its Message-ID and doesn't
    // send it again.
    server.reset().await;
    mount_labels(&server).await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages"))
        .and(query_param("q", "rfc822msgid:maybe@x.example"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "messages": [{ "id": "found1", "threadId": "t" }]
        })))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path_regex("/messages/import$"))
        .respond_with(ids("m"))
        .expect(0)
        .mount(&server)
        .await;
    let (report, _) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    let done = import::progress(&db.conn(), id).unwrap();
    assert_eq!(done.state, ImportState::Done);
    assert_eq!(done.done, 1);
}

#[tokio::test]
async fn a_moved_export_pauses_the_import() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    std::fs::rename(&source, dir.path().join("Elsewhere.mbox")).unwrap();
    let server = MockServer::start().await;
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Paused);
    assert_eq!(progress.pause_reason, Some(PauseReason::SourceMissing));
}

#[tokio::test]
async fn stopping_ends_it_and_closing_the_report_keeps_the_record() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(ids("m"))
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    // A second import waits until this one's report is closed.
    let again = run::create(
        &db,
        &NewImport {
            account_id: account,
            source: source.to_string_lossy().into_owned(),
            mailboxes: all_paths(),
            options: options(),
        },
    );
    assert!(again.is_err());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    )
    .await
    .unwrap();
    import::dismiss(&db.conn(), id).unwrap();
    assert_eq!(import::active(&db.conn()).unwrap(), None);

    // Importing the same export again adds nothing new to Gmail.
    let id = start(&db, account, &source, options());
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "m1" })))
        .expect(1)
        .mount(&server)
        .await;
    let (report, _) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    let imports = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.url.path().ends_with("/messages/import"))
        .count();
    assert_eq!(imports, 1);
}

/// A resumable upload that takes the first piece and asks for the rest.
struct Resumable {
    total: usize,
}

impl Respond for Resumable {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let range = request
            .headers
            .get("content-range")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let end: usize = range
            .trim_start_matches("bytes ")
            .split('/')
            .next()
            .unwrap()
            .split('-')
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        if end + 1 < self.total {
            ResponseTemplate::new(308).insert_header("Range", format!("bytes=0-{end}"))
        } else {
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "id": "big1", "threadId": "t" }))
        }
    }
}

#[tokio::test]
async fn a_large_email_goes_in_pieces() {
    let dir = tempfile::tempdir().unwrap();
    let mut big = email("Site photos", "big");
    // Made-up attachment text, over one 8 MiB piece.
    let line = "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB\n";
    big.insert_str(big.len() - 1, &line.repeat(9 * 1024 * 1024 / line.len()));
    let source = export(dir.path(), &big, "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .and(query_param("uploadType", "resumable"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("Location", format!("{}/session/1", server.uri())),
        )
        .expect(1)
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    // The size Gmail is told is the email as sent (one ">From" line shorter).
    let size = {
        let found = import::export::find(&source).unwrap();
        let spans = import::mbox::scan(&found[0].file, false, |_| {}).unwrap();
        import::mbox::read(&found[0].file, spans[0].span)
            .unwrap()
            .len()
    };
    Mock::given(method("PUT"))
        .and(path("/session/1"))
        .respond_with(Resumable { total: size })
        .expect(2)
        .mount(&server)
        .await;
    let (report, seen) = collector();
    run::run(db.clone(), gmail, id, Arc::new(Control::default()), report)
        .await
        .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    let sent: Vec<u64> = seen
        .lock()
        .unwrap()
        .iter()
        .filter_map(|p| p.current.as_ref().map(|c| c.sent))
        .collect();
    assert!(sent.contains(&(8 * 1024 * 1024)), "{sent:?}");
}
