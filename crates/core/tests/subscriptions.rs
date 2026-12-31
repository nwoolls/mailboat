//! The Subscriptions view (`mail_core::subscriptions`): which lists show,
//! how they're counted, and asking Gmail for the list headers of mail
//! cached before sync kept them.

use crate::common;

use common::*;
use mail_core::db::{accounts, store, Db};
use mail_core::gmail::pacer::{cost, QuotaPacer};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::subscriptions::{self, Subscription};
use mail_core::unsubscribe::UnsubscribeKind;
use serde_json::{json, Value};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer};

const DAY: i64 = 24 * 60 * 60 * 1000;
/// "Now" in these tests.
const NOW: i64 = 1_760_000_000_000;

fn add_account(db: &Db, sub: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email: &format!("{sub}@x.example"),
            display_name: Some("Maya Chen"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

/// A list's headers, signed and passed, as Gmail shows them.
fn list_headers(list_id: Option<&str>, unsubscribe: &str) -> Vec<(String, String)> {
    let mut h = vec![
        (
            "Authentication-Results".to_string(),
            "mx.google.com; dkim=pass header.i=@news.x.example header.s=s1 header.b=Q1w2E3r4"
                .to_string(),
        ),
        (
            "DKIM-Signature".to_string(),
            "v=1; a=rsa-sha256; d=news.x.example; s=s1; h=from:list-id:list-unsubscribe; bh=abc=; b=Q1w2E3r4T5y6U7i8="
                .to_string(),
        ),
        ("List-Unsubscribe".to_string(), unsubscribe.to_string()),
    ];
    if let Some(id) = list_id {
        h.push(("List-Id".to_string(), format!("<{id}>")));
    }
    h
}

/// One email as Gmail's API gives it.
fn message(
    id: &str,
    from: &str,
    days_ago: i64,
    labels: &[&str],
    extra: &[(String, String)],
) -> Value {
    let mut headers = vec![
        json!({ "name": "From", "value": from }),
        json!({ "name": "To", "value": "maya.chen@x.example" }),
        json!({ "name": "Subject", "value": "This week's letter" }),
    ];
    headers.extend(extra.iter().map(|(n, v)| json!({ "name": n, "value": v })));
    json!({
        "id": id,
        "threadId": format!("t-{id}"),
        "labelIds": labels,
        "snippet": "",
        "historyId": "1",
        "internalDate": (NOW - days_ago * DAY).to_string(),
        "payload": { "partId": "", "mimeType": "text/plain", "filename": "", "headers": headers, "body": { "size": 0 } }
    })
}

/// Stores `m` as its own conversation in `account`.
fn store_email(db: &Db, account: AccountId, m: Value) {
    let thread: Thread = serde_json::from_value(json!({
        "id": m["threadId"].clone(),
        "historyId": "1",
        "messages": [m],
    }))
    .unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&thread)).unwrap();
}

fn names(list: &[Subscription]) -> Vec<(String, u32)> {
    list.iter().map(|s| (s.name.clone(), s.count)).collect()
}

#[test]
fn lists_are_counted_per_account_busiest_first() {
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    let paperleaf = list_headers(
        Some("weekly.paperleaf.example"),
        "<mailto:leave@paperleaf.example>",
    );
    // One list, two sender addresses: one row, named by the newest email.
    store_email(
        &db,
        a,
        message(
            "p1",
            "Paperleaf <news@paperleaf.example>",
            3,
            &["INBOX"],
            &paperleaf,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "p2",
            "Paperleaf News <hello@paperleaf.example>",
            1,
            &[],
            &paperleaf,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "p3",
            "Paperleaf <news@paperleaf.example>",
            10,
            &["INBOX"],
            &paperleaf,
        ),
    );
    // The same list in another account is its own row.
    store_email(
        &db,
        b,
        message(
            "p4",
            "Paperleaf <news@paperleaf.example>",
            2,
            &["INBOX"],
            &paperleaf,
        ),
    );
    // No List-Id: the sender's address is the list.
    let lumen = list_headers(None, "<https://lumen.example/leave>");
    store_email(
        &db,
        a,
        message(
            "l1",
            "Lumen Notes <notes@lumen.example>",
            5,
            &["INBOX"],
            &lumen,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "l2",
            "Lumen Notes <NOTES@lumen.example>",
            6,
            &["INBOX"],
            &lumen,
        ),
    );
    // Not counted: too old, in Spam or Trash, your own, or not signed.
    store_email(
        &db,
        a,
        message(
            "old",
            "Lumen Notes <notes@lumen.example>",
            31,
            &["INBOX"],
            &lumen,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "spam",
            "Lumen Notes <notes@lumen.example>",
            1,
            &["SPAM"],
            &lumen,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "trash",
            "Lumen Notes <notes@lumen.example>",
            1,
            &["TRASH"],
            &lumen,
        ),
    );
    // A reply being written to it quotes the list's headers too.
    store_email(
        &db,
        a,
        message(
            "draft",
            "Lumen Notes <notes@lumen.example>",
            1,
            &["DRAFT"],
            &lumen,
        ),
    );
    store_email(
        &db,
        a,
        message(
            "sent",
            "Maya Chen <maya.chen@x.example>",
            1,
            &["SENT"],
            &lumen,
        ),
    );
    let unsigned = [(
        "List-Unsubscribe".to_string(),
        "<https://forged.example/u>".to_string(),
    )];
    store_email(
        &db,
        a,
        message("u1", "Forged <x@forged.example>", 1, &["INBOX"], &unsigned),
    );
    // Not a list at all.
    store_email(
        &db,
        a,
        message("n1", "Priya Raman <priya@example.com>", 1, &["INBOX"], &[]),
    );

    let all = subscriptions::list(&db.conn(), &AccountFilter::All, NOW).unwrap();
    assert_eq!(
        names(&all),
        vec![
            ("Paperleaf News".to_string(), 3),
            ("Lumen Notes".to_string(), 2),
            ("Paperleaf".to_string(), 1),
        ]
    );
    let first = &all[0];
    assert_eq!(first.account_id, a);
    assert_eq!(first.key, "weekly.paperleaf.example");
    assert_eq!(first.address, "hello@paperleaf.example");
    assert_eq!(first.kind, UnsubscribeKind::Email);
    assert_eq!(all[1].key, "notes@lumen.example");
    assert_eq!(all[1].kind, UnsubscribeKind::Website);
    assert_eq!(all[2].account_id, b);

    // Left out of All accounts (Settings → Accounts), only on its own page.
    accounts::set_in_all(&db.conn(), b, false).unwrap();
    let shown = subscriptions::list(&db.conn(), &AccountFilter::All, NOW).unwrap();
    assert!(shown.iter().all(|s| s.account_id == a) && shown.len() < all.len());
    let only_b = subscriptions::list(&db.conn(), &AccountFilter::Only(vec![b]), NOW).unwrap();
    assert_eq!(names(&only_b), vec![("Paperleaf".to_string(), 1)]);
    let none = subscriptions::list(&db.conn(), &AccountFilter::Only(vec![]), NOW).unwrap();
    assert!(none.is_empty());
}

#[test]
fn a_list_left_from_this_computer_drops_out_in_that_account_only() {
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    let h = list_headers(
        Some("weekly.paperleaf.example"),
        "<mailto:leave@paperleaf.example>",
    );
    store_email(
        &db,
        a,
        message(
            "p1",
            "Paperleaf <news@paperleaf.example>",
            1,
            &["INBOX"],
            &h,
        ),
    );
    store_email(
        &db,
        b,
        message(
            "p2",
            "Paperleaf <news@paperleaf.example>",
            1,
            &["INBOX"],
            &h,
        ),
    );
    db.conn()
        .execute(
            "INSERT INTO unsubscribed (account_id, list_key, unsubscribed_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![a, "weekly.paperleaf.example", NOW],
        )
        .unwrap();
    let all = subscriptions::list(&db.conn(), &AccountFilter::All, NOW).unwrap();
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].account_id, b);
}

/// Answers batched `messages.get` calls from a map of Gmail IDs to their
/// JSON; an ID not in it gets a 404 part (the email is gone).
struct Headers(std::collections::HashMap<String, Value>);

impl wiremock::Respond for Headers {
    fn respond(&self, request: &wiremock::Request) -> wiremock::ResponseTemplate {
        let body = String::from_utf8_lossy(&request.body);
        let parts: Vec<(u16, String)> = body
            .split("/messages/")
            .skip(1)
            .map(|rest| {
                let id = rest.split('?').next().unwrap_or_default();
                match self.0.get(id) {
                    Some(m) => (200, m.to_string()),
                    None => (404, fixture("error_404.json")),
                }
            })
            .collect();
        batch_response(&parts)
    }
}

#[tokio::test]
async fn fill_asks_gmail_once_for_mail_cached_without_list_headers() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let h = list_headers(
        Some("weekly.paperleaf.example"),
        "<mailto:leave@paperleaf.example>",
    );
    let listed = message(
        "p1",
        "Paperleaf <news@paperleaf.example>",
        1,
        &["INBOX"],
        &h,
    );
    store_email(&db, a, listed.clone());
    store_email(
        &db,
        a,
        message("n1", "Priya Raman <priya@example.com>", 2, &["INBOX"], &[]),
    );
    store_email(
        &db,
        a,
        message(
            "gone",
            "Jordan Park <jordan@example.com>",
            3,
            &["INBOX"],
            &[],
        ),
    );
    store_email(
        &db,
        a,
        message(
            "bare",
            "Jordan Park <jordan@example.com>",
            4,
            &["INBOX"],
            &[],
        ),
    );
    // Not asked about: too old, or in Trash.
    store_email(
        &db,
        a,
        message(
            "old",
            "Jordan Park <jordan@example.com>",
            40,
            &["INBOX"],
            &[],
        ),
    );
    store_email(
        &db,
        a,
        message(
            "trash",
            "Jordan Park <jordan@example.com>",
            1,
            &["TRASH"],
            &[],
        ),
    );
    // Cached before sync kept the list headers.
    db.conn()
        .execute("UPDATE messages SET list_json = NULL", [])
        .unwrap();
    assert!(subscriptions::list(&db.conn(), &AccountFilter::All, NOW)
        .unwrap()
        .is_empty());

    let ids = subscriptions::unknown(&db.conn(), a, NOW).unwrap();
    assert_eq!(ids, vec!["p1", "n1", "gone", "bare"], "newest first");

    let server = MockServer::start().await;
    let answers = std::collections::HashMap::from([
        ("p1".to_string(), listed),
        (
            "n1".to_string(),
            message("n1", "Priya Raman <priya@example.com>", 2, &["INBOX"], &[]),
        ),
        // An answer with no headers says nothing: it stays unknown.
        (
            "bare".to_string(),
            json!({ "id": "bare", "threadId": "t-bare" }),
        ),
    ]);
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(Headers(answers))
        .mount(&server)
        .await;
    // Sync kept n1's headers meanwhile: the fill-in leaves them be.
    let synced = r#"{"web":"https://kept.example/u","signed":true}"#;
    db.conn()
        .execute(
            "UPDATE messages SET list_json = ?1 WHERE gmail_message_id = 'n1'",
            [synced],
        )
        .unwrap();
    // A bucket that never refills, spent by a client the user is waiting
    // for, so nothing waits and the balance shows each charge.
    let pacer = QuotaPacer::new(1e-9, 1_000.0);
    let (gmail, _) = client(&server.uri());
    let gmail = gmail.with_pacer(pacer.clone()).interactive();
    let mut seen = Vec::new();
    subscriptions::fill(&db, &gmail, a, &ids, |done| seen.push(done))
        .await
        .unwrap();
    assert_eq!(seen, vec![4]);
    let charged = 1_000.0 - pacer.available().await;
    assert!(
        (charged - f64::from(cost::MESSAGES_GET_METADATA * 4)).abs() < 1e-3,
        "headers only, charged per email: {charged}"
    );
    let kept: String = db
        .conn()
        .query_row(
            "SELECT list_json FROM messages WHERE gmail_message_id = 'n1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, synced);

    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), 1, "four emails fit one batch");
    let body = String::from_utf8_lossy(&requests[0].body);
    assert!(body.contains("/messages/p1?format=metadata&metadataHeaders=List-Unsubscribe&"));
    assert!(
        !body.contains("metadataHeaders=Subject"),
        "only the list headers"
    );

    // n1 is a list now, from the headers sync kept.
    let all = subscriptions::list(&db.conn(), &AccountFilter::All, NOW).unwrap();
    assert_eq!(
        names(&all),
        vec![("Paperleaf".to_string(), 1), ("Priya Raman".to_string(), 1)]
    );
    assert_eq!(
        subscriptions::unknown(&db.conn(), a, NOW).unwrap(),
        vec!["bare"]
    );
}

#[tokio::test]
async fn fill_stops_once_the_account_is_removed() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    store_email(
        &db,
        a,
        message("n1", "Priya Raman <priya@example.com>", 2, &["INBOX"], &[]),
    );
    db.conn()
        .execute("UPDATE messages SET list_json = NULL", [])
        .unwrap();
    let ids = subscriptions::unknown(&db.conn(), a, NOW).unwrap();
    assert_eq!(ids, vec!["n1"]);
    db.conn()
        .execute("DELETE FROM accounts WHERE id = ?1", [a])
        .unwrap();

    let server = MockServer::start().await;
    let (gmail, _) = client(&server.uri());
    let mut seen = Vec::new();
    subscriptions::fill(&db, &gmail, a, &ids, |done| seen.push(done))
        .await
        .unwrap();
    assert!(seen.is_empty());
    assert!(
        server.received_requests().await.unwrap().is_empty(),
        "nothing asked"
    );
}

#[tokio::test]
async fn fill_stops_between_chunks_when_the_account_is_removed() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    for i in 0..30 {
        store_email(
            &db,
            a,
            message(
                &format!("m{i}"),
                "Priya Raman <priya@example.com>",
                1,
                &["INBOX"],
                &[],
            ),
        );
    }
    db.conn()
        .execute("UPDATE messages SET list_json = NULL", [])
        .unwrap();
    let ids = subscriptions::unknown(&db.conn(), a, NOW).unwrap();
    assert_eq!(ids.len(), 30, "more than one chunk");

    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/batch/gmail/v1"))
        .respond_with(Headers(std::collections::HashMap::new()))
        .mount(&server)
        .await;
    let pacer = QuotaPacer::new(1e-9, 1_000.0);
    let (gmail, _) = client(&server.uri());
    let gmail = gmail.with_pacer(pacer).interactive();
    let mut seen = Vec::new();
    subscriptions::fill(&db, &gmail, a, &ids, |done| {
        seen.push(done);
        // Removed while the first chunk's answers were being stored.
        db.conn()
            .execute("DELETE FROM accounts WHERE id = ?1", [a])
            .unwrap();
    })
    .await
    .unwrap();
    assert_eq!(seen, vec![25], "the second chunk never starts");
    assert_eq!(
        server.received_requests().await.unwrap().len(),
        5,
        "the first chunk's batches only"
    );
}
