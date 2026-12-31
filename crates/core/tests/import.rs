//! Importing an Apple Mail export into Gmail (`mail_core::import`), against
//! a stand-in for Gmail. Every email here is made up.

use crate::common;

use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::client;
use mail_core::db::{accounts, Db};
use mail_core::import::run::{self, Control, Report};
use mail_core::import::{
    self, ImportOptions, ImportProgress, ImportState, LabelStyle, NewImport, PauseReason,
    SkipReason,
};
use mail_core::model::{AccountId, ImportId};
use wiremock::matchers::{body_partial_json, method, path, path_regex, query_param};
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

/// One upload Gmail was asked to begin.
#[derive(Debug, Default)]
struct Upload {
    labels: serde_json::Value,
    total: usize,
    got: Vec<u8>,
    /// The email Gmail added, once it has every byte.
    id: Option<String>,
}

#[derive(Default)]
struct GmailState {
    base: String,
    uploads: Vec<Upload>,
    /// The Content-Range of every PUT, in order.
    ranges: Vec<String>,
    /// PUTs answered normally before `faults` apply.
    faults_after: usize,
    /// Answers for the PUTs after those: the status, and whether Gmail
    /// keeps the piece anyway (the answer is lost on the way back).
    faults: VecDeque<(u16, bool)>,
    /// Uploads Gmail no longer knows (by number, from 1).
    expired: HashSet<usize>,
    /// An email whose text holds this is refused when it's complete.
    refuse: Option<String>,
    /// An upload (by number) refused when it's complete.
    refuse_upload: Option<usize>,
    /// A label Gmail refuses to begin an upload with, once.
    refuse_label: Option<String>,
    /// How long each piece's answer is held.
    hold: Duration,
    /// A piece has reached Gmail (its answer may still be held).
    piece_seen: bool,
    /// Asking how an upload went is refused: access was taken away.
    forbidden: bool,
}

/// A stand-in for Gmail's resumable `messages.import`.
#[derive(Clone)]
struct FakeGmail(Arc<Mutex<GmailState>>);

impl FakeGmail {
    async fn mount(server: &MockServer) -> FakeGmail {
        let fake = FakeGmail(Arc::new(Mutex::new(GmailState {
            base: server.uri(),
            ..GmailState::default()
        })));
        Mock::given(method("POST"))
            .and(path("/upload/gmail/v1/users/me/messages/import"))
            .and(query_param("uploadType", "resumable"))
            .and(query_param("internalDateSource", "dateHeader"))
            .and(query_param("neverMarkSpam", "true"))
            .respond_with(fake.clone())
            .mount(server)
            .await;
        Mock::given(method("PUT"))
            .and(path_regex(r"^/session/\d+$"))
            .respond_with(fake.clone())
            .mount(server)
            .await;
        // Answers for the emails it added, below any a test mounts itself.
        Mock::given(path_regex(r"^/gmail/v1/users/me/messages/m\d+(/modify)?$"))
            .respond_with(FakeMessages(fake.clone()))
            .with_priority(10)
            .mount(server)
            .await;
        fake
    }

    fn state(&self) -> std::sync::MutexGuard<'_, GmailState> {
        self.0.lock().unwrap()
    }

    /// The emails Gmail added: their labels and text.
    fn added(&self) -> Vec<(serde_json::Value, String)> {
        self.state()
            .uploads
            .iter()
            .filter(|u| u.id.is_some())
            .map(|u| {
                (
                    u.labels.clone(),
                    String::from_utf8_lossy(&u.got).into_owned(),
                )
            })
            .collect()
    }
}

fn gmail_error(status: u16, message: &str) -> ResponseTemplate {
    ResponseTemplate::new(status).set_body_json(serde_json::json!({
        "error": { "code": status, "message": message, "errors": [] }
    }))
}

/// `messages.get` and `messages.modify` for the emails a [`FakeGmail`]
/// added; any other is not found.
struct FakeMessages(FakeGmail);

impl Respond for FakeMessages {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let id = request
            .url
            .path()
            .trim_end_matches("/modify")
            .rsplit('/')
            .next()
            .unwrap()
            .to_string();
        let known = self
            .0
            .state()
            .uploads
            .iter()
            .any(|u| u.id.as_deref() == Some(id.as_str()));
        if !known {
            return gmail_error(404, "Requested entity was not found.");
        }
        ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": id, "threadId": id }))
    }
}

impl Respond for FakeGmail {
    fn respond(&self, request: &Request) -> ResponseTemplate {
        let mut state = self.state();
        if request.method.as_str() == "POST" {
            let metadata: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
            if let Some(label) = state.refuse_label.clone() {
                if metadata["labelIds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|l| l == &serde_json::json!(label))
                {
                    state.refuse_label = None;
                    return gmail_error(400, "Invalid label");
                }
            }
            let total = request.headers["x-upload-content-length"]
                .to_str()
                .unwrap()
                .parse()
                .unwrap();
            state.uploads.push(Upload {
                labels: metadata["labelIds"].clone(),
                total,
                ..Upload::default()
            });
            let n = state.uploads.len();
            return ResponseTemplate::new(200)
                .insert_header("Location", format!("{}/session/{n}", state.base));
        }
        let n: usize = request
            .url
            .path()
            .trim_start_matches("/session/")
            .parse()
            .unwrap();
        let range = request.headers["content-range"]
            .to_str()
            .unwrap()
            .to_string();
        state.ranges.push(range.clone());
        let puts = state.ranges.len();
        if state.expired.contains(&n) {
            return ResponseTemplate::new(404);
        }
        let fault = if puts > state.faults_after {
            state.faults.pop_front()
        } else {
            None
        };
        let hold = state.hold;
        let refuse = state.refuse.clone();
        let refuse_upload = state.refuse_upload;
        let forbidden = state.forbidden;
        let upload = &mut state.uploads[n - 1];
        let answer = |upload: &Upload| match &upload.id {
            Some(id) => ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": id })),
            None if upload.got.is_empty() => ResponseTemplate::new(308),
            None => ResponseTemplate::new(308)
                .insert_header("Range", format!("bytes=0-{}", upload.got.len() - 1)),
        };
        let failed = |status: u16| match status {
            403 => ResponseTemplate::new(403).set_body_json(serde_json::json!({
                "error": { "code": 403, "message": "Rate limit exceeded",
                           "errors": [{ "reason": "userRateLimitExceeded" }] }
            })),
            _ => ResponseTemplate::new(status),
        };
        if range.starts_with("bytes */") && forbidden {
            return ResponseTemplate::new(403).set_body_json(serde_json::json!({
                "error": { "code": 403, "message": "Insufficient Permission",
                    "errors": [{ "reason": "insufficientPermissions" }] }
            }));
        }
        if range.starts_with("bytes */") {
            return match fault {
                Some((status, _)) => failed(status),
                None => answer(upload),
            };
        }
        if request
            .headers
            .get("content-type")
            .is_none_or(|t| t != "message/rfc822")
        {
            return gmail_error(400, "Media type missing");
        }
        let first: usize = range
            .trim_start_matches("bytes ")
            .split('-')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let keep = fault.is_none_or(|(_, keep)| keep);
        if keep && first == upload.got.len() {
            upload.got.extend_from_slice(&request.body);
            if upload.got.len() == upload.total {
                let text = String::from_utf8_lossy(&upload.got);
                if refuse.as_ref().is_some_and(|r| text.contains(r.as_str()))
                    || refuse_upload == Some(n)
                {
                    return gmail_error(400, "Invalid message");
                }
                upload.id = Some(format!("m{n}"));
            }
        }
        let response = match fault {
            Some((status, _)) => failed(status),
            None => answer(upload),
        };
        state.piece_seen = true;
        response.set_delay(hold)
    }
}

fn start(db: &Db, account: AccountId, source: &Path, opts: ImportOptions) -> ImportId {
    start_as(db, account, source, opts, None)
}

/// [`start`], as a test run when `test_run` is given.
fn start_as(
    db: &Db,
    account: AccountId,
    source: &Path,
    opts: ImportOptions,
    test_run: Option<Duration>,
) -> ImportId {
    run::create(
        db,
        &NewImport {
            account_id: account,
            source: source.to_string_lossy().into_owned(),
            mailboxes: all_paths(),
            options: opts,
        },
        test_run,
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
    let fake = FakeGmail::mount(&server).await;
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
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();

    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!(
        (progress.emails, progress.done, progress.skipped),
        (4, 4, 0)
    );
    assert_eq!(progress.bytes_done, progress.bytes);
    // The shared email is one email in Gmail: four imported, three there.
    assert_eq!(progress.in_gmail, 3);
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
    let added = fake.added();
    assert_eq!(added.len(), 3);
    // Inbox emails go to Gmail's Inbox, read; Clients gets its label.
    assert_eq!(added[0].0, serde_json::json!(["INBOX"]));
    assert_eq!(added[2].0, serde_json::json!(["L:Clients"]));
    // The ">From" line went to Gmail as it was written.
    assert!(added[0].1.contains("\nFrom the archive."), "{}", added[0].1);
    assert!(!added[0].1.contains(">From the archive."));
    let modify = requests
        .iter()
        .find(|r| r.url.path().ends_with("/modify"))
        .unwrap();
    let more: serde_json::Value = serde_json::from_slice(&modify.body).unwrap();
    assert_eq!(
        more["addLabelIds"],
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
    let fake = FakeGmail::mount(&server).await;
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
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let added = fake.added();
    assert_eq!(added[0].0, serde_json::json!(["UNREAD"]));
    assert_eq!(added[1].0, serde_json::json!(["L:Fernhill", "UNREAD"]));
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
    let fake = FakeGmail::mount(&server).await;
    fake.state().refuse = Some("Broken".into());
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (1, 1));
    assert_eq!(progress.bytes_done, progress.bytes);
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped.len(), 1);
    assert_eq!(skipped[0].reason, SkipReason::Refused);
    assert_eq!(skipped[0].subject.as_deref(), Some("Broken"));
    assert_eq!(skipped[0].from.as_deref(), Some("Priya Raman"));
    assert_eq!(skipped[0].mailbox, ["Inbox"]);
    // Only an email with no sender can be imported with a stand-in one.
    assert!(import::import_with_stand_in(&mut db.conn(), skipped[0].id).is_err());
    assert!(skipped[0]
        .detail
        .as_deref()
        .unwrap()
        .contains("Invalid message"));
    // Only a skipped email can be read back to save it.
    let (file, span, digest) = import::skipped_email(&db.conn(), skipped[0].id).unwrap();
    let saved = import::save_email(&file, span, &digest, dir.path()).unwrap();
    assert_eq!(saved.file_name().unwrap(), "Broken.eml");
    assert!(std::fs::read(&saved)
        .unwrap()
        .starts_with(b"From: Priya Raman"));
    // The export changed in place (same length): no headers shown, and
    // nothing saved.
    let text = std::fs::read_to_string(&file).unwrap();
    std::fs::write(&file, text.replacen("Broken", "Brokem", 1)).unwrap();
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].subject, None);
    let saves = std::fs::read_dir(dir.path()).unwrap().count();
    assert!(import::save_email(&file, span, &digest, dir.path()).is_err());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), saves);
}

/// Fails rather than hangs when a run doesn't end.
async fn within<T>(run: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(20), run)
        .await
        .expect("the import didn't end")
}

/// Runs until the import waits for Gmail, then pauses it.
async fn run_until_waiting(db: &Arc<Db>, gmail: &mail_core::gmail::GmailClient, id: ImportId) {
    let control = Arc::new(Control::default());
    let (report, seen) = collector();
    let task = tokio::spawn(run::run(
        db.clone(),
        gmail.clone(),
        id,
        control.clone(),
        report,
    ));
    for _ in 0..500 {
        if seen.lock().unwrap().iter().any(|p| p.waiting) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        seen.lock().unwrap().iter().any(|p| p.waiting),
        "never waited"
    );
    control.pause();
    within(task).await.unwrap().unwrap();
    let paused = import::progress(&db.conn(), id).unwrap();
    assert_eq!(paused.state, ImportState::Paused);
    assert_eq!(paused.pause_reason, Some(PauseReason::Asked));
}

#[tokio::test]
async fn an_upload_whose_answer_was_lost_is_asked_about_not_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Maybe in", "maybe"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // Gmail takes the email, but its answer is lost, and it's down when
    // asked how the upload went.
    fake.state().faults = VecDeque::from([(503, true), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    fake.state().faults.clear();

    // Going on asks Gmail how that upload ended: it has the email.
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let done = import::progress(&db.conn(), id).unwrap();
    assert_eq!(done.state, ImportState::Done);
    assert_eq!(done.done, 1);
    let state = fake.state();
    assert_eq!(state.uploads.len(), 1, "began a second upload");
    let pieces = state
        .ranges
        .iter()
        .filter(|r| !r.starts_with("bytes */"))
        .count();
    assert_eq!(pieces, 1, "sent the email again: {:?}", state.ranges);
}

#[tokio::test]
async fn an_expired_upload_is_sent_afresh() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Later", "later"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, false), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    {
        let mut state = fake.state();
        state.faults.clear();
        state.expired.insert(1);
    }
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.state().uploads.len(), 2);
    assert_eq!(fake.added().len(), 1);
}

#[tokio::test]
async fn a_moved_export_pauses_the_import_and_it_goes_on_once_back() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    // Moved before it was even read.
    let elsewhere = dir.path().join("Elsewhere.mbox");
    std::fs::rename(&source, &elsewhere).unwrap();
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Paused);
    assert_eq!(progress.pause_reason, Some(PauseReason::SourceMissing));

    std::fs::rename(&elsewhere, &source).unwrap();
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.emails, progress.done), (1, 1));
    assert_eq!(fake.added().len(), 1);
}

#[tokio::test]
async fn another_export_in_its_place_is_not_sent_or_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let original = format!("{}{}", email("First", "1"), email("Second", "2"));
    let source = export(dir.path(), &original, "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // The sign-in is refused twice: the import pauses after the export
    // was read.
    fake.state().faults = VecDeque::from([(401, false), (401, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.pause_reason, Some(PauseReason::SignIn));

    // Another export with the same mailboxes, the same length, takes its
    // place: its bytes aren't the ones read.
    let mbox = source.join("mbox");
    std::fs::write(&mbox, original.replace("First", "Fifth")).unwrap();
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.pause_reason, Some(PauseReason::SourceMissing));
    assert!(run::relocate(&db, id, &source.to_string_lossy()).is_err());
    assert!(fake.added().is_empty());

    std::fs::write(&mbox, &original).unwrap();
    run::relocate(&db, id, &source.to_string_lossy()).unwrap();
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 2);
}

#[tokio::test]
async fn a_stop_during_an_upload_stops_before_the_next_email() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!("{}{}", email("One", "1"), email("Two", "2")),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().hold = Duration::from_millis(300);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let control = Arc::new(Control::default());
    let (report, _) = collector();
    let task = tokio::spawn(run::run(db.clone(), gmail, id, control.clone(), report));
    for _ in 0..500 {
        if fake.state().piece_seen {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(fake.state().piece_seen, "nothing was sent");
    // Gmail has the first email; its answer is still on the way.
    assert!(control.stop());
    within(task).await.unwrap().unwrap();
    assert!(control.ended());
    assert!(!control.stop(), "an ended task still took a stop");
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Stopped);
    assert_eq!(progress.done, 1);
    assert_eq!(fake.state().uploads.len(), 1);
}

#[tokio::test]
async fn closing_the_report_keeps_the_record_and_a_second_import_adds_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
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
        None,
    );
    assert!(again.is_err());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    import::dismiss(&db.conn(), id).unwrap();
    assert_eq!(import::active(&db.conn()).unwrap(), None);

    // Importing the same export again adds nothing new to Gmail. The
    // Inbox email is only checked: the Inbox isn't given to it again, as
    // the person may have archived it since.
    let id = start(&db, account, &source, options());
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "m1" })))
        .expect(0)
        .mount(&server)
        .await;
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.state().uploads.len(), 1);
    // Only asked whether Gmail still has it.
    let requests = server.received_requests().await.unwrap();
    assert!(requests
        .iter()
        .any(|r| r.method.as_str() == "GET" && r.url.path() == "/gmail/v1/users/me/messages/m1"));
}

#[tokio::test]
async fn an_email_deleted_from_gmail_since_is_imported_again() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // Archived and read: the email gets no labels at all.
    let opts = ImportOptions {
        top_to_inbox: false,
        ..options()
    };
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, opts);
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    import::dismiss(&db.conn(), id).unwrap();
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m1"))
        .respond_with(gmail_error(404, "Requested entity was not found."))
        .expect(1)
        .mount(&server)
        .await;
    let id = start(&db, account, &source, opts);
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.added().len(), 2);
}

#[tokio::test]
async fn a_large_email_goes_in_pieces_and_a_lost_piece_is_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let mut big = email("Site photos", "big");
    // Made-up attachment text, over one 8 MiB piece.
    let line = "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFB\n";
    big.insert_str(big.len() - 1, &line.repeat(9 * 1024 * 1024 / line.len()));
    let source = export(dir.path(), &big, "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // The second piece fails on the way and never reaches Gmail.
    {
        let mut state = fake.state();
        state.faults_after = 1;
        state.faults = VecDeque::from([(503, false)]);
    }
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, seen) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    let state = fake.state();
    let total = state.uploads[0].total;
    let chunk = 8 * 1024 * 1024;
    let rest = format!("bytes {chunk}-{}/{total}", total - 1);
    assert_eq!(
        state.ranges,
        [
            format!("bytes 0-{}/{total}", chunk - 1),
            rest.clone(),
            format!("bytes */{total}"),
            rest
        ]
    );
    assert_eq!(state.uploads[0].got.len(), total);
    let sent: Vec<u64> = seen
        .lock()
        .unwrap()
        .iter()
        .filter_map(|p| p.current.as_ref().map(|c| c.sent))
        .collect();
    assert!(sent.contains(&(chunk as u64)), "{sent:?}");
}

#[tokio::test]
async fn a_label_deleted_meanwhile_is_made_again_not_blamed_on_the_email() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // Gmail refuses the label once, as it does one deleted meanwhile (the
    // account's labels don't list it).
    fake.state().refuse_label = Some("L:Clients".into());
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (1, 0));
    let made = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .filter(|r| r.method.as_str() == "POST" && r.url.path() == "/gmail/v1/users/me/labels")
        .filter(|r| {
            serde_json::from_slice::<serde_json::Value>(&r.body).unwrap()["name"] == "Clients"
        })
        .count();
    assert_eq!(made, 2);
}

#[tokio::test]
async fn a_label_made_meanwhile_is_found_and_one_gmail_refuses_pauses() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    // Another app makes "Clients" just before this import does.
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "labels": [{ "id": "INBOX", "name": "INBOX", "type": "system" }]
        })))
        .up_to_n_times(1)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "labels": [
                { "id": "INBOX", "name": "INBOX", "type": "system" },
                { "id": "Lx", "name": "Clients", "type": "user" }
            ]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/labels"))
        .and(body_partial_json(serde_json::json!({ "name": "Clients" })))
        .respond_with(gmail_error(409, "Label name exists or conflicts"))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/labels"))
        .and(body_partial_json(
            serde_json::json!({ "name": "Clients/Fernhill" }),
        ))
        .respond_with(gmail_error(400, "Invalid label name"))
        .mount(&server)
        .await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    // Clients alone first: its label is the one another app made.
    let id = run::create(
        &db,
        &NewImport {
            account_id: account,
            source: source.to_string_lossy().into_owned(),
            mailboxes: vec![vec!["Inbox".into(), "Clients".into()]],
            options: options(),
        },
        None,
    )
    .unwrap();
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(fake.added()[0].0, serde_json::json!(["Lx"]));
    import::dismiss(&db.conn(), id).unwrap();

    // Gmail won't make Fernhill's label: the import pauses and says why.
    let id = start(&db, account, &source, options());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Paused);
    assert_eq!(progress.pause_reason, Some(PauseReason::LabelRefused));
    let detail = progress.pause_detail.unwrap();
    assert!(detail.contains("Clients/Fernhill") && detail.contains("Invalid label name"));
}

#[tokio::test]
async fn an_upload_left_unknown_by_a_stopped_import_is_asked_about_by_the_next() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Maybe in", "maybe"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // Gmail takes the email, but its answer is lost and it's down after.
    fake.state().faults = VecDeque::from([(503, true), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    // Stopped and its report closed before Gmail could be asked.
    run::mark_stopped(&db, id).unwrap();
    import::dismiss(&db.conn(), id).unwrap();
    fake.state().faults.clear();

    let id = start(&db, account, &source, options());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.state().uploads.len(), 1, "began a second upload");
    assert_eq!(fake.added().len(), 1);
}

#[tokio::test]
async fn a_refusal_of_an_upload_begun_earlier_begins_a_new_one() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, false), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    // Meanwhile its label was deleted and made again: Gmail refuses the
    // upload begun with the old one.
    {
        let mut state = fake.state();
        state.faults.clear();
        state.refuse_upload = Some(1);
    }
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (1, 0));
    assert_eq!(fake.state().uploads.len(), 2);
}

#[tokio::test]
async fn a_resume_takes_back_a_stop_not_yet_recorded() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!("{}{}", email("One", "1"), email("Two", "2")),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().hold = Duration::from_millis(300);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let control = Arc::new(Control::default());
    let (report, _) = collector();
    let task = tokio::spawn(run::run(db.clone(), gmail, id, control.clone(), report));
    for _ in 0..500 {
        if fake.state().piece_seen {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(control.stop());
    assert!(control.go_on(), "the task had already ended");
    within(task).await.unwrap().unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!(progress.done, 2);
}

#[tokio::test]
async fn a_rate_limit_on_a_piece_is_waited_out_not_a_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(403, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!(fake.added().len(), 1);
}

/// An answer at the end of an upload that isn't Gmail's usual one (from a
/// proxy, say) is waited out and logged by its shape only: nothing from
/// its headers, field names or values reaches the log or the error.
#[tokio::test]
async fn an_unreadable_answer_to_an_upload_is_waited_out_and_logged_by_shape() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Odd answer", "o"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/messages/import"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("Location", format!("{}/session/1", server.uri())),
        )
        .mount(&server)
        .await;
    Mock::given(method("PUT"))
        .and(path("/session/1"))
        .respond_with(
            ResponseTemplate::new(200)
                .insert_header("Content-Encoding", "made-up-secret-b")
                .set_body_raw(
                    r#"{"made-up-secret-c":"made-up-secret-d"}"#,
                    "application/json; made-up-secret-a=1",
                ),
        )
        .mount(&server)
        .await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let lines = Arc::new(Mutex::new(Vec::<String>::new()));
    let (gmail, _) = client(&server.uri());
    let gmail = gmail.with_logger({
        let lines = lines.clone();
        Arc::new(move |line: &str| lines.lock().unwrap().push(line.to_string()))
    });
    run_until_waiting(&db, &gmail, id).await;
    let lines = lines.lock().unwrap();
    assert!(
        lines.iter().any(|l| l.contains("answer unreadable")),
        "{lines:?}"
    );
    assert!(
        lines
            .iter()
            .any(|l| l.contains("import: waiting") && l.contains("couldn't be read")),
        "{lines:?}"
    );
    assert!(!lines.iter().any(|l| l.contains("secret")), "{lines:?}");
}

/// With no labels to add (archived, read), the email found finished is
/// only checked for in Gmail: its `messages.get` answer (with `threadId`,
/// unlike the upload's) is read, and the email counts done.
#[tokio::test]
async fn an_upload_found_finished_later_with_no_labels_is_checked_and_done() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("Plain", "p"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, true), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let opts = ImportOptions {
        labels: LabelStyle::Flat,
        top_to_inbox: false,
        mark_read: true,
    };
    let id = start(&db, account, &source, opts);
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    fake.state().faults.clear();
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let done = import::progress(&db.conn(), id).unwrap();
    assert_eq!(done.state, ImportState::Done);
    assert_eq!(done.done, 1);
    let state = fake.state();
    assert_eq!(state.uploads.len(), 1, "began a second upload");
    assert_eq!(state.uploads[0].labels, serde_json::json!([]));
}

#[tokio::test]
async fn an_upload_found_finished_later_gets_its_mailboxs_label_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, true), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    fake.state().faults.clear();
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .and(body_partial_json(
            serde_json::json!({ "addLabelIds": ["L:Clients"] }),
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "m1" })))
        .expect(1)
        .mount(&server)
        .await;
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.state().uploads.len(), 1);
}

#[tokio::test]
async fn a_pause_while_gmail_cant_list_labels_ends_the_run() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(503))
        .mount(&server)
        .await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    assert!(fake.state().uploads.is_empty());
}

#[tokio::test]
async fn a_finished_upload_whose_label_gmail_refuses_is_listed_not_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    // The label exists (and is listed); Gmail just won't add it.
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "labels": [
                { "id": "INBOX", "name": "INBOX", "type": "system" },
                { "id": "L:Clients", "name": "Clients", "type": "user" }
            ]
        })))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/labels"))
        .respond_with(LabelByName)
        .mount(&server)
        .await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, true), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    fake.state().faults.clear();
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .respond_with(ResponseTemplate::new(400).set_body_json(serde_json::json!({
            "error": { "code": 400, "message": "Invalid label" }
        })))
        .mount(&server)
        .await;
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (0, 1));
    assert_eq!(fake.state().uploads.len(), 1);
}

#[tokio::test]
async fn access_taken_away_during_a_pause_asks_to_sign_in_and_keeps_the_upload() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email("One", "1"), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    fake.state().faults = VecDeque::from([(503, false), (503, false)]);
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    {
        let mut state = fake.state();
        state.faults.clear();
        state.forbidden = true;
    }
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let paused = import::progress(&db.conn(), id).unwrap();
    assert_eq!(paused.state, ImportState::Paused);
    assert_eq!(paused.pause_reason, Some(PauseReason::SignIn));
    // Signed in again: the same upload goes on.
    fake.state().forbidden = false;
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    assert_eq!(fake.state().uploads.len(), 1);
}

#[test]
fn the_preview_counts_each_mailbox_and_names_its_label_both_ways() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!("{}{}", email("Invoice", "a"), email("Receipt", "r")),
        &email("Board deck", "b"),
        &email("Site visit", "s"),
    );
    let preview = import::preview(&source).unwrap();
    assert_eq!(preview.name, "Inbox.mbox");
    let rows: Vec<_> = preview
        .mailboxes
        .iter()
        .map(|m| {
            (
                m.path.join("/"),
                m.emails,
                m.nested_label.clone(),
                m.flat_label.clone(),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("Inbox".into(), 2, None, None),
            (
                "Inbox/Clients".into(),
                1,
                Some("Clients".into()),
                Some("Clients".into())
            ),
            (
                "Inbox/Clients/Fernhill".into(),
                1,
                Some("Clients/Fernhill".into()),
                Some("Fernhill".into())
            ),
        ]
    );
}

#[tokio::test]
async fn a_test_run_sends_nothing_and_a_real_import_after_it_sends_everything() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email("One", "1"),
        &email("Two", "2"),
        &email("Three", "3"),
    );
    let server = MockServer::start().await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);

    // Nothing is mounted: any request to Gmail would fail the run.
    let id = start_as(&db, account, &source, options(), Some(Duration::ZERO));
    assert!(import::progress(&db.conn(), id).unwrap().test_run);
    // Paused at once, then resumed: it's still a test run, as it would be
    // after the app was started again without one asked for.
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    let paused = Arc::new(Control::default());
    paused.pause();
    within(run::run(db.clone(), gmail, id, paused, report))
        .await
        .unwrap();
    assert_eq!(
        import::progress(&db.conn(), id).unwrap().state,
        ImportState::Paused
    );
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert!(progress.test_run);
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!(
        (progress.emails, progress.done, progress.skipped),
        (3, 3, 0)
    );
    assert!(server.received_requests().await.unwrap().is_empty());

    // A real import of the same export afterwards sends every email: the
    // test run left nothing saying they're in Gmail already.
    import::dismiss(&db.conn(), id).unwrap();
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let id = start(&db, account, &source, options());
    assert!(!import::progress(&db.conn(), id).unwrap().test_run);
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(fake.added().len(), 3);
    assert_eq!(
        import::progress(&db.conn(), id).unwrap().state,
        ImportState::Done
    );
    // Never asked about the test run's stand-in, as an email in Gmail.
    let asked: Vec<String> = server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(|r| r.url.path().to_string())
        .collect();
    assert!(!asked.iter().any(|p| p.contains("test-run")), "{asked:?}");
}

#[tokio::test]
async fn a_long_test_run_pause_hears_pause_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email("One", "1"),
        &email("Two", "2"),
        &email("Three", "3"),
    );
    let server = MockServer::start().await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start_as(
        &db,
        account,
        &source,
        options(),
        Some(Duration::from_secs(600)),
    );
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    let control = Arc::new(Control::default());
    let task = tokio::spawn(run::run(db.clone(), gmail, id, control.clone(), report));
    tokio::time::sleep(Duration::from_millis(300)).await;
    control.pause();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("the pause wasn't heard")
        .unwrap()
        .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.state, progress.done), (ImportState::Paused, 0));
}

/// Rows of (digest, Gmail ID or upload URL).
type Entries = Vec<(Vec<u8>, String)>;

/// What the account keeps about emails in Gmail: every entry of the record
/// of imported emails and of uploads begun, in order.
fn ledger(db: &Db) -> (Entries, Entries) {
    let conn = db.conn();
    let rows = |sql: &str| -> Entries {
        let mut stmt = conn.prepare(sql).unwrap();
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    };
    (
        rows("SELECT digest, gmail_message_id FROM imported_emails ORDER BY digest"),
        rows("SELECT digest, upload_url FROM import_uploads ORDER BY digest"),
    )
}

#[tokio::test]
async fn a_test_run_leaves_what_a_real_import_recorded_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email("One", "1"),
        &email("Two", "2"),
        &email("Three", "3"),
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);

    // A real import first, then an upload begun and not yet confirmed.
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(fake.added().len(), 3);
    import::dismiss(&db.conn(), id).unwrap();
    db.conn()
        .execute(
            "INSERT INTO import_uploads (account_id, digest, upload_url)
             SELECT account_id, digest, 'https://upload.example/one'
             FROM imported_emails ORDER BY digest LIMIT 1",
            [],
        )
        .unwrap();
    let before = ledger(&db);
    assert_eq!((before.0.len(), before.1.len()), (3, 1));
    let asked = server.received_requests().await.unwrap().len();

    // A test run of the same export changes none of it and asks Gmail
    // nothing.
    let id = start_as(&db, account, &source, options(), Some(Duration::ZERO));
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.state, progress.done), (ImportState::Done, 3));
    assert_eq!(ledger(&db), before);
    assert_eq!(server.received_requests().await.unwrap().len(), asked);
}

/// An email as [`email`] makes it, with its `From` header replaced by
/// `from` (none when empty).
fn email_from(subject: &str, id: &str, from: &str) -> String {
    email(subject, id).replacen("From: Priya Raman <priya@x.example>\n", from, 1)
}

#[tokio::test]
async fn importing_again_adds_only_the_mailboxs_label() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email("Board deck", "b"), "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    // Unread when it went in.
    let opts = ImportOptions {
        mark_read: false,
        ..options()
    };
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, opts);
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(
        fake.added()[0].0,
        serde_json::json!(["L:Clients", "UNREAD"])
    );
    import::dismiss(&db.conn(), id).unwrap();

    // Read since; the same export again gives it its label, never unread.
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/m1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({ "id": "m1" })))
        .expect(1)
        .mount(&server)
        .await;
    let id = start(&db, account, &source, opts);
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    let requests = server.received_requests().await.unwrap();
    let modify = requests
        .iter()
        .find(|r| r.url.path().ends_with("/modify"))
        .unwrap();
    let body: serde_json::Value = serde_json::from_slice(&modify.body).unwrap();
    assert_eq!(body["addLabelIds"], serde_json::json!(["L:Clients"]));
    assert_eq!(fake.state().uploads.len(), 1);
}

#[tokio::test]
async fn an_email_with_no_sender_is_listed_and_imported_with_a_stand_in_when_asked() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!("{}{}", email_from("Draft", "d", ""), email("Fine", "f")),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    // Told apart before Gmail is asked: only the other email went up.
    assert_eq!(fake.state().uploads.len(), 1);
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (1, 1));
    let finished = progress.finished_at;
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].reason, SkipReason::NoSender);
    assert_eq!(skipped[0].from, None);
    assert_eq!(skipped[0].detail, None);

    let again = import::import_with_stand_in(&mut db.conn(), skipped[0].id).unwrap();
    assert_eq!(again, id);
    // Asked twice: it's no longer waiting.
    assert!(import::import_with_stand_in(&mut db.conn(), skipped[0].id).is_err());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (2, 0));
    assert_eq!(progress.bytes_done, progress.bytes);
    // The report keeps the time the import first took.
    assert_eq!(progress.finished_at, finished);
    let added = fake.added();
    assert_eq!(added.len(), 2);
    assert!(
        added[1]
            .1
            .starts_with("From: Unknown sender <unknown@invalid>\nTo: maya.chen@x.example\n"),
        "{}",
        added[1].1
    );
    assert!(import::skipped(&db, id).unwrap().is_empty());
}

#[tokio::test]
async fn an_email_with_several_senders_goes_with_the_first() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email_from(
            "Twice",
            "t",
            "From: Priya Raman <priya@x.example>\nFrom: Jordan Park <jordan@x.example>\n",
        ),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    let added = fake.added();
    assert!(
        added[0]
            .1
            .starts_with("From: Priya Raman <priya@x.example>\nTo:"),
        "{}",
        added[0].1
    );
    assert!(!added[0].1.contains("Jordan"));
}

#[tokio::test]
async fn an_empty_email_is_listed_as_empty_without_asking_gmail() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &format!(
            "From priya@x.example Mon Mar  4 09:00:00 2024\n\n{}",
            email("Fine", "f")
        ),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    // Not read through yet: the counts so far aren't the export's.
    assert!(!import::progress(&db.conn(), id).unwrap().prepared);
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(fake.state().uploads.len(), 1);
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (1, 1));
    assert!(progress.prepared);
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].reason, SkipReason::Empty);
    assert_eq!(skipped[0].detail, None);
}

#[tokio::test]
async fn a_test_run_doesnt_import_an_email_with_no_sender_anyway() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), &email_from("Draft", "d", ""), "", "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start_as(
        &db,
        account,
        &source,
        options(),
        Some(Duration::from_millis(0)),
    );
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].reason, SkipReason::NoSender);
    assert!(import::import_with_stand_in(&mut db.conn(), skipped[0].id).is_err());
    assert_eq!(import::skipped(&db, id).unwrap().len(), 1);
}

#[tokio::test]
async fn an_email_imported_with_the_stand_in_is_only_labeled_by_the_next_import() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(dir.path(), "", &email_from("Draft", "d", ""), "");
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    for _ in 0..2 {
        let (report, _) = collector();
        within(run::run(
            db.clone(),
            gmail.clone(),
            id,
            Arc::new(Control::default()),
            report,
        ))
        .await
        .unwrap();
        if let Some(s) = import::skipped(&db, id).unwrap().first() {
            import::import_with_stand_in(&mut db.conn(), s.id).unwrap();
        }
    }
    assert_eq!(fake.added().len(), 1);
    import::dismiss(&db.conn(), id).unwrap();

    // The same export again: Gmail has it, so it isn't skipped or asked
    // about again, only given its label.
    let id = start(&db, account, &source, options());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!((progress.done, progress.skipped), (1, 0));
    assert_eq!(fake.state().uploads.len(), 1);
    let requests = server.received_requests().await.unwrap();
    assert!(requests
        .iter()
        .any(|r| r.method.as_str() == "POST"
            && r.url.path() == "/gmail/v1/users/me/messages/m1/modify"));
}

#[tokio::test]
async fn an_upload_an_earlier_version_began_goes_on_with_the_bytes_it_began_with() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email_from(
            "Twice",
            "t",
            "From: Priya Raman <priya@x.example>\nFrom: Jordan Park <jordan@x.example>\n",
        ),
        "",
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    fake.state().faults = VecDeque::from([(503, false), (503, false)]);
    let (gmail, _) = client(&server.uri());
    run_until_waiting(&db, &gmail, id).await;
    fake.state().faults.clear();
    // As if an earlier version had begun the upload, with the email as
    // read (both senders in it), before the app was updated.
    let (file, offset, len, digest): (String, i64, i64, Vec<u8>) = db
        .conn()
        .query_row(
            "SELECT m.file, i.byte_start, i.byte_len, i.digest FROM import_items i
             JOIN import_mailboxes m ON m.id = i.mailbox_id",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    let read = import::mbox::read_checked(
        Path::new(&file),
        import::mbox::Span {
            offset: offset as u64,
            len: len as u64,
        },
        &digest,
    )
    .unwrap();
    let url = gmail.import_session(&["INBOX"], read.len()).await.unwrap();
    db.conn()
        .execute(
            "UPDATE import_uploads SET upload_url = ?3, shaped = 0
             WHERE account_id = ?1 AND digest = ?2",
            rusqlite::params![account, digest, url],
        )
        .unwrap();

    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    assert_eq!(import::progress(&db.conn(), id).unwrap().done, 1);
    // No new upload: the one begun went on, with the same bytes.
    assert_eq!(fake.state().uploads.len(), 2);
    let added = fake.added();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].1.as_bytes(), &read[..]);
}

#[tokio::test]
async fn import_anyway_touches_only_that_emails_mailbox() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email_from("Draft", "d", ""),
        &email("Board deck", "b"),
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail.clone(),
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].reason, SkipReason::NoSender);

    // Since then the Clients mailbox's export was moved away (and its
    // label may have been deleted in Gmail): neither matters to the one
    // email taken up again, which goes to the Inbox.
    std::fs::remove_file(source.join("Clients.mbox/mbox")).unwrap();
    let labels_asked = |requests: &[Request]| {
        requests
            .iter()
            .filter(|r| r.url.path() == "/gmail/v1/users/me/labels")
            .count()
    };
    let before = labels_asked(&server.received_requests().await.unwrap());
    import::import_with_stand_in(&mut db.conn(), skipped[0].id).unwrap();
    let (report, _) = collector();
    within(run::run(
        db.clone(),
        gmail,
        id,
        Arc::new(Control::default()),
        report,
    ))
    .await
    .unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (2, 0));
    assert_eq!(fake.added().len(), 2);
    assert_eq!(
        labels_asked(&server.received_requests().await.unwrap()),
        before
    );
}

#[tokio::test]
async fn import_anyway_can_locate_an_export_without_its_finished_mailboxes() {
    let dir = tempfile::tempdir().unwrap();
    let source = export(
        dir.path(),
        &email_from("Draft", "d", ""),
        &email("Board deck", "b"),
        "",
    );
    let server = MockServer::start().await;
    mount_labels(&server).await;
    let fake = FakeGmail::mount(&server).await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let account = add_account(&db);
    let id = start(&db, account, &source, options());
    let (gmail, _) = client(&server.uri());
    let run_once = || {
        let (report, _) = collector();
        within(run::run(
            db.clone(),
            gmail.clone(),
            id,
            Arc::new(Control::default()),
            report,
        ))
    };
    run_once().await.unwrap();
    let skipped = import::skipped(&db, id).unwrap();
    assert_eq!(skipped[0].reason, SkipReason::NoSender);

    // The Inbox's export was moved, without the finished Clients mailbox.
    let moved = dir.path().join("moved/Inbox.mbox");
    std::fs::create_dir_all(&moved).unwrap();
    std::fs::rename(source.join("mbox"), moved.join("mbox")).unwrap();
    std::fs::write(moved.join("table_of_contents"), "").unwrap();
    std::fs::remove_dir_all(&source).unwrap();
    import::import_with_stand_in(&mut db.conn(), skipped[0].id).unwrap();
    run_once().await.unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.pause_reason, Some(PauseReason::SourceMissing));

    // Locate takes it: only the mailbox with an email left must be there.
    run::relocate(&db, id, &moved.to_string_lossy()).unwrap();
    run_once().await.unwrap();
    let progress = import::progress(&db.conn(), id).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (2, 0));
    assert_eq!(fake.added().len(), 2);
}
