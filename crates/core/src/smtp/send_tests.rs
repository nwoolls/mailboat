//! Sending from an address with its own server, end to end through
//! `compose::send`: the stand-in mail server for SMTP, and wiremock for
//! Gmail.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

use super::test_server::{trust_on_this_thread, Behavior, TestServer};
use super::*;
use crate::auth::tokens::MemoryStore;
use crate::compose::{self, identities, OutgoingMessage};
use crate::db::accounts::{self, NewAccount};
use crate::gmail::{GmailClient, QuotaPacer, RetryPolicy, TokenSource};
use crate::model::Address;

struct Token;

#[async_trait]
impl TokenSource for Token {
    async fn access_token(&self) -> Result<String> {
        Ok("token".into())
    }
    async fn invalidate(&self) {}
}

const INSERT: &str = "/upload/gmail/v1/users/me/messages";
const SEND: &str = "/upload/gmail/v1/users/me/messages/send";

struct Setup {
    db: Db,
    secrets: MemoryStore,
    account: AccountId,
    gmail: GmailClient,
    google: MockServer,
    smtp: TestServer,
}

async fn setup(behavior: Behavior, is_default: bool) -> Setup {
    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &NewAccount {
            google_sub: "sub-maya",
            email: "maya@x.example",
            display_name: Some("Maya Chen"),
            avatar_url: None,
            oauth_client: "own",
        },
    )
    .unwrap()
    .id;
    let smtp = TestServer::start(Security::Tls, behavior).await;
    trust_on_this_thread(&smtp);
    let secrets = MemoryStore::default();
    save(
        &db,
        &secrets,
        &SmtpIdentityInput {
            id: None,
            account_id: account,
            email: "maya@studio.example".into(),
            name: Some("Maya Chen".into()),
            reply_to: Some("hello@studio.example".into()),
            host: "localhost".into(),
            port: smtp.port,
            security: Security::Tls,
            username: "maya".into(),
            password: Some("pa55word".into()),
            is_default,
        },
    )
    .unwrap();
    let google = MockServer::start().await;
    let gmail = GmailClient::with_base_url(reqwest::Client::new(), Arc::new(Token), &google.uri())
        .with_retry(RetryPolicy {
            max_retries: 2,
            base_delay: Duration::from_millis(1),
            max_delay: Duration::from_millis(5),
        })
        .with_pacer(QuotaPacer::unlimited());
    Setup {
        db,
        secrets,
        account,
        gmail,
        google,
        smtp,
    }
}

fn message(account: AccountId) -> OutgoingMessage {
    let addr = |email: &str| Address {
        name: None,
        email: email.into(),
    };
    OutgoingMessage {
        account_id: account,
        from: Address {
            name: Some("Maya Chen".into()),
            email: "maya@studio.example".into(),
        },
        to: vec![addr("jordan@y.example")],
        cc: vec![addr("priya@y.example")],
        bcc: vec![addr("secret@y.example")],
        subject: "Studio plans".into(),
        text: "See you Thursday.".into(),
        html: None,
        attachments: vec![],
        draft: None,
        forwarded: vec![],
        inline_images: vec![],
        replying_to: None,
    }
}

/// Copies waiting for Gmail.
fn kept(db: &Db) -> i64 {
    db.conn()
        .query_row("SELECT count(*) FROM smtp_sent_copies", [], |r| r.get(0))
        .unwrap()
}

async fn mount_send_never(google: &MockServer) {
    Mock::given(method("POST"))
        .and(path(SEND))
        .respond_with(ResponseTemplate::new(500))
        .expect(0)
        .mount(google)
        .await;
}

async fn inserted(google: &MockServer) -> Vec<String> {
    google
        .received_requests()
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|r| r.url.path() == INSERT)
        .map(|r| String::from_utf8_lossy(&r.body).into_owned())
        .collect()
}

#[tokio::test]
async fn sends_through_its_server_and_puts_the_copy_in_sent() {
    let s = setup(Behavior::Accept, false).await;
    mount_send_never(&s.google).await;
    Mock::given(method("POST"))
        .and(path(INSERT))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({"id": "m1", "threadId": "t1"})),
        )
        .expect(1)
        .mount(&s.google)
        .await;

    compose::send(&s.db, &s.gmail, &s.secrets, &message(s.account))
        .await
        .unwrap();

    let got = s.smtp.received().await;
    assert_eq!(
        got.recipients,
        ["jordan@y.example", "priya@y.example", "secret@y.example"]
    );
    let data = String::from_utf8_lossy(&got.data);
    assert!(!data.contains("secret@"), "{data}");
    assert!(data.contains("Reply-To: <hello@studio.example>"), "{data}");
    assert!(
        data.contains("From: \"Maya Chen\" <maya@studio.example>"),
        "{data}"
    );

    let copies = inserted(&s.google).await;
    assert_eq!(copies.len(), 1);
    assert!(
        copies[0].contains(r#""labelIds":["SENT"]"#),
        "{}",
        copies[0]
    );
    // Only the sender sees this copy: it keeps the Bcc, and the same
    // Message-ID as what the server got.
    assert!(
        copies[0].contains("Bcc: <secret@y.example>"),
        "{}",
        copies[0]
    );
    let id = data
        .lines()
        .find(|l| l.starts_with("Message-ID:"))
        .unwrap()
        .to_string();
    assert!(copies[0].contains(&id), "{id}");
}

#[tokio::test]
async fn a_copy_gmail_cant_take_is_kept_and_put_in_later() {
    let s = setup(Behavior::Accept, false).await;
    mount_send_never(&s.google).await;
    let refuse = Mock::given(method("POST"))
        .and(path(INSERT))
        .respond_with(ResponseTemplate::new(503))
        .mount_as_scoped(&s.google)
        .await;

    // Sent, though the copy failed.
    let thread = compose::send(&s.db, &s.gmail, &s.secrets, &message(s.account))
        .await
        .unwrap();
    assert_eq!(thread, None);
    assert_eq!(kept(&s.db), 1);

    // Still down: kept, one more try counted.
    let r = sent_copy::retry(&s.db, &s.gmail, s.account).await.unwrap();
    assert_eq!((r.copied, r.left), (0, 1));
    drop(refuse);

    Mock::given(method("POST"))
        .and(path(INSERT))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({"id": "m1", "threadId": "t1"})),
        )
        .mount(&s.google)
        .await;
    let r = sent_copy::retry(&s.db, &s.gmail, s.account).await.unwrap();
    assert_eq!((r.copied, r.left), (1, 0));
    assert_eq!(kept(&s.db), 0);
    assert!(inserted(&s.google)
        .await
        .last()
        .unwrap()
        .contains("Bcc: <secret@y.example>"));
}

#[tokio::test]
async fn a_send_that_may_have_gone_says_so_and_copies_nothing() {
    let s = setup(Behavior::DropAfterData, false).await;
    mount_send_never(&s.google).await;
    let e = compose::send(&s.db, &s.gmail, &s.secrets, &message(s.account))
        .await
        .unwrap_err();
    assert!(matches!(e, CoreError::MaybeSent(_)), "{e}");
    assert!(inserted(&s.google).await.is_empty());
    assert_eq!(kept(&s.db), 0);
}

#[tokio::test]
async fn a_refused_send_copies_nothing() {
    let s = setup(Behavior::RejectPassword, false).await;
    mount_send_never(&s.google).await;
    let e = compose::send(&s.db, &s.gmail, &s.secrets, &message(s.account))
        .await
        .unwrap_err();
    assert!(e.to_string().contains("Nothing was sent"), "{e}");
    assert!(inserted(&s.google).await.is_empty());
}

#[tokio::test]
async fn the_address_is_in_the_from_list_and_can_be_its_accounts_default() {
    let s = setup(Behavior::Accept, true).await;
    let list = identities::list(&s.db.conn()).unwrap();
    let summary: Vec<(&str, bool, bool)> = list
        .iter()
        .map(|i| (i.email.as_str(), i.is_default, i.smtp))
        .collect();
    assert_eq!(
        summary,
        [
            ("maya@studio.example", true, true),
            ("maya@x.example", false, false)
        ]
    );
    assert!(identities::owns(&s.db.conn(), s.account, "MAYA@studio.example").unwrap());
}
