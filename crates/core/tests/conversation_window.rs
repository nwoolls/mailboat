//! A conversation in a window of its own (`mail_core::conversation_window`):
//! the window's name, opening one that's open already, and a conversation
//! that isn't there.

use mail_core::conversation_window::{label, opening, thread_of, title, Opening};
use mail_core::db::store::{self, IncomingMessage, IncomingThread};
use mail_core::db::{accounts, Db};
use mail_core::model::*;
use mail_core::CoreError;

/// An account with one conversation, whose Gmail ID is the same in every
/// account here.
fn add(db: &Db, sub: &str, subject: &str) -> (AccountId, ThreadId) {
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
    let thread = store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![IncomingMessage {
                gmail_message_id: "m1".into(),
                label_ids: vec!["INBOX".into()],
                internal_date: 1,
                subject: subject.into(),
                ..Default::default()
            }],
        },
    )
    .unwrap();
    (account, thread)
}

fn is_gone<T: std::fmt::Debug>(result: mail_core::Result<T>) -> bool {
    matches!(result, Err(CoreError::NotFound(_)))
}

#[test]
fn a_window_is_named_after_the_apps_own_id() {
    assert_eq!(label(ThreadId(42)), "conversation-42");
    assert_eq!(thread_of("conversation-42"), Some(ThreadId(42)));
    for other in [
        "main",
        "conversation-",
        "conversation-042",
        "conversation-+42",
        "conversation-42x",
        "conversation",
    ] {
        assert_eq!(thread_of(other), None, "{other}");
    }
}

#[test]
fn the_same_gmail_id_in_two_accounts_is_two_windows() {
    let db = Db::open_in_memory().unwrap();
    let (_, a) = add(&db, "a", "Lisbon in May?");
    let (_, b) = add(&db, "b", "Kiln schedule");
    assert_ne!(label(a), label(b));
    let conn = db.conn();
    assert_eq!(
        opening(&conn, [label(a).as_str()].into_iter(), b).unwrap(),
        Opening::New {
            label: label(b),
            title: "Kiln schedule".into()
        }
    );
}

#[test]
fn opening_one_that_is_open_brings_it_forward() {
    let db = Db::open_in_memory().unwrap();
    let (_, thread) = add(&db, "a", "Lisbon in May?");
    let conn = db.conn();
    let first = opening(&conn, ["main"].into_iter(), thread).unwrap();
    let Opening::New { label, title } = first else {
        panic!("nothing was open: {first:?}");
    };
    assert_eq!(title, "Lisbon in May?");
    assert_eq!(
        opening(&conn, ["main", label.as_str()].into_iter(), thread).unwrap(),
        Opening::Show(label)
    );
}

#[test]
fn no_window_for_a_conversation_that_is_not_there() {
    let db = Db::open_in_memory().unwrap();
    let (account, thread) = add(&db, "a", "Lisbon in May?");
    add(&db, "b", "Kiln schedule");
    let none = || ["main"].into_iter();
    assert!(is_gone(opening(&db.conn(), none(), ThreadId(9999))));
    // Its account turned off in Settings, then removed.
    accounts::set_active(&db.conn(), account, false).unwrap();
    assert!(is_gone(opening(&db.conn(), none(), thread)));
    accounts::set_active(&db.conn(), account, true).unwrap();
    assert!(opening(&db.conn(), none(), thread).is_ok());
    accounts::remove(&db.conn(), account).unwrap();
    assert!(is_gone(opening(&db.conn(), none(), thread)));
    assert!(is_gone(title(&db.conn(), thread)));
}

#[test]
fn an_empty_subject_still_names_the_window() {
    let db = Db::open_in_memory().unwrap();
    let (_, thread) = add(&db, "a", " ");
    assert_eq!(title(&db.conn(), thread).unwrap(), "(no subject)");
}
