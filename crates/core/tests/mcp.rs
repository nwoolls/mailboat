//! The MCP server through a real MCP client (as Claude Desktop would
//! connect): only shared accounts, never Spam or Trash, drafts, labels and
//! archiving only where allowed, two accounts with colliding Gmail IDs kept apart, and every
//! request logged without content.

mod common;

use std::sync::{Arc, Mutex};

use common::client;
use mail_core::db::store::{self, IncomingLabel, IncomingMessage, IncomingThread, StoredBody};
use mail_core::db::{accounts, Db};
use mail_core::gmail::GmailClient;
use mail_core::mcp::{log, Host, MailServer};
use mail_core::model::*;
use mail_core::settings::{self, McpSettings};
use mail_core::CoreError;
use rmcp::model::{
    CallToolRequestParams, CallToolResult, ClientCapabilities, ClientConfig, Implementation,
};
use rmcp::service::RunningService;
use rmcp::{RoleClient, ServiceExt};
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

struct FakeHost {
    gmail_uri: Option<String>,
    changed: Mutex<Vec<AccountId>>,
}

impl Host for FakeHost {
    fn gmail(&self, _account: AccountId) -> mail_core::error::Result<GmailClient> {
        match &self.gmail_uri {
            Some(uri) => Ok(client(uri).0),
            None => Err(CoreError::Other("offline".into())),
        }
    }

    fn draft_saved(&self, account: AccountId, _other_mail_changed: bool) {
        self.changed.lock().unwrap().push(account);
    }

    fn mail_changed(&self, account: AccountId) {
        self.changed.lock().unwrap().push(account);
    }
}

fn add_account(db: &Db, sub: &str, email: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email,
            display_name: Some("Me"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

fn system(id: &str) -> IncomingLabel {
    IncomingLabel {
        gmail_label_id: id.into(),
        name: id.into(),
        kind: LabelKind::System,
        color_bg: None,
        color_fg: None,
        list_visibility: "labelShow".into(),
        message_visibility: "show".into(),
    }
}

/// One email in its own thread, with its body cached.
fn add_thread(
    db: &Db,
    account: AccountId,
    gmail_id: &str,
    subject: &str,
    body: &str,
    labels: &[&str],
) -> ThreadId {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: gmail_id.into(),
            messages: vec![IncomingMessage {
                gmail_message_id: gmail_id.into(),
                label_ids: labels.iter().map(|l| l.to_string()).collect(),
                internal_date: 1_000,
                snippet: body.chars().take(40).collect(),
                subject: subject.into(),
                from: Some(Address {
                    name: Some("Sam".into()),
                    email: "sam@example.com".into(),
                }),
                to: vec![Address {
                    name: None,
                    email: "me@example.com".into(),
                }],
                ..Default::default()
            }],
        },
    )
    .unwrap();
    let (thread, message): (ThreadId, MessageId) = db
        .conn()
        .query_row(
            "SELECT t.id, m.id FROM threads t JOIN messages m ON m.thread_id = t.id
             WHERE t.account_id = ?1 AND t.gmail_thread_id = ?2",
            rusqlite::params![account, gmail_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    store::set_body(
        &mut db.conn(),
        message,
        &StoredBody {
            html: None,
            text: Some(body.into()),
        },
        &[],
    )
    .unwrap();
    thread
}

fn share(db: &Db, read: &[AccountId], drafts: &[AccountId]) {
    let conn = db.conn();
    let mut s = settings::load(&conn).unwrap();
    s.mcp = McpSettings {
        read: read.to_vec(),
        drafts: drafts.to_vec(),
        ..McpSettings::default()
    };
    settings::save(&conn, &s).unwrap();
}

fn share_all(db: &Db, mcp: McpSettings) {
    let conn = db.conn();
    let mut s = settings::load(&conn).unwrap();
    s.mcp = mcp;
    settings::save(&conn, &s).unwrap();
}

fn user_label(id: &str, name: &str) -> IncomingLabel {
    IncomingLabel {
        kind: LabelKind::User,
        name: name.into(),
        ..system(id)
    }
}

/// The method and path of every request Gmail got.
async fn requests(server: &MockServer) -> Vec<String> {
    server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r.method, r.url.path()))
        .collect()
}

async fn connect(db: Arc<Db>, host: Arc<FakeHost>) -> RunningService<RoleClient, ClientConfig> {
    let (server_side, client_side) = tokio::io::duplex(1 << 16);
    tokio::spawn(async move {
        if let Ok(running) = MailServer::new(db, host).serve(server_side).await {
            let _ = running.waiting().await;
        }
    });
    ClientConfig::new(
        ClientCapabilities::default(),
        Implementation::new("test-client", "1"),
    )
    .serve(client_side)
    .await
    .unwrap()
}

async fn call(
    c: &RunningService<RoleClient, ClientConfig>,
    tool: &'static str,
    args: Value,
) -> CallToolResult {
    let Value::Object(args) = args else {
        panic!("arguments must be an object")
    };
    c.call_tool(CallToolRequestParams::new(tool).with_arguments(args))
        .await
        .unwrap()
}

fn text(r: &CallToolResult) -> String {
    r.content
        .iter()
        .filter_map(|c| c.as_text().map(|t| t.text.clone()))
        .collect()
}

fn ok(r: &CallToolResult) -> Value {
    assert_ne!(r.is_error, Some(true), "{}", text(r));
    r.structured_content.clone().expect("structured answer")
}

struct Mail {
    db: Arc<Db>,
    a: AccountId,
    b: AccountId,
    a_thread: ThreadId,
    b_thread: ThreadId,
    a_spam: ThreadId,
}

/// Two accounts whose thread and message IDs collide ("t1"), plus a Spam
/// thread in A.
fn mail() -> Mail {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let b = add_account(&db, "sub-b", "me@work.example");
    for account in [a, b] {
        store::sync_labels(
            &mut db.conn(),
            account,
            &[system("INBOX"), system("SPAM"), system("TRASH")],
        )
        .unwrap();
    }
    let a_thread = add_thread(
        &db,
        a,
        "t1",
        "Lunch plans",
        "Lunch on Friday at noon?",
        &["INBOX"],
    );
    let b_thread = add_thread(
        &db,
        b,
        "t1",
        "Quarterly budget",
        "Budget numbers attached for lunch review",
        &["INBOX"],
    );
    let a_spam = add_thread(
        &db,
        a,
        "t2",
        "You won lunch",
        "Claim your free lunch",
        &["SPAM"],
    );
    Mail {
        db,
        a,
        b,
        a_thread,
        b_thread,
        a_spam,
    }
}

fn host(uri: Option<String>) -> Arc<FakeHost> {
    Arc::new(FakeHost {
        gmail_uri: uri,
        changed: Mutex::new(Vec::new()),
    })
}

/// The tools AI apps can call, as the server registers them: reading,
/// saving drafts, labeling and archiving, and nothing that sends. The
/// privacy policy says AI apps can never send.
#[test]
fn the_tools_are_reading_and_drafts_only() {
    let mut names: Vec<String> = MailServer::tools()
        .into_iter()
        .map(|t| t.name.to_string())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "archive_conversation",
            "create_draft",
            "label_conversation",
            "list_accounts",
            "list_conversations",
            "list_labels",
            "read_conversation",
            "search_mail",
        ]
    );
}

#[tokio::test]
async fn nothing_is_shared_until_an_account_is_turned_on() {
    let m = mail();
    let c = connect(m.db.clone(), host(None)).await;
    let r = call(&c, "search_mail", json!({ "query": "lunch" })).await;
    assert_eq!(r.is_error, Some(true));
    assert!(text(&r).contains("No accounts are shared"), "{}", text(&r));
}

#[tokio::test]
async fn only_shared_accounts_and_never_spam() {
    let m = mail();
    share(&m.db, &[m.a], &[]);
    let c = connect(m.db.clone(), host(None)).await;

    // "lunch" is in all three; only A's non-spam conversation comes back.
    let found = ok(&call(&c, "search_mail", json!({ "query": "lunch" })).await);
    let ids: Vec<i64> = found["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["conversation_id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, [m.a_thread.0]);
    assert_eq!(found["conversations"][0]["account"], "me@gmail.com");

    let inbox = ok(&call(&c, "list_conversations", json!({})).await);
    assert_eq!(inbox["conversations"].as_array().unwrap().len(), 1);

    let read = ok(&call(
        &c,
        "read_conversation",
        json!({ "conversation_id": m.a_thread.0 }),
    )
    .await);
    assert_eq!(read["subject"], "Lunch plans");
    assert_eq!(read["emails"][0]["text"], "Lunch on Friday at noon?");
    assert_eq!(read["emails"][0]["from"], "Sam <sam@example.com>");

    // B's thread (same Gmail ID "t1") and A's Spam can't be read, and say
    // nothing about themselves.
    for hidden in [m.b_thread, m.a_spam] {
        let r = call(
            &c,
            "read_conversation",
            json!({ "conversation_id": hidden.0 }),
        )
        .await;
        assert_eq!(r.is_error, Some(true));
        assert!(text(&r).contains("no conversation"), "{}", text(&r));
    }
    let r = call(
        &c,
        "search_mail",
        json!({ "query": "lunch", "account": "me@work.example" }),
    )
    .await;
    assert!(text(&r).contains("isn't shared"), "{}", text(&r));

    // Turning B on takes effect on the next request.
    share(&m.db, &[m.a, m.b], &[]);
    let found = ok(&call(&c, "search_mail", json!({ "query": "lunch" })).await);
    assert_eq!(found["conversations"].as_array().unwrap().len(), 2);
    let _ = m.b;
}

/// A new email may be saved before anyone is chosen to send it to, as in
/// Gmail (owner report, 2026-10-25); the user adds them in the app. It's
/// signed with the From address's Gmail signature.
#[tokio::test]
async fn a_new_draft_needs_no_recipient_yet() {
    let server = MockServer::start().await;
    let draft = json!({ "id": "d2", "message": { "id": "dm2", "threadId": "t9" } });
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/drafts"))
        .respond_with(ResponseTemplate::new(200).set_body_json(draft))
        .mount(&server)
        .await;
    let m = mail();
    share(&m.db, &[m.a], &[m.a]);
    // The account's address has a signature in Gmail.
    mail_core::compose::identities::store(
        &mut m.db.conn(),
        m.a,
        &[serde_json::from_value(json!({
            "sendAsEmail": "me@gmail.com",
            "signature": "<div>Jordan Lee</div><br><br>",
            "isPrimary": true,
            "isDefault": true
        }))
        .unwrap()],
    )
    .unwrap();
    let c = connect(m.db.clone(), host(Some(server.uri()))).await;
    let saved = ok(&call(
        &c,
        "create_draft",
        json!({ "subject": "Ideas", "body": "Notes" }),
    )
    .await);
    assert_eq!(saved["to"], json!([]));
    assert_eq!(saved["account"], "me@gmail.com");

    // Signed as a draft written in the app is (owner, 2026-10-25).
    let requests = server.received_requests().await.unwrap();
    let raw = String::from_utf8_lossy(&requests[0].body).to_string();
    assert!(raw.contains("gmail_signature"), "{raw}");
    assert!(raw.contains("Jordan Lee"), "{raw}");
}

#[tokio::test]
async fn drafts_only_where_allowed_and_never_sent() {
    let server = MockServer::start().await;
    let draft = json!({ "id": "d1", "message": { "id": "dm", "threadId": "t1" } });
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/drafts"))
        .respond_with(ResponseTemplate::new(200).set_body_json(draft))
        .mount(&server)
        .await;
    let m = mail();
    share(&m.db, &[m.a], &[]);
    let h = host(Some(server.uri()));
    let c = connect(m.db.clone(), h.clone()).await;

    // Not listed, and refused, until drafts are allowed.
    let tools = c.list_all_tools().await.unwrap();
    assert!(!tools.iter().any(|t| t.name == "create_draft"));
    let args = json!({ "reply_to_conversation_id": m.a_thread.0, "body": "Friday works!" });
    let r = call(&c, "create_draft", args.clone()).await;
    assert!(text(&r).contains("aren't allowed"), "{}", text(&r));

    share(&m.db, &[m.a], &[m.a]);
    let tools = c.list_all_tools().await.unwrap();
    assert!(tools.iter().any(|t| t.name == "create_draft"));
    let saved = ok(&call(&c, "create_draft", args).await);
    assert_eq!(saved["subject"], "Re: Lunch plans");
    assert_eq!(saved["to"][0], "Sam <sam@example.com>");
    assert_eq!(*h.changed.lock().unwrap(), [m.a]);

    // A draft, not a send: one draft created, then the conversation
    // refreshed (so it shows in the app), and nothing else.
    let requests = server.received_requests().await.unwrap();
    let made: Vec<String> = requests
        .iter()
        .map(|r| format!("{} {}", r.method, r.url.path()))
        .collect();
    assert_eq!(
        made,
        [
            "POST /upload/gmail/v1/users/me/drafts",
            "GET /gmail/v1/users/me/threads/t1"
        ]
    );
}

#[tokio::test]
async fn every_request_is_logged_without_content() {
    let m = mail();
    share(&m.db, &[m.a], &[]);
    let c = connect(m.db.clone(), host(None)).await;
    ok(&call(&c, "search_mail", json!({ "query": "lunch" })).await);
    ok(&call(
        &c,
        "read_conversation",
        json!({ "conversation_id": m.a_thread.0 }),
    )
    .await);
    call(
        &c,
        "read_conversation",
        json!({ "conversation_id": m.b_thread.0 }),
    )
    .await;

    let entries = log::recent(&m.db.conn(), 0, 10).unwrap().entries;
    let seen: Vec<(&str, bool)> = entries.iter().map(|e| (e.tool.as_str(), e.ok)).collect();
    assert_eq!(
        seen,
        [
            ("read_conversation", false),
            ("read_conversation", true),
            ("search_mail", true)
        ]
    );
    assert!(entries.iter().all(|e| e.client == "test-client"));
    assert_eq!(entries[1].account_id, Some(m.a));
    assert_eq!(entries[1].subject.as_deref(), Some("Lunch plans"));
    assert_eq!(entries[2].detail, "\"lunch\": 1 conversation");
    // The email's text is never in the log.
    assert!(entries.iter().all(|e| !e.detail.contains("Friday")));
}

/// The way an AI app really connects: it starts `<app> --mcp` (the proxy),
/// which passes requests to the app's socket. With the app closed, the
/// tools are still listed and each says to open the app; once it's open,
/// the next call goes through without restarting the proxy.
#[tokio::test]
async fn through_the_proxy_with_server_closed_then_open() {
    use mail_core::mcp::{listen, proxy::Proxy, proxy::NOT_RUNNING};
    let m = mail();
    share(&m.db, &[m.a], &[]);
    let dir = std::env::temp_dir().join(format!("mcp-test-{}", std::process::id()));
    #[cfg(unix)]
    let socket = dir.join("mcp.sock");
    #[cfg(windows)]
    let socket =
        std::path::PathBuf::from(format!(r"\\.\pipe\mcp-pipe-test-{}", std::process::id()));
    let _ = std::fs::remove_file(&socket);

    let (proxy_side, client_side) = tokio::io::duplex(1 << 16);
    let proxy = Proxy::new(socket.clone());
    tokio::spawn(async move {
        if let Ok(running) = proxy.serve(proxy_side).await {
            let _ = running.waiting().await;
        }
    });
    let c = ClientConfig::new(
        ClientCapabilities::default(),
        Implementation::new("claude-ai", "1"),
    )
    .serve(client_side)
    .await
    .unwrap();

    // Closed: listed anyway, and every call says to open the app.
    let tools = c.list_all_tools().await.unwrap();
    assert!(tools.iter().any(|t| t.name == "search_mail"));
    let r = call(&c, "search_mail", json!({ "query": "lunch" })).await;
    assert_eq!(
        (r.is_error, text(&r)),
        (Some(true), NOT_RUNNING.to_string())
    );

    // Open: the same proxy now reaches it.
    let db = m.db.clone();
    let path = socket.clone();
    let app = tokio::spawn(async move { listen(&path, db, host(None)).await });
    // Retried until the app is listening (a pipe isn't a file to wait for).
    let mut r = call(&c, "search_mail", json!({ "query": "lunch" })).await;
    for _ in 0..100 {
        if r.is_error != Some(true) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        r = call(&c, "search_mail", json!({ "query": "lunch" })).await;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "only the user may connect");
    }
    let found = ok(&r);
    assert_eq!(found["conversations"][0]["conversation_id"], m.a_thread.0);
    // The log names the AI app, not the proxy.
    let entries = log::recent(&m.db.conn(), 0, 1).unwrap().entries;
    assert_eq!(entries[0].client, "claude-ai");

    app.abort();
    let _ = std::fs::remove_dir_all(&dir);
}

/// Code review R4-01: a conversation with an ordinary email and one in
/// Trash (or Spam) is still in All Mail, but the hidden email's words,
/// snippet, sender and date reached AI apps through search, the lists and
/// a reply's default recipient. Only what's outside Spam and Trash counts.
#[tokio::test]
async fn a_conversations_emails_in_spam_or_trash_stay_hidden() {
    for hidden_label in ["TRASH", "SPAM"] {
        let server = MockServer::start().await;
        let draft = json!({ "id": "d1", "message": { "id": "dm", "threadId": "mixed" } });
        Mock::given(method("POST"))
            .and(path("/upload/gmail/v1/users/me/drafts"))
            .respond_with(ResponseTemplate::new(200).set_body_json(draft))
            .mount(&server)
            .await;
        let m = mail();
        let email =
            |id: &str, at: i64, from: &str, subject: &str, snippet: &str, labels: &[&str]| {
                IncomingMessage {
                    gmail_message_id: id.into(),
                    label_ids: labels.iter().map(|l| l.to_string()).collect(),
                    internal_date: at,
                    snippet: snippet.into(),
                    subject: subject.into(),
                    from: Some(Address {
                        name: Some(from.into()),
                        email: format!("{}@example.com", from.to_lowercase()),
                    }),
                    to: vec![Address {
                        name: None,
                        email: "me@example.com".into(),
                    }],
                    ..Default::default()
                }
            };
        store::upsert_thread(
            &mut m.db.conn(),
            m.a,
            &IncomingThread {
                gmail_thread_id: "mixed".into(),
                messages: vec![
                    email(
                        "h0",
                        2_000,
                        "Hidden",
                        "Hidden subject",
                        "early hidden words",
                        &[hidden_label, "UNREAD", "STARRED"],
                    ),
                    email(
                        "v1",
                        3_000,
                        "Visible",
                        "Picnic",
                        "Picnic on Sunday",
                        &["INBOX"],
                    ),
                    email(
                        "h2",
                        4_000,
                        "Hidden",
                        "Re: Picnic",
                        "HIDDENMARKER picnic",
                        &[hidden_label, "UNREAD"],
                    ),
                ],
            },
        )
        .unwrap();
        let ids: Vec<(String, MessageId)> = {
            let conn = m.db.conn();
            let mut stmt = conn
                .prepare("SELECT gmail_message_id, id FROM messages WHERE gmail_message_id IN ('h0','v1','h2')")
                .unwrap();
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
                .collect::<rusqlite::Result<_>>()
                .unwrap();
            rows
        };
        for (gid, id) in ids {
            store::set_body(
                &mut m.db.conn(),
                id,
                &StoredBody {
                    html: None,
                    text: Some(format!(
                        "{gid} body picnic {}",
                        if gid == "v1" { "" } else { "HIDDENMARKER" }
                    )),
                },
                &[],
            )
            .unwrap();
        }
        share(&m.db, &[m.a], &[m.a]);
        let c = connect(m.db.clone(), host(Some(server.uri()))).await;
        let what = format!("{hidden_label}: ");

        // Words only in the hidden emails find nothing, even once Gmail's
        // own search took in Spam and Trash (the app's setting) and found
        // the conversation by them.
        m.db.conn()
            .execute(
                "INSERT INTO search_hits (account_id, query, thread_id)
                 SELECT account_id, ?1, id FROM threads WHERE gmail_thread_id = 'mixed'",
                [mail_core::db::query::search_key("HIDDENMARKER", true)],
            )
            .unwrap();
        let found = ok(&call(&c, "search_mail", json!({ "query": "HIDDENMARKER" })).await);
        assert_eq!(found["conversations"], json!([]), "{what}{found}");

        // Found by its visible email, it shows only that email.
        for answer in [
            ok(&call(&c, "search_mail", json!({ "query": "picnic" })).await),
            ok(&call(&c, "list_conversations", json!({ "view": "all_mail" })).await),
        ] {
            let mixed = answer["conversations"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| {
                    t["snippet"]
                        .as_str()
                        .unwrap_or("")
                        .to_lowercase()
                        .contains("picnic")
                })
                .unwrap_or_else(|| panic!("{what}{answer}"))
                .clone();
            let shown = mixed.to_string();
            assert!(
                !shown.contains("HIDDENMARKER") && !shown.contains("hidden"),
                "{what}{shown}"
            );
            assert!(!shown.contains("Hidden"), "{what}{shown}");
            assert_eq!(mixed["subject"], "Picnic", "{what}{shown}");
            assert_eq!(mixed["snippet"], "Picnic on Sunday", "{what}{shown}");
            assert_eq!(
                mixed["from"],
                json!(["Visible <visible@example.com>"]),
                "{what}{shown}"
            );
            assert_eq!(mixed["emails"], 1, "{what}{shown}");
            assert_eq!(mixed["unread"], false, "{what}{shown}");
            assert_eq!(mixed["starred"], false, "{what}{shown}");
            assert_eq!(
                mixed["date"],
                json!(jiff::Timestamp::from_millisecond(3_000)
                    .unwrap()
                    .to_zoned_datetime(jiff::tz::TimeZone::system())
                    .strftime("%Y-%m-%dT%H:%M:%S%:z")
                    .to_string()),
                "{what}{shown}"
            );
        }

        let id = ok(&call(&c, "search_mail", json!({ "query": "picnic" })).await)["conversations"]
            [0]["conversation_id"]
            .clone();
        let read = ok(&call(&c, "read_conversation", json!({ "conversation_id": id })).await);
        assert_eq!(read["subject"], "Picnic", "{what}{read}");
        assert!(!read.to_string().contains("HIDDENMARKER"), "{what}{read}");

        // A reply goes to the visible email's sender, not the hidden one's.
        let saved = ok(&call(
            &c,
            "create_draft",
            json!({ "reply_to_conversation_id": id, "body": "Sounds good" }),
        )
        .await);
        assert_eq!(
            saved["to"],
            json!(["Visible <visible@example.com>"]),
            "{what}{saved}"
        );
        assert_eq!(saved["subject"], "Re: Picnic", "{what}{saved}");
    }
}

/// Code review R5-01 and R5-02: after R4-01, a mixed conversation's
/// summary came from its visible emails, but its labels when read, which
/// mailboxes it was listed in (Unread, Starred, Inbox, a label, Archive),
/// its order and the page token still came from the hidden email too.
#[tokio::test]
async fn a_mixed_conversation_is_listed_and_paged_by_its_visible_emails() {
    for hidden_label in ["TRASH", "SPAM"] {
        let m = mail();
        let user = |id: &str, name: &str| IncomingLabel {
            gmail_label_id: id.into(),
            name: name.into(),
            kind: LabelKind::User,
            color_bg: None,
            color_fg: None,
            list_visibility: "labelShow".into(),
            message_visibility: "show".into(),
        };
        store::sync_labels(
            &mut m.db.conn(),
            m.a,
            &[
                system("INBOX"),
                system("SPAM"),
                system("TRASH"),
                system("UNREAD"),
                system("STARRED"),
                system("SENT"),
                user("Label_vis", "Visible label"),
                user("Label_hid", "Hidden label"),
            ],
        )
        .unwrap();
        let email = |id: &str, at: i64, labels: &[&str]| IncomingMessage {
            gmail_message_id: id.into(),
            label_ids: labels.iter().map(|l| l.to_string()).collect(),
            internal_date: at,
            snippet: format!("{id} text"),
            subject: "Mixed".into(),
            from: Some(Address {
                name: None,
                email: "sam@example.com".into(),
            }),
            ..Default::default()
        };
        let thread = |gid: &str, messages: Vec<IncomingMessage>| {
            store::upsert_thread(
                &mut m.db.conn(),
                m.a,
                &IncomingThread {
                    gmail_thread_id: gid.into(),
                    messages,
                },
            )
            .unwrap();
        };
        // Visible: sent, read, unstarred, archived, at 3000. Hidden: in
        // the Inbox, unread, starred, with its own label, at 9000.
        thread(
            "mixed",
            vec![
                email("v", 3_000, &["SENT", "Label_vis"]),
                email(
                    "h",
                    9_000,
                    &[hidden_label, "INBOX", "UNREAD", "STARRED", "Label_hid"],
                ),
            ],
        );
        thread("other", vec![email("o", 5_000, &["INBOX"])]);
        share(&m.db, &[m.a], &[]);
        let c = connect(m.db.clone(), host(None)).await;
        let what = hidden_label;
        let subjects = |answer: &Value| -> Vec<String> {
            answer["conversations"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["snippet"].as_str().unwrap().to_string())
                .collect()
        };

        for (args, listed) in [
            (json!({ "view": "unread" }), false),
            (json!({ "view": "starred" }), false),
            (json!({ "view": "inbox" }), false),
            (json!({ "label": "Hidden label" }), false),
            (json!({ "label": "Visible label" }), true),
            (json!({ "view": "archive" }), true),
        ] {
            let found = ok(&call(&c, "list_conversations", args.clone()).await);
            assert_eq!(
                subjects(&found).contains(&"v text".to_string()),
                listed,
                "{what} {args}: {found}"
            );
        }

        // Ordered and paged by the visible email's date (3000), not 9000.
        let first = ok(&call(
            &c,
            "list_conversations",
            json!({ "view": "all_mail", "limit": 1 }),
        )
        .await);
        assert_eq!(subjects(&first), ["o text"], "{what}: {first}");
        let page = first["next_page"].as_str().unwrap().to_string();
        let second = ok(&call(
            &c,
            "list_conversations",
            json!({ "view": "all_mail", "limit": 1, "page": page }),
        )
        .await);
        assert_eq!(subjects(&second), ["v text"], "{what}: {second}");
        let next = second["next_page"].as_str().unwrap_or_default().to_string();
        assert!(
            !page.contains("9000") && !next.contains("9000"),
            "{what}: {page} {next}"
        );

        // Read: only the visible email's labels.
        let id = second["conversations"][0]["conversation_id"].clone();
        let read = ok(&call(&c, "read_conversation", json!({ "conversation_id": id })).await);
        assert_eq!(read["labels"], json!(["Visible label"]), "{what}: {read}");
    }
}

/// Labels go on only where the account allows it, by the names in that
/// account (another account's label of the same name is its own), and
/// only on the emails the AI app can see: one in the Trash keeps its
/// labels as they were.
#[tokio::test]
async fn labels_only_where_allowed_and_only_on_visible_emails() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(&server)
        .await;
    let m = mail();
    // The same name in both accounts, under a different Gmail ID in B.
    for (account, gmail_id) in [(m.a, "Label_1"), (m.b, "Label_9")] {
        store::sync_labels(
            &mut m.db.conn(),
            account,
            &[
                system("INBOX"),
                system("SPAM"),
                system("TRASH"),
                user_label(gmail_id, "Receipts"),
                user_label("Label_2", "Old"),
                user_label("Label_3", "École"),
            ],
        )
        .unwrap();
    }
    let email = |id: &str, at: i64, labels: &[&str]| IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: labels.iter().map(|l| l.to_string()).collect(),
        internal_date: at,
        subject: "Order shipped".into(),
        from: Some(Address {
            name: Some("Shop".into()),
            email: "shop@example.com".into(),
        }),
        ..Default::default()
    };
    store::upsert_thread(
        &mut m.db.conn(),
        m.a,
        &IncomingThread {
            gmail_thread_id: "order".into(),
            messages: vec![
                email("seen", 2_000, &["INBOX", "Label_2"]),
                email("binned", 3_000, &["TRASH", "Label_2"]),
            ],
        },
    )
    .unwrap();
    let order: ThreadId =
        m.db.conn()
            .query_row(
                "SELECT id FROM threads WHERE account_id = ?1 AND gmail_thread_id = 'order'",
                [m.a],
                |r| r.get(0),
            )
            .unwrap();
    share(&m.db, &[m.a, m.b], &[]);
    let h = host(Some(server.uri()));
    let c = connect(m.db.clone(), h.clone()).await;
    let args = json!({ "conversation_id": order.0, "add": ["receipts"], "remove": ["Old"] });

    // Not listed, and refused, until labeling is allowed.
    let tools = c.list_all_tools().await.unwrap();
    assert!(!tools.iter().any(|t| t.name == "label_conversation"));
    let r = call(&c, "label_conversation", args.clone()).await;
    assert!(text(&r).contains("isn't allowed"), "{}", text(&r));

    // Allowed in B only: still not for A's conversation.
    share_all(
        &m.db,
        McpSettings {
            read: vec![m.a, m.b],
            labels: vec![m.b],
            ..McpSettings::default()
        },
    );
    let tools = c.list_all_tools().await.unwrap();
    assert!(tools.iter().any(|t| t.name == "label_conversation"));
    let r = call(&c, "label_conversation", args.clone()).await;
    assert!(text(&r).contains("isn't allowed"), "{}", text(&r));
    assert!(requests(&server).await.is_empty());
    // B's own conversation gets B's label of that name.
    ok(&call(
        &c,
        "label_conversation",
        json!({ "conversation_id": m.b_thread.0, "add": ["Receipts"] }),
    )
    .await);
    assert_eq!(
        requests(&server).await,
        ["POST /gmail/v1/users/me/messages/t1/modify"]
    );
    let sent: Value = server.received_requests().await.unwrap()[0]
        .body_json()
        .unwrap();
    assert_eq!(
        sent,
        json!({ "addLabelIds": ["Label_9"], "removeLabelIds": [] })
    );
    server.reset().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(&server)
        .await;
    h.changed.lock().unwrap().clear();

    share_all(
        &m.db,
        McpSettings {
            read: vec![m.a, m.b],
            labels: vec![m.a],
            ..McpSettings::default()
        },
    );
    let accounts = ok(&call(&c, "list_accounts", json!({})).await);
    assert_eq!(accounts["accounts"][0]["can_label"], true);
    assert_eq!(accounts["accounts"][0]["can_archive"], false);
    assert_eq!(accounts["accounts"][1]["can_label"], false);

    // A name the account doesn't have, or one both added and removed.
    let r = call(
        &c,
        "label_conversation",
        json!({ "conversation_id": order.0, "add": ["Nope"] }),
    )
    .await;
    assert!(text(&r).contains("no label \"Nope\""), "{}", text(&r));
    let r = call(
        &c,
        "label_conversation",
        json!({ "conversation_id": order.0, "add": ["Old"], "remove": ["old"] }),
    )
    .await;
    assert!(text(&r).contains("both"), "{}", text(&r));
    assert!(requests(&server).await.is_empty());

    let done = ok(&call(&c, "label_conversation", args).await);
    assert_eq!(done["labels"], json!(["Receipts"]));
    // Only the email outside the Trash, with A's own label IDs.
    assert_eq!(
        requests(&server).await,
        ["POST /gmail/v1/users/me/messages/seen/modify"]
    );
    let sent: Value = server.received_requests().await.unwrap()[0]
        .body_json()
        .unwrap();
    assert_eq!(
        sent,
        json!({ "addLabelIds": ["Label_1"], "removeLabelIds": ["Label_2"] })
    );
    // Names match whatever their case, beyond ASCII too.
    let accented = ok(&call(
        &c,
        "label_conversation",
        json!({ "conversation_id": order.0, "add": ["école"] }),
    )
    .await);
    assert_eq!(accented["labels"], json!(["Receipts", "École"]));
    assert_eq!(*h.changed.lock().unwrap(), [m.a, m.a]);
    let binned_labels: Vec<String> = {
        let conn = m.db.conn();
        let mut stmt = conn
            .prepare(
                "SELECT l.gmail_label_id FROM message_labels ml
                 JOIN labels l ON l.id = ml.label_id
                 JOIN messages mm ON mm.id = ml.message_id
                 WHERE mm.gmail_message_id = 'binned' ORDER BY 1",
            )
            .unwrap();
        stmt.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    };
    assert_eq!(binned_labels, ["Label_2", "TRASH"]);

    // Spam is never touched: it's no conversation at all.
    let r = call(
        &c,
        "label_conversation",
        json!({ "conversation_id": m.a_spam.0, "add": ["Receipts"] }),
    )
    .await;
    assert!(text(&r).contains("no conversation"), "{}", text(&r));

    let entries = log::recent(&m.db.conn(), 0, 10).unwrap().entries;
    let labeled = entries
        .iter()
        .find(|e| e.tool == "label_conversation" && e.ok && e.detail.contains("removed"))
        .unwrap();
    assert_eq!(labeled.detail, "added \"receipts\"; removed \"Old\"");
    assert_eq!(labeled.account_id, Some(m.a));
}

/// Archiving only where the account allows it: the conversation leaves the
/// Inbox through Gmail, and one already out of it makes no request.
#[tokio::test]
async fn archives_only_where_allowed() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/threads/t1/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(&server)
        .await;
    let m = mail();
    share(&m.db, &[m.a, m.b], &[]);
    let h = host(Some(server.uri()));
    let c = connect(m.db.clone(), h.clone()).await;
    let args = json!({ "conversation_id": m.a_thread.0 });

    let tools = c.list_all_tools().await.unwrap();
    assert!(!tools.iter().any(|t| t.name == "archive_conversation"));
    let r = call(&c, "archive_conversation", args.clone()).await;
    assert!(text(&r).contains("isn't allowed"), "{}", text(&r));

    share_all(
        &m.db,
        McpSettings {
            read: vec![m.a, m.b],
            archive: vec![m.a],
            ..McpSettings::default()
        },
    );
    let tools = c.list_all_tools().await.unwrap();
    assert!(tools.iter().any(|t| t.name == "archive_conversation"));
    // B's conversation with the same Gmail ID stays where it is.
    let r = call(
        &c,
        "archive_conversation",
        json!({ "conversation_id": m.b_thread.0 }),
    )
    .await;
    assert!(text(&r).contains("isn't allowed"), "{}", text(&r));

    let done = ok(&call(&c, "archive_conversation", args.clone()).await);
    assert!(done["note"].as_str().unwrap().starts_with("Archived"));
    assert_eq!(*h.changed.lock().unwrap(), [m.a]);
    let sent: Value = server.received_requests().await.unwrap()[0]
        .body_json()
        .unwrap();
    assert_eq!(
        sent,
        json!({ "addLabelIds": [], "removeLabelIds": ["INBOX"] })
    );
    let inbox = ok(&call(&c, "list_conversations", json!({ "view": "inbox" })).await);
    let ids: Vec<i64> = inbox["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["conversation_id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, [m.b_thread.0]);

    let again = ok(&call(&c, "archive_conversation", args).await);
    assert!(again["note"]
        .as_str()
        .unwrap()
        .contains("wasn't in the Inbox"));
    assert_eq!(requests(&server).await.len(), 1);
}

/// An archive the app is still waiting on shows here already. When Gmail
/// refuses it, the conversation is back in the Inbox, so an AI app that asked
/// meanwhile isn't told it wasn't there: it's archived for it.
#[tokio::test]
async fn archiving_waits_for_a_change_the_app_is_making() {
    let server = MockServer::start().await;
    let slow = |status| {
        ResponseTemplate::new(status)
            .set_body_json(json!({}))
            .set_delay(std::time::Duration::from_millis(300))
    };
    Mock::given(method("POST"))
        .respond_with(slow(400))
        .up_to_n_times(1)
        .with_priority(1)
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .respond_with(slow(200))
        .mount(&server)
        .await;
    let m = mail();
    share_all(
        &m.db,
        McpSettings {
            read: vec![m.a],
            archive: vec![m.a],
            ..McpSettings::default()
        },
    );
    let h = host(Some(server.uri()));
    let c = connect(m.db.clone(), h.clone()).await;
    let threads = [m.a_thread];
    let in_app = mail_core::actions::set_archived(&m.db, |a| h.gmail(a), &threads, true);
    let ai_app = async {
        // Asked once the app's own change is on its way.
        while requests(&server).await.is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let args = json!({ "conversation_id": m.a_thread.0 });
        call(&c, "archive_conversation", args).await
    };
    let (refused, archived) = tokio::join!(in_app, ai_app);
    assert!(refused.is_err());
    let note = ok(&archived)["note"].as_str().unwrap().to_string();
    assert!(note.starts_with("Archived"), "{note}");
    assert_eq!(requests(&server).await.len(), 2);
}

/// Gmail takes one email and refuses the other: the one it took keeps its
/// label, the window still refreshes, and the AI app is told where the
/// labels ended up.
#[tokio::test]
async fn a_partly_refused_label_change_says_where_it_ended() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/took/modify"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/gmail/v1/users/me/messages/refused/modify"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({})))
        .mount(&server)
        .await;
    let m = mail();
    store::sync_labels(
        &mut m.db.conn(),
        m.a,
        &[
            system("INBOX"),
            system("SPAM"),
            system("TRASH"),
            user_label("Label_1", "Receipts"),
        ],
    )
    .unwrap();
    let email = |id: &str, at: i64| IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: vec!["INBOX".into()],
        internal_date: at,
        subject: "Order shipped".into(),
        ..Default::default()
    };
    store::upsert_thread(
        &mut m.db.conn(),
        m.a,
        &IncomingThread {
            gmail_thread_id: "order".into(),
            messages: vec![email("took", 2_000), email("refused", 3_000)],
        },
    )
    .unwrap();
    let order: ThreadId =
        m.db.conn()
            .query_row(
                "SELECT id FROM threads WHERE account_id = ?1 AND gmail_thread_id = 'order'",
                [m.a],
                |r| r.get(0),
            )
            .unwrap();
    share_all(
        &m.db,
        McpSettings {
            read: vec![m.a],
            labels: vec![m.a],
            ..McpSettings::default()
        },
    );
    let h = host(Some(server.uri()));
    let c = connect(m.db.clone(), h.clone()).await;

    let r = call(
        &c,
        "label_conversation",
        json!({ "conversation_id": order.0, "add": ["Receipts"] }),
    )
    .await;
    assert_eq!(r.is_error, Some(true));
    assert!(
        text(&r).contains("Its labels now: Receipts."),
        "{}",
        text(&r)
    );
    assert_eq!(*h.changed.lock().unwrap(), [m.a]);
}

/// A reaction can be the answer ("Does Friday work?" 👍), so an AI app sees
/// it, on the email it's for. One in Spam stays hidden, and a reply still
/// goes to who wrote the email.
#[tokio::test]
async fn emoji_reactions_are_on_the_email_they_answer() {
    let db = Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "a", "me@example.com");
    let thread = add_thread(&db, a, "t1", "Friday", "Does Friday work?", &["INBOX"]);
    let from = |name: &str, id: &str, label: &str| IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: vec![label.into()],
        internal_date: 2_000,
        subject: "Re: Friday".into(),
        from: Some(Address {
            name: Some(name.into()),
            email: format!("{}@x.example", name.to_lowercase()),
        }),
        in_reply_to: Some("<t1@x.example>".into()),
        ..Default::default()
    };
    let mut email = from("Sam", "t1", "INBOX");
    email.internal_date = 1_000;
    email.in_reply_to = None;
    email.rfc822_message_id = Some("<t1@x.example>".into());
    store::upsert_thread(
        &mut db.conn(),
        a,
        &IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![
                email,
                from("Priya", "r1", "INBOX"),
                from("Jordan", "r2", "SPAM"),
            ],
        },
    )
    .unwrap();
    let sql = "UPDATE messages SET reaction = '👍' WHERE gmail_message_id LIKE 'r%'";
    assert_eq!(db.conn().execute(sql, []).unwrap(), 2);
    share(&db, &[a], &[a]);
    let server = MockServer::start().await;
    let draft = json!({ "id": "d1", "message": { "id": "dm", "threadId": "t1" } });
    Mock::given(method("POST"))
        .and(path("/upload/gmail/v1/users/me/drafts"))
        .respond_with(ResponseTemplate::new(200).set_body_json(draft))
        .mount(&server)
        .await;
    let c = connect(db.clone(), host(Some(server.uri()))).await;
    let read = call(
        &c,
        "read_conversation",
        json!({ "conversation_id": thread.0 }),
    )
    .await;
    let read: Value = serde_json::from_str(&text(&read)).unwrap();
    let emails = read["emails"].as_array().unwrap();
    assert_eq!(emails.len(), 1, "{read}");
    assert_eq!(emails[0]["text"], "Does Friday work?");
    assert_eq!(
        emails[0]["reactions"],
        json!(["👍 from Priya <priya@x.example>"])
    );
    let draft = json!({ "reply_to_conversation_id": thread.0, "body": "Great." });
    let saved = call(&c, "create_draft", draft).await;
    assert!(text(&saved).contains("sam@x.example"), "{}", text(&saved));
    assert!(!text(&saved).contains("priya"), "{}", text(&saved));
}
