//! For tests of changes that overlap: a Gmail whose answers wait to be let
//! go, and a conversation to change.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use crate::db::{accounts, store, Db};
use crate::error::{CoreError, Result};
use crate::gmail::{GmailClient, TokenSource};
use crate::model::ThreadId;

/// Behind a Gmail client, each request of which waits to be let go and then
/// fails with `error`.
pub(crate) struct Held {
    go: tokio::sync::Semaphore,
    asked: AtomicUsize,
    error: fn() -> CoreError,
}

impl Held {
    pub(crate) fn let_go(&self, requests: usize) {
        self.go.add_permits(requests);
    }

    /// How many requests came, those still waiting too.
    pub(crate) fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

#[async_trait::async_trait]
impl TokenSource for Held {
    async fn access_token(&self) -> Result<String> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        self.go.acquire().await.unwrap().forget();
        Err((self.error)())
    }
    async fn invalidate(&self) {}
}

pub(crate) fn held(error: fn() -> CoreError, let_go: usize) -> (Arc<Held>, GmailClient) {
    let held = Arc::new(Held {
        go: tokio::sync::Semaphore::new(let_go),
        asked: AtomicUsize::new(0),
        error,
    });
    (held.clone(), GmailClient::new(reqwest::Client::new(), held))
}

/// Whether any email of the conversation has the label.
pub(crate) fn has(db: &Db, thread: ThreadId, label: &str) -> bool {
    db.conn()
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM messages m
             JOIN message_labels ml ON ml.message_id = m.id
             JOIN labels l ON l.id = ml.label_id
             WHERE m.thread_id = ?1 AND l.gmail_label_id = ?2)",
            rusqlite::params![thread, label],
            |r| r.get(0),
        )
        .unwrap()
}

/// A conversation with one unread email (`m-<its Gmail ID>`) in the Inbox of
/// the account `sam`.
pub(crate) fn conversation(db: &Db, gmail_thread_id: &str) -> ThreadId {
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sam",
            email: "sam@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        account.id,
        &store::IncomingThread {
            gmail_thread_id: gmail_thread_id.into(),
            messages: vec![store::IncomingMessage {
                gmail_message_id: format!("m-{gmail_thread_id}"),
                label_ids: vec!["INBOX".into(), "UNREAD".into()],
                ..Default::default()
            }],
        },
    )
    .unwrap()
}
