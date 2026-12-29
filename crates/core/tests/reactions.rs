//! Gmail's emoji reactions: read from the reply that carries one, and shown
//! on the email it answers.

mod common;

use common::*;
use mail_core::db::{accounts, query, store, Db};
use mail_core::gmail::parse::encode_base64url;
use mail_core::model::*;
use mail_core::sync::fetch_body;
use wiremock::matchers::path;
use wiremock::{Mock, MockServer, ResponseTemplate};

fn incoming(
    id: &str,
    from: &str,
    answers: Option<&str>,
    labels: &[&str],
) -> store::IncomingMessage {
    store::IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: labels.iter().map(|l| l.to_string()).collect(),
        internal_date: id.bytes().map(i64::from).sum(),
        snippet: String::new(),
        subject: "Lisbon".into(),
        from: Some(Address {
            name: None,
            email: from.into(),
        }),
        to: vec![],
        cc: vec![],
        bcc: vec![],
        reply_to: vec![],
        rfc822_message_id: Some(format!("<{id}@x.example>")),
        in_reply_to: answers.map(|a| format!("<{a}@x.example>")),
        references: None,
        has_attachments: false,
        list: None,
    }
}

/// Gmail's shape: the emoji's part between the plain text and the HTML.
fn reaction(id: &str, emoji: &str) -> serde_json::Value {
    let part = |mime: &str, text: &str| {
        serde_json::json!({ "mimeType": mime, "headers": [], "filename": "",
            "body": { "size": text.len(), "data": encode_base64url(text.as_bytes()) } })
    };
    serde_json::json!({ "id": id, "threadId": "t", "payload": {
        "mimeType": "multipart/alternative", "headers": [], "parts": [
            part("text/plain", "Maya reacted via Gmail"),
            part("text/vnd.google.email-reaction+json",
                 &serde_json::json!({ "emoji": emoji, "version": 1 }).to_string()),
            part("text/html", "<p>Maya reacted via Gmail</p>"),
        ]
    } })
}

/// The conversation as the reader gets it: each email's sender, with the
/// reactions on it.
fn shown(db: &Db, thread: ThreadId) -> Vec<(String, Vec<String>)> {
    let detail = query::thread_detail(&db.conn(), thread).unwrap();
    let on = |m: &MessageMeta| {
        m.reactions
            .iter()
            .map(|r| format!("{} {}", r.emoji, r.from.email))
            .collect()
    };
    detail
        .messages
        .iter()
        .map(|m| (m.from.email.clone(), on(m)))
        .collect()
}

#[tokio::test]
async fn a_reaction_shows_on_the_email_it_answers() {
    let server = MockServer::start().await;
    let db = Db::open_in_memory().unwrap();
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "me@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let inbox = &["INBOX"];
    let thread = store::IncomingThread {
        gmail_thread_id: "t".into(),
        messages: vec![
            incoming("m1", "me@x.example", None, inbox),
            incoming("m2", "maya@x.example", Some("m1"), inbox),
            // The same person's same emoji again, another person's, one whose
            // email isn't here, one in the Trash and one that isn't an emoji.
            incoming("m3", "maya@x.example", Some("m1"), inbox),
            incoming("m4", "priya@x.example", Some("m1"), inbox),
            incoming("m5", "lost@x.example", Some("gone"), inbox),
            incoming("m6", "trash@x.example", Some("m1"), &["TRASH"]),
            incoming("m7", "words@x.example", Some("m1"), inbox),
        ],
    };
    store::upsert_thread(&mut db.conn(), account, &thread).unwrap();
    let thread_id: ThreadId = db
        .conn()
        .query_row("SELECT id FROM threads", [], |r| r.get(0))
        .unwrap();
    // Until its body is read, a reaction is an ordinary email.
    assert_eq!(shown(&db, thread_id).len(), 7);

    let gmail = client(&server.uri()).0;
    for (id, emoji) in [
        ("m2", "👍"),
        ("m3", "👍"),
        ("m4", "🎉"),
        ("m5", "👍"),
        ("m6", "👍"),
        ("m7", "hello"),
    ] {
        Mock::given(path(format!("/gmail/v1/users/me/messages/{id}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(reaction(id, emoji)))
            .mount(&server)
            .await;
        let message: MessageId = db
            .conn()
            .query_row(
                "SELECT id FROM messages WHERE gmail_message_id = ?1",
                [id],
                |r| r.get(0),
            )
            .unwrap();
        fetch_body(&db, &gmail, message).await.unwrap();
        assert_eq!(
            store::is_reaction(&db.conn(), message).unwrap(),
            id != "m7",
            "{id}"
        );
    }
    let expected = [
        (
            "me@x.example",
            vec!["👍 maya@x.example", "🎉 priya@x.example"],
        ),
        ("lost@x.example", vec![]),
        ("trash@x.example", vec![]),
        ("words@x.example", vec![]),
    ]
    .map(|(from, on)| (from.to_string(), on.iter().map(|s| s.to_string()).collect()));
    assert_eq!(shown(&db, thread_id), expected);

    // A later sync of the headers doesn't lose it.
    store::upsert_thread(&mut db.conn(), account, &thread).unwrap();
    assert_eq!(shown(&db, thread_id), expected);
}
