//! Gmail's emoji reactions: read from the reply that carries one, and named
//! as one on the email it answers. The reader shows it there
//! (`src/features/reader/model/reactions.ts`).

use crate::common;

use common::*;
use mail_core::auth::tokens::MemoryStore;
use mail_core::compose::react::react;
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

/// One conversation: Maya's email to you and Jordan, from `change`d headers.
fn from_maya(db: &Db, change: impl Fn(&mut store::IncomingMessage)) -> (ThreadId, MessageId) {
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "a",
            email: "me@x.example",
            display_name: Some("Alex Rivera"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let person = |email: &str| Address {
        name: None,
        email: email.into(),
    };
    let mut email = incoming("m1", "maya@x.example", None, &["INBOX"]);
    email.to = vec![person("me@x.example"), person("jordan@x.example")];
    email.cc = vec![person("Jordan@x.example"), person("priya@x.example")];
    email.list = Some(Default::default());
    change(&mut email);
    let thread = store::IncomingThread {
        gmail_thread_id: "t".into(),
        messages: vec![email],
    };
    let thread = store::upsert_thread(&mut db.conn(), account, &thread).unwrap();
    let message = query::thread_detail(&db.conn(), thread).unwrap().messages[0].id;
    (thread, message)
}

/// Gmail's answers to a send: the conversation then has the reaction too.
async fn mount_send(server: &MockServer) {
    Mock::given(path("/upload/gmail/v1/users/me/messages/send"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            serde_json::json!({ "id": "sent1", "threadId": "t", "labelIds": ["SENT"] }),
        ))
        .mount(server)
        .await;
    let email = |id: &str, from: &str, to: &str, label: &str, extra: serde_json::Value| {
        let mut headers = vec![
            serde_json::json!({ "name": "From", "value": from }),
            serde_json::json!({ "name": "To", "value": to }),
            serde_json::json!({ "name": "Message-ID", "value": format!("<{id}@x.example>") }),
        ];
        headers.extend(extra.as_array().unwrap().clone());
        serde_json::json!({ "id": id, "threadId": "t", "labelIds": [label], "snippet": "",
            "internalDate": "1", "payload": { "mimeType": "text/plain", "headers": headers } })
    };
    Mock::given(path("/gmail/v1/users/me/messages/m1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "m1", "threadId": "t", "payload": part("text/plain", "Friday?") })))
        .with_priority(9)
        .mount(server)
        .await;
    let answers = serde_json::json!([{ "name": "In-Reply-To", "value": "<m1@x.example>" }]);
    Mock::given(path("/gmail/v1/users/me/threads/t"))
        .respond_with(ResponseTemplate::new(200).set_body_json(
            serde_json::json!({ "id": "t", "messages": [
                email("m1", "maya@x.example", "me@x.example", "INBOX", serde_json::json!([])),
                email("sent1", "me@x.example", "maya@x.example", "SENT", answers),
            ] }),
        ))
        .mount(server)
        .await;
}

/// The emails sent, as uploaded.
async fn sent(server: &MockServer) -> Vec<String> {
    let requests = server.received_requests().await.unwrap();
    requests
        .iter()
        .filter(|r| r.url.path().ends_with("/messages/send"))
        .map(|r| String::from_utf8_lossy(&r.body).into_owned())
        .collect()
}

#[tokio::test]
async fn a_reaction_goes_to_everyone_and_shows_as_one_at_once() {
    let server = MockServer::start().await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (thread, message) = from_maya(&db, |_| {});
    let gmail = client(&server.uri()).0;
    // An emoji with two spellings goes out in the one the app reads.
    react(&db, &gmail, &MemoryStore::default(), message, "\u{2764}")
        .await
        .unwrap();

    let sent = sent(&server).await;
    let [raw] = &sent[..] else {
        panic!("sent {}", sent.len())
    };
    assert!(raw.contains("\"threadId\":\"t\""), "{raw}");
    assert!(
        raw.contains("From: \"Alex Rivera\" <me@x.example>"),
        "{raw}"
    );
    assert!(raw.contains("To: <maya@x.example>"), "{raw}");
    assert!(
        raw.contains("Cc: <jordan@x.example>, <priya@x.example>"),
        "{raw}"
    );
    assert!(raw.contains("Subject: Re: Lisbon"), "{raw}");
    let json = serde_json::json!({ "emoji": "❤️", "version": 1 }).to_string();
    use base64::Engine;
    let json = base64::engine::general_purpose::STANDARD.encode(json);
    assert!(raw.replace("\r\n", "").contains(&json), "{raw}");
    assert!(raw.contains("In-Reply-To: <m1@x.example>"), "{raw}");
    let at = |part: &str| raw.find(part).unwrap_or_else(|| panic!("no {part}: {raw}"));
    assert!(at("text/plain") < at(REACTION) && at(REACTION) < at("text/html"));
    assert_eq!(
        listed(&db, thread),
        [
            ("maya@x.example".to_string(), None),
            (
                "me@x.example".to_string(),
                Some("❤️ maya@x.example".to_string())
            ),
        ]
    );
}

/// One synced before the app kept its list headers is offered, and Gmail is
/// asked before anything is sent.
#[tokio::test]
async fn an_email_that_proves_to_be_from_a_list_gets_no_reaction() {
    let server = MockServer::start().await;
    mount_send(&server).await;
    Mock::given(path("/gmail/v1/users/me/messages/m1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "m1", "threadId": "t", "payload": { "mimeType": "text/plain", "headers": [
                { "name": "List-Id", "value": "<team.x.example>" }] } })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let (thread, message) = from_maya(&db, |m| m.list = None);
    let offered = || query::thread_detail(&db.conn(), thread).unwrap().messages[0].can_react;
    assert!(offered());
    let gmail = client(&server.uri()).0;
    let refused = react(&db, &gmail, &MemoryStore::default(), message, "🎉").await;
    assert!(refused.is_err());
    assert!(!offered());
    assert!(sent(&server).await.is_empty());
}

#[test]
fn not_offered_in_spam_the_trash_or_a_draft() {
    for (labels, offered) in [
        (vec!["INBOX"], true),
        (vec![], true),
        (vec!["SPAM"], false),
        (vec!["TRASH"], false),
        (vec!["DRAFT"], false),
        (vec!["SENT", "INBOX"], false),
    ] {
        let db = Db::open_in_memory().unwrap();
        let (thread, _) = from_maya(&db, |m| {
            m.label_ids = labels.iter().map(|l| l.to_string()).collect()
        });
        let detail = query::thread_detail(&db.conn(), thread).unwrap();
        assert_eq!(detail.messages[0].can_react, offered, "{labels:?}");
    }
}

/// Gmail took it but couldn't be asked for the conversation after. It's gone,
/// so the same one, or any past the 20th, isn't sent again before a sync.
#[tokio::test]
async fn one_that_is_gone_but_not_here_yet_is_not_sent_twice() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/threads/t"))
        .respond_with(ResponseTemplate::new(404))
        .with_priority(1)
        .mount(&server)
        .await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (_, message) = from_maya(&db, |_| {});
    let gmail = client(&server.uri()).0;
    let secrets = MemoryStore::default();
    let go = |emoji: &'static str| react(&db, &gmail, &secrets, message, emoji);
    assert!(!go("👍").await.unwrap());
    assert!(!go("👍").await.unwrap());
    assert_eq!(sent(&server).await.len(), 1);
    let more = mail_core::compose::react::picker();
    for e in more[0].emojis.iter().take(19) {
        react(&db, &gmail, &secrets, message, &e.emoji)
            .await
            .unwrap();
    }
    assert_eq!(sent(&server).await.len(), 20);
    assert!(go("🎉").await.is_err());
    assert_eq!(sent(&server).await.len(), 20);
}

/// Two at once, and one more once it's in the conversation: one email.
#[tokio::test]
async fn the_same_reaction_goes_out_once() {
    let server = MockServer::start().await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (_, message) = from_maya(&db, |_| {});
    let gmail = client(&server.uri()).0;
    let secrets = MemoryStore::default();
    let go = || react(&db, &gmail, &secrets, message, "🎉");
    let (a, b) = tokio::join!(go(), go());
    assert!(a.unwrap() || b.unwrap());
    assert!(go().await.unwrap());
    assert_eq!(sent(&server).await.len(), 1);
}

/// A refused send leaves nothing behind that would stop another try.
#[tokio::test]
async fn a_reaction_that_failed_can_be_sent_again() {
    let server = MockServer::start().await;
    Mock::given(path("/upload/gmail/v1/users/me/messages/send"))
        .respond_with(ResponseTemplate::new(400))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(&server)
        .await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (_, message) = from_maya(&db, |_| {});
    let gmail = client(&server.uri()).0;
    let secrets = MemoryStore::default();
    let go = || react(&db, &gmail, &secrets, message, "🎉");
    assert!(go().await.is_err());
    assert!(go().await.unwrap());
}

/// A reaction whose body was never read looks like an email until then.
#[tokio::test]
async fn a_reaction_takes_none() {
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/messages/m1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "m1", "threadId": "t", "payload": reaction("👍") })))
        .with_priority(1)
        .mount(&server)
        .await;
    mount_send(&server).await;
    let db = Db::open_in_memory().unwrap();
    let (thread, message) = from_maya(&db, |_| {});
    let offered = || query::thread_detail(&db.conn(), thread).unwrap().messages[0].can_react;
    assert!(offered());
    let gmail = client(&server.uri()).0;
    let refused = react(&db, &gmail, &MemoryStore::default(), message, "🎉").await;
    assert!(refused.is_err());
    // The email it answers isn't here, so it's shown as one.
    assert!(!offered());
    assert!(sent(&server).await.is_empty());
}

/// The recipient couldn't tell which email a broken Message-ID means.
#[test]
fn not_offered_without_one_good_message_id() {
    for (id, offered) in [
        (Some("<m1@x.example>"), true),
        (Some(""), false),
        (Some("<>"), false),
        (Some("<no-at>"), false),
        (Some("<@x.example>"), false),
        (Some("<a@x.example> <b@x.example>"), false),
        (None, false),
    ] {
        let db = Db::open_in_memory().unwrap();
        let (thread, _) = from_maya(&db, |m| m.rfc822_message_id = id.map(str::to_string));
        let detail = query::thread_detail(&db.conn(), thread).unwrap();
        assert_eq!(detail.messages[0].can_react, offered, "{id:?}");
    }
}

/// One you sent from Gmail counts, though only its headers are here so far.
#[tokio::test]
async fn one_sent_from_elsewhere_is_not_sent_again() {
    let server = MockServer::start().await;
    mount_send(&server).await;
    Mock::given(path("/gmail/v1/users/me/messages/m2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "m2", "threadId": "t", "payload": reaction("🎉") })))
        .expect(1)
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let (thread, message) = from_maya(&db, |_| {});
    let detail = query::thread_detail(&db.conn(), thread).unwrap();
    let mut email = incoming("m1", "maya@x.example", None, &["INBOX"]);
    email.to = detail.messages[0].to.clone();
    email.list = Some(Default::default());
    let both = store::IncomingThread {
        gmail_thread_id: "t".into(),
        messages: vec![email, incoming("m2", "me@x.example", Some("m1"), &["SENT"])],
    };
    store::upsert_thread(&mut db.conn(), detail.thread.account_id, &both).unwrap();
    let gmail = client(&server.uri()).0;
    let secrets = MemoryStore::default();
    assert!(react(&db, &gmail, &secrets, message, "🎉").await.unwrap());
    assert!(sent(&server).await.is_empty());
}
