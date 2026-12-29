//! Gmail's emoji reactions: read from the reply that carries one, and named
//! as one on the email it answers. The reader shows it there
//! (`src/features/reader/model/reactions.ts`).

mod common;

use common::*;
use mail_core::db::{accounts, query, store, Db};
use mail_core::gmail::parse::{self, encode_base64url};
use mail_core::gmail::types::MessagePart;
use mail_core::model::*;
use mail_core::sync::fetch_body;
use std::sync::{Arc, Mutex};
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

fn part(mime: &str, text: &str) -> serde_json::Value {
    serde_json::json!({ "mimeType": mime, "headers": [], "filename": "",
        "body": { "size": text.len(), "data": encode_base64url(text.as_bytes()) } })
}

const REACTION: &str = "text/vnd.google.email-reaction+json";

fn emoji_part(emoji: &str) -> serde_json::Value {
    let json = serde_json::json!({ "emoji": emoji, "version": 1 });
    part(REACTION, &json.to_string())
}

fn multipart(mime: &str, parts: Vec<serde_json::Value>) -> serde_json::Value {
    serde_json::json!({ "mimeType": mime, "headers": [], "filename": "", "parts": parts })
}

/// Gmail's shape: the emoji's part between the plain text and the HTML.
fn reaction(emoji: &str) -> serde_json::Value {
    multipart(
        "multipart/alternative",
        vec![
            part("text/plain", "Maya reacted via Gmail"),
            emoji_part(emoji),
            part("text/html", "<p>Maya reacted via Gmail</p>"),
        ],
    )
}

/// The emoji sync would keep for this payload.
fn read(payload: serde_json::Value) -> Option<String> {
    let payload: MessagePart = serde_json::from_value(payload).unwrap();
    let html = parse::extract_body(&payload).html;
    let attachments = parse::extract_attachments(&payload, html.as_deref());
    parse::reaction(&payload, &attachments)
}

#[test]
fn a_reaction_is_the_email_or_a_part_of_it() {
    assert_eq!(read(reaction("🎉")).as_deref(), Some("🎉"));
    assert_eq!(read(emoji_part("🎉")).as_deref(), Some("🎉"));
    // One part deeper, beside an image the text shows.
    let mut image = part("image/png", "png");
    image["partId"] = "1".into();
    image["filename"] = "logo.png".into();
    image["headers"] = serde_json::json!([{ "name": "Content-ID", "value": "<logo>" }]);
    let html = part("text/html", "<img src='cid:logo'>");
    let mixed = multipart(
        "multipart/related",
        vec![
            multipart("multipart/alternative", vec![emoji_part("🎉"), html]),
            image,
        ],
    );
    assert_eq!(read(mixed).as_deref(), Some("🎉"));
}

#[test]
fn a_reaction_with_an_invitation_is_an_ordinary_email() {
    let invited = multipart(
        "multipart/mixed",
        vec![
            reaction("🎉"),
            part("text/calendar", "BEGIN:VCALENDAR\r\nEND:VCALENDAR"),
        ],
    );
    assert_eq!(read(invited), None);
}

/// A real reply must never be taken for a reaction because of what's attached
/// to it, or lose its files behind an emoji.
#[test]
fn a_reply_with_something_attached_is_an_ordinary_email() {
    let reply = |attached: serde_json::Value| {
        read(multipart(
            "multipart/mixed",
            vec![part("text/plain", "See you at noon."), attached],
        ))
    };
    let mut disposed = emoji_part("🎉");
    disposed["headers"] =
        serde_json::json!([{ "name": "Content-Disposition", "value": "Attachment; size=9" }]);
    assert_eq!(reply(disposed), None);
    let mut named = emoji_part("🎉");
    named["filename"] = "reaction.json".into();
    assert_eq!(reply(named), None);
    // Someone else's reaction, forwarded as an attached email.
    assert_eq!(
        reply(multipart("message/rfc822", vec![reaction("🎉")])),
        None
    );
    // A reaction that brings a file.
    let mut file = part("application/pdf", "%PDF");
    file["partId"] = "2".into();
    file["filename"] = "plan.pdf".into();
    let with_file = multipart("multipart/mixed", vec![reaction("🎉"), file]);
    assert_eq!(read(with_file), None);
    // Even one that's another reaction saved as a file.
    let mut saved = emoji_part("👍");
    saved["partId"] = "2".into();
    saved["filename"] = "reaction.json".into();
    let with_saved = multipart("multipart/mixed", vec![reaction("🎉"), saved]);
    assert_eq!(read(with_saved), None);
}

/// The conversation as the reader gets it: each email's sender, with the
/// emoji and whose email it goes on when it's a reaction.
fn listed(db: &Db, thread: ThreadId) -> Vec<(String, Option<String>)> {
    let messages = query::thread_detail(&db.conn(), thread).unwrap().messages;
    let on = |r: &Reaction| {
        let target = messages.iter().find(|m| m.id == r.on).unwrap();
        format!("{} {}", r.emoji, target.from.email)
    };
    messages
        .iter()
        .map(|m| (m.from.email.clone(), m.reaction.as_ref().map(on)))
        .collect()
}

#[tokio::test]
async fn a_reaction_names_the_email_it_answers_and_stays_listed() {
    let server = MockServer::start().await;
    let db = Arc::new(Db::open_in_memory().unwrap());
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
    // As the window does when told, it reads the database: another thread,
    // so a lock still held fails here rather than hanging.
    let told: Arc<Mutex<Vec<(AccountId, i64)>>> = Arc::default();
    db.on_reaction({
        let (tell, db) = (told.clone(), Arc::downgrade(&db));
        move |account| {
            let (send, saved) = std::sync::mpsc::channel();
            let db = db.upgrade().unwrap();
            std::thread::spawn(move || {
                let count = "SELECT COUNT(*) FROM messages WHERE reaction IS NOT NULL";
                let _ = send.send(db.conn().query_row(count, [], |r| r.get(0)).unwrap());
            });
            let saved = saved.recv_timeout(std::time::Duration::from_secs(5));
            let saved = saved.expect("the database was still locked");
            tell.lock().unwrap().push((account, saved));
        }
    });
    let inbox = &["INBOX"];
    let thread = store::IncomingThread {
        gmail_thread_id: "t".into(),
        messages: vec![
            incoming("m1", "me@x.example", None, inbox),
            incoming("m2", "maya@x.example", Some("m1"), inbox),
            // One whose email isn't here, one that isn't an emoji, and one
            // that answers another reaction.
            incoming("m3", "lost@x.example", Some("gone"), inbox),
            incoming("m4", "words@x.example", Some("m1"), inbox),
            incoming("m5", "priya@x.example", Some("m2"), inbox),
        ],
    };
    store::upsert_thread(&mut db.conn(), account, &thread).unwrap();
    let thread_id: ThreadId = db
        .conn()
        .query_row("SELECT id FROM threads", [], |r| r.get(0))
        .unwrap();

    let gmail = client(&server.uri()).0;
    for (id, emoji) in [("m2", "👍"), ("m3", "👍"), ("m4", "hello"), ("m5", "🎉")] {
        Mock::given(path(format!("/gmail/v1/users/me/messages/{id}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "id": id, "threadId": "t", "payload": reaction(emoji)
            })))
            .expect(1)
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
        let before = told.lock().unwrap().len();
        // The window is told once: the second read is from the cache.
        fetch_body(&db, &gmail, message).await.unwrap();
        fetch_body(&db, &gmail, message).await.unwrap();
        let found = usize::from(id != "m4");
        assert_eq!(told.lock().unwrap().len() - before, found, "{id}");
    }
    // Each was saved by the time it was told.
    assert_eq!(
        *told.lock().unwrap(),
        [(account, 1), (account, 2), (account, 3)]
    );
    let expected = [
        ("me@x.example", None),
        ("maya@x.example", Some("👍 me@x.example")),
        ("lost@x.example", None),
        ("words@x.example", None),
        ("priya@x.example", None),
    ]
    .map(|(from, on)| (from.to_string(), on.map(str::to_string)));
    assert_eq!(listed(&db, thread_id), expected);

    // A later sync of the headers doesn't lose it.
    store::upsert_thread(&mut db.conn(), account, &thread).unwrap();
    assert_eq!(listed(&db, thread_id), expected);
}
