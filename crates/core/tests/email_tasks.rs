//! Tasks made from emails (`mail_core::email_tasks`) and Todoist
//! (`mail_core::todoist`), against a stand-in Todoist.

use crate::common;

use std::sync::Arc;

use common::*;
use mail_core::auth::tokens::{MemoryStore, SecretStore};
use mail_core::db::{accounts, query, store, Db};
use mail_core::email_tasks::{self, NewEmailTask, Target};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::settings::TaskApp;
use mail_core::todoist::{Endpoints, Todoist, REFRESH_TOKEN_KEY};
use mail_core::CoreError;
use serde_json::json;
use wiremock::matchers::{body_json, body_string_contains, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

struct Setup {
    db: Db,
    server: MockServer,
    secrets: Arc<MemoryStore>,
    todoist: Todoist,
    message: MessageId,
}

fn add_email(db: &Db, sub: &str) -> MessageId {
    let account = accounts::upsert(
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
    .id;
    let thread: Thread = serde_json::from_value(fixture_json("thread_t1.json")).unwrap();
    let id =
        store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&thread)).unwrap();
    query::thread_detail(&db.conn(), id).unwrap().messages[0].id
}

async fn setup() -> Setup {
    let db = Db::open_in_memory().unwrap();
    let message = add_email(&db, "maya");
    let server = MockServer::start().await;
    let secrets = Arc::new(MemoryStore::default());
    secrets.set(REFRESH_TOKEN_KEY, "r1").unwrap();
    let todoist = Todoist::with_endpoints(
        reqwest::Client::new(),
        secrets.clone(),
        Endpoints {
            authorize: format!("{}/authorize", server.uri()),
            token: format!("{}/token", server.uri()),
            tasks: format!("{}/tasks", server.uri()),
        },
    );
    Setup {
        db,
        server,
        secrets,
        todoist,
        message,
    }
}

fn task(message: MessageId) -> NewEmailTask {
    NewEmailTask {
        message_id: message,
        title: " Send the plan ".into(),
        due: Some("2026-12-31".into()),
        notes: "To Priya.".into(),
        link: true,
    }
}

/// Todoist giving `access` and `next` for the refresh token `used`.
fn refresh(used: &str, access: &str, next: &str) -> Mock {
    Mock::given(method("POST"))
        .and(path("/token"))
        .and(body_string_contains("grant_type=refresh_token"))
        .and(body_string_contains(format!("refresh_token={used}")))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": access, "refresh_token": next, "expires_in": 3600
        })))
        .expect(1)
}

fn tasks() -> wiremock::MockBuilder {
    Mock::given(method("POST")).and(path("/tasks"))
}

impl Setup {
    async fn send(&self) -> mail_core::Result<EmailTaskId> {
        let added =
            email_tasks::add(&self.db.conn(), TaskApp::Todoist, &task(self.message), None).unwrap();
        email_tasks::send(&self.db, Target::Todoist(&self.todoist), added.id).await?;
        Ok(added.id)
    }

    fn saved_token(&self) -> Option<String> {
        self.secrets.get(REFRESH_TOKEN_KEY).unwrap()
    }

    fn refused(&self) -> Vec<email_tasks::RefusedEmailTask> {
        email_tasks::unsent(&self.db.conn()).unwrap().refused
    }

    fn shown(&self) -> Vec<email_tasks::EmailTask> {
        email_tasks::for_message(&self.db.conn(), self.message).unwrap()
    }
}

#[tokio::test]
async fn a_task_goes_to_the_inbox_with_its_link_and_the_email_shows_it() {
    let s = setup().await;
    let gmail_id = store::message_gmail_ref(&s.db.conn(), s.message).unwrap().1;
    refresh("r1", "a1", "r2").mount(&s.server).await;
    tasks()
        .and(header("Authorization", "Bearer a1"))
        // No project: Todoist's Inbox.
        .and(body_json(json!({
            "content": "Send the plan",
            "description": format!(
                "To Priya.\n\nhttps://mail.google.com/mail/u/?authuser=maya%40x%2Eexample#all/{gmail_id}"
            ),
            "due_date": "2026-12-31",
        })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": "6X7rM8997g3RQmvh" })))
        .expect(1)
        .mount(&s.server)
        .await;

    let added = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    assert!(!s.shown()[0].can_open, "still waiting out its Undo");
    email_tasks::send(&s.db, Target::Todoist(&s.todoist), added.id)
        .await
        .unwrap();

    let shown = s.shown();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].title, "Send the plan");
    assert!(shown[0].can_open);
    assert_eq!(
        email_tasks::url(&s.db.conn(), added.id).unwrap(),
        "https://app.todoist.com/app/task/6X7rM8997g3RQmvh"
    );
    // The new refresh token replaced the used one, and the notes are gone.
    assert_eq!(s.saved_token().as_deref(), Some("r2"));
    let notes: String =
        s.db.conn()
            .query_row("SELECT notes FROM email_tasks", [], |r| r.get(0))
            .unwrap();
    assert_eq!(notes, "");
    let left = email_tasks::unsent(&s.db.conn()).unwrap();
    assert!(left.waiting.is_empty() && left.refused.is_empty());
}

#[tokio::test]
async fn a_task_without_link_or_date_sends_neither() {
    let s = setup().await;
    refresh("r1", "a1", "r2").mount(&s.server).await;
    tasks()
        .and(body_json(json!({ "content": "Call", "description": "" })))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": "1" })))
        .expect(1)
        .mount(&s.server)
        .await;
    let bare = NewEmailTask {
        message_id: s.message,
        title: "Call".into(),
        due: None,
        notes: "".into(),
        link: false,
    };
    let added = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &bare, None).unwrap();
    email_tasks::send(&s.db, Target::Todoist(&s.todoist), added.id)
        .await
        .unwrap();
}

/// Todoist signs the person out everywhere when a used refresh token comes
/// back, so two tasks at once must share one refresh.
#[tokio::test]
async fn tasks_sent_together_refresh_once() {
    let s = setup().await;
    refresh("r1", "a1", "r2").mount(&s.server).await;
    tasks()
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": "1" })))
        .expect(3)
        .mount(&s.server)
        .await;
    let (a, b, c) = tokio::join!(s.send(), s.send(), s.send());
    a.unwrap();
    b.unwrap();
    c.unwrap();
}

#[tokio::test]
async fn a_token_ended_early_is_replaced_once() {
    let s = setup().await;
    refresh("r1", "a1", "r2").mount(&s.server).await;
    refresh("r2", "a2", "r3").mount(&s.server).await;
    tasks()
        .and(header("Authorization", "Bearer a1"))
        .respond_with(ResponseTemplate::new(401))
        .expect(1)
        .mount(&s.server)
        .await;
    tasks()
        .and(header("Authorization", "Bearer a2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": "1" })))
        .expect(1)
        .mount(&s.server)
        .await;
    s.send().await.unwrap();
    assert_eq!(s.saved_token().as_deref(), Some("r3"));
}

#[tokio::test]
async fn a_sign_in_todoist_ended_is_forgotten_and_says_to_connect_again() {
    let s = setup().await;
    Mock::given(path("/token"))
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({ "error": "invalid_grant" })))
        .mount(&s.server)
        .await;
    let error = s.send().await.unwrap_err();
    assert_eq!(error.kind(), "task_app_signed_out");
    assert_eq!(s.saved_token(), None);
    assert!(s.shown().is_empty(), "not added, so not shown");
}

/// Todoist answers so when it can't read the app's file on its website.
#[tokio::test]
async fn a_refusal_that_isnt_about_the_sign_in_keeps_it() {
    let s = setup().await;
    Mock::given(path("/token"))
        .respond_with(
            ResponseTemplate::new(400).set_body_json(json!({ "error": "invalid_client" })),
        )
        .mount(&s.server)
        .await;
    assert_eq!(s.send().await.unwrap_err().kind(), "task_app");
    assert_eq!(s.saved_token().as_deref(), Some("r1"));
}

#[tokio::test]
async fn an_error_of_todoists_own_may_have_added_the_task_and_isnt_retried() {
    let s = setup().await;
    refresh("r1", "a1", "r2").mount(&s.server).await;
    tasks()
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&s.server)
        .await;
    assert!(matches!(
        s.send().await.unwrap_err(),
        CoreError::MaybeSent(_)
    ));
    // Kept until the person deals with it, however often the window asks.
    assert!(s.shown().is_empty());
    for _ in 0..2 {
        let left = s.refused();
        assert_eq!(left.len(), 1);
        assert!(left[0].error.contains("may have been added"));
        assert_eq!(left[0].task.notes, "To Priya.");
    }
    // Sent again from its form, it's one task, not two.
    let id = s.refused()[0].id;
    let again =
        email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), Some(id)).unwrap();
    assert!(s.refused().is_empty());
    assert_eq!(s.shown().len(), 1);
    // Closing a form forgets only a refused task.
    email_tasks::forget(&s.db.conn(), again.id).unwrap();
    assert_eq!(s.shown().len(), 1);
}

/// The answer to a refresh can break off halfway, with the token used up.
#[tokio::test]
async fn a_refresh_whose_answer_breaks_off_is_asked_again() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let s = setup().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let token = r#"{"access_token":"a1","refresh_token":"r2","expires_in":3600}"#;
        for body in [&token[..20], token] {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = stream.read(&mut [0u8; 4096]).await.unwrap();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                token.len()
            );
            stream.write_all(head.as_bytes()).await.unwrap();
            stream.write_all(body.as_bytes()).await.unwrap();
        }
    });
    tasks()
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "id": "1" })))
        .expect(1)
        .mount(&s.server)
        .await;
    let todoist = Todoist::with_endpoints(
        reqwest::Client::new(),
        s.secrets.clone(),
        Endpoints {
            authorize: String::new(),
            token: base,
            tasks: format!("{}/tasks", s.server.uri()),
        },
    );
    todoist.add("Call", "", None).await.unwrap();
    assert_eq!(s.saved_token().as_deref(), Some("r2"));
}

#[tokio::test]
async fn offline_says_so_and_keeps_the_sign_in() {
    let s = setup().await;
    let nowhere = Todoist::with_endpoints(
        reqwest::Client::new(),
        s.secrets.clone(),
        Endpoints {
            authorize: String::new(),
            // Nothing listens there.
            token: "http://127.0.0.1:1/token".into(),
            tasks: "http://127.0.0.1:1/tasks".into(),
        },
    );
    let added = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    let error = email_tasks::send(&s.db, Target::Todoist(&nowhere), added.id)
        .await
        .unwrap_err();
    assert_eq!(error.kind(), "task_app");
    assert_eq!(s.saved_token().as_deref(), Some("r1"));
}

#[tokio::test]
async fn undo_works_until_the_task_is_sent() {
    let s = setup().await;
    let added = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    assert!(email_tasks::undo(&s.db.conn(), added.id).unwrap());
    // Undone: sending it does nothing (no request is expected).
    let error = email_tasks::send(&s.db, Target::Demo, added.id)
        .await
        .unwrap_err();
    assert_eq!(error.kind(), "not_found");

    let sent = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    email_tasks::send(&s.db, Target::Demo, sent.id)
        .await
        .unwrap();
    assert!(!email_tasks::undo(&s.db.conn(), sent.id).unwrap());
    assert_eq!(s.shown().len(), 1);
}

#[tokio::test]
async fn a_task_the_app_quit_on_is_found_at_the_next_start() {
    let s = setup().await;
    let waiting = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    let cut_off = email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    s.db.conn()
        .execute(
            "UPDATE email_tasks SET state = 'sending' WHERE id = ?1",
            [cut_off.id],
        )
        .unwrap();
    // A window that reloads while one is on its way leaves it alone.
    let unsent = email_tasks::unsent(&s.db.conn()).unwrap();
    assert_eq!(unsent.waiting, [waiting.id]);
    assert!(unsent.refused.is_empty());
    // The app starting again means it was cut off.
    email_tasks::settle_cut_off(&s.db.conn()).unwrap();
    let unsent = email_tasks::unsent(&s.db.conn()).unwrap();
    assert_eq!(unsent.waiting, [waiting.id]);
    assert_eq!(unsent.refused.len(), 1);
    assert_eq!(unsent.refused[0].id, cut_off.id);
    assert_eq!(unsent.refused[0].task.notes, "To Priya.");
    // One that may have arrived is never sent again.
    assert!(email_tasks::send(&s.db, Target::Demo, cut_off.id)
        .await
        .is_err());
}

#[tokio::test]
async fn tasks_stay_with_their_own_account_and_outlive_the_cached_mail() {
    let s = setup().await;
    // The same Gmail IDs in a second account.
    let other = add_email(&s.db, "jordan");
    email_tasks::add(&s.db.conn(), TaskApp::Todoist, &task(s.message), None).unwrap();
    assert!(email_tasks::for_message(&s.db.conn(), other)
        .unwrap()
        .is_empty());

    let account = store::message_gmail_ref(&s.db.conn(), s.message).unwrap().0;
    store::clear_mail(&mut s.db.conn(), account).unwrap();
    let again = add_email(&s.db, "maya");
    assert_eq!(
        email_tasks::for_message(&s.db.conn(), again).unwrap().len(),
        1
    );
    accounts::remove(&s.db.conn(), account).unwrap();
    let left: i64 =
        s.db.conn()
            .query_row("SELECT COUNT(*) FROM email_tasks", [], |r| r.get(0))
            .unwrap();
    assert_eq!(left, 0);
}

#[test]
fn a_task_needs_a_title_and_a_real_date() {
    let db = Db::open_in_memory().unwrap();
    let message = add_email(&db, "maya");
    let add = |change: fn(&mut NewEmailTask)| {
        let mut t = task(message);
        change(&mut t);
        email_tasks::add(&db.conn(), TaskApp::Todoist, &t, None).map_err(|e| e.kind())
    };
    assert_eq!(add(|t| t.title = "  ".into()).unwrap_err(), "invalid");
    assert_eq!(add(|t| t.title = "x".repeat(501)).unwrap_err(), "invalid");
    assert_eq!(
        add(|t| t.due = Some("2026-02-30".into())).unwrap_err(),
        "invalid"
    );
    // The link counts too: it's sent at the end of the notes.
    assert_eq!(
        add(|t| t.notes = "x".repeat(16_000)).unwrap_err(),
        "invalid"
    );
    assert!(add(|t| {
        t.notes = "x".repeat(16_000);
        t.link = false;
    })
    .is_ok());
    assert!(add(|_| ()).is_ok());
}

/// The browser's part of the sign-in, played by the test.
#[tokio::test]
async fn connecting_signs_in_with_pkce_and_saves_the_refresh_token() {
    let s = setup().await;
    s.secrets.delete(REFRESH_TOKEN_KEY).unwrap();
    Mock::given(method("POST"))
        .and(path("/token"))
        .and(body_string_contains("grant_type=authorization_code"))
        .and(body_string_contains("code=c1"))
        .and(body_string_contains("code_verifier="))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "access_token": "a1", "refresh_token": "r1", "expires_in": 3600
        })))
        .expect(1)
        .mount(&s.server)
        .await;
    let open = |answer: &'static str| {
        move |page: &str| {
            let page = url::Url::parse(page).unwrap();
            let q: std::collections::HashMap<_, _> = page.query_pairs().into_owned().collect();
            assert_eq!(q["scope"], "task:add");
            assert_eq!(q["code_challenge_method"], "S256");
            assert!(q["redirect_uri"].ends_with("/callback"));
            let back = format!("{}?state={}&{answer}", q["redirect_uri"], q["state"]);
            tokio::spawn(reqwest::get(back));
            Ok(())
        }
    };
    let refused = s
        .todoist
        .connect(open("error=access_denied"), std::future::pending())
        .await;
    assert!(matches!(refused, Err(CoreError::Cancelled)));
    assert_eq!(s.saved_token(), None);

    s.todoist
        .connect(open("code=c1"), std::future::pending())
        .await
        .unwrap();
    assert_eq!(s.saved_token().as_deref(), Some("r1"));
    s.todoist.disconnect().await.unwrap();
    assert_eq!(s.saved_token(), None);
}
