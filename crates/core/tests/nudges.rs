//! To Reply and Waiting (`mail_core::nudges`) over a cache of made-up mail:
//! which conversations count, for which account, and until when.

use mail_core::db::store::{IncomingLabel, StoredBody};
use mail_core::db::{accounts, now_millis, query, store, Db};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::nudges::{self, NudgeCount, NudgeKind};
use mail_core::settings::{self, AppSettings, NudgeSettings};
use serde_json::{json, Value};

const DAY: i64 = 24 * 60 * 60 * 1000;
const MAYA: &str = "Maya Chen <maya@chen.example>";
const ASK: &str = "Does the week of the 16th still work for you?";

fn add_account(db: &Db, name: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: name,
            email: &format!("{name}@x.example"),
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

struct Email {
    from: &'static str,
    to: &'static str,
    cc: &'static str,
    subject: &'static str,
    text: &'static str,
    days: i64,
    labels: &'static [&'static str],
    list: bool,
}

/// Maya asks the account "alex" something, four days ago.
const RECEIVED: Email = Email {
    from: MAYA,
    to: "alex@x.example",
    cc: "",
    subject: "Lisbon in May?",
    text: ASK,
    days: 4,
    labels: &["INBOX"],
    list: false,
};

/// "alex" asks Maya something, six days ago.
const SENT: Email = Email {
    from: "alex@x.example",
    to: MAYA,
    days: 6,
    labels: &["SENT"],
    ..RECEIVED
};

/// An old email to Maya, which makes her someone "alex" writes to.
const WROTE_HER: Email = Email {
    text: "The photos are up.",
    days: 90,
    ..SENT
};

/// Stores a conversation and returns its ID.
fn add(db: &Db, account: AccountId, id: &str, emails: &[Email]) -> ThreadId {
    let messages: Vec<Value> = emails
        .iter()
        .enumerate()
        .map(|(i, e)| {
            let mut headers = vec![
                json!({ "name": "From", "value": e.from }),
                json!({ "name": "To", "value": e.to }),
                json!({ "name": "Subject", "value": e.subject }),
            ];
            if !e.cc.is_empty() {
                headers.push(json!({ "name": "Cc", "value": e.cc }));
            }
            if e.list {
                headers.push(json!({
                    "name": "List-Unsubscribe", "value": "<mailto:leave@list.example>"
                }));
            }
            json!({
                "id": format!("{id}-{i}"),
                "threadId": id,
                "labelIds": e.labels,
                "snippet": e.text,
                "historyId": "1",
                "internalDate": (now_millis() - e.days * DAY).to_string(),
                "payload": { "partId": "", "mimeType": "text/plain", "filename": "",
                             "headers": headers, "body": { "size": 0 } }
            })
        })
        .collect();
    let thread: Thread =
        serde_json::from_value(json!({ "id": id, "historyId": "1", "messages": messages }))
            .unwrap();
    store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&thread)).unwrap();
    db.conn()
        .query_row(
            "SELECT id FROM threads WHERE account_id = ?1 AND gmail_thread_id = ?2",
            rusqlite::params![account, id],
            |r| r.get(0),
        )
        .unwrap()
}

fn list(db: &Db, accounts: AccountFilter, view: MailView) -> Vec<ThreadId> {
    let query = ListQuery {
        accounts,
        view,
        cursor: None,
        limit: 50,
    };
    query::list_threads(&db.conn(), &query)
        .unwrap()
        .threads
        .iter()
        .map(|t| t.id)
        .collect()
}

/// The conversation's nudge, as its row or the reader shows it.
fn nudge(db: &Db, thread: ThreadId) -> Option<nudges::Nudge> {
    let conn = db.conn();
    let mut row = query::thread_summary(&conn, thread).unwrap();
    nudges::mark(&conn, std::slice::from_mut(&mut row), now_millis()).unwrap();
    row.nudge
}

fn kind(db: &Db, thread: ThreadId) -> Option<NudgeKind> {
    nudge(db, thread).map(|n| n.kind)
}

/// One account that has written to Maya before, and a conversation of
/// `emails` in it.
fn alone(emails: &[Email]) -> (Db, ThreadId) {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "alex");
    add(&db, a, "before", &[WROTE_HER]);
    let thread = add(&db, a, "t", emails);
    (db, thread)
}

#[test]
fn a_question_waits_on_whoever_was_asked() {
    let (db, thread) = alone(&[RECEIVED]);
    assert_eq!(kind(&db, thread), Some(NudgeKind::Reply));
    assert_eq!(list(&db, AccountFilter::All, MailView::ToReply), [thread]);
    assert!(list(&db, AccountFilter::All, MailView::Waiting).is_empty());

    let (db, thread) = alone(&[SENT]);
    assert_eq!(kind(&db, thread), Some(NudgeKind::Waiting));
    assert_eq!(list(&db, AccountFilter::All, MailView::Waiting), [thread]);
    assert!(list(&db, AccountFilter::All, MailView::ToReply).is_empty());
}

#[test]
fn any_later_email_ends_it_but_a_draft_doesnt() {
    let (db, thread) = alone(&[
        RECEIVED,
        Email {
            text: "It does.",
            days: 1,
            ..SENT
        },
    ]);
    assert_eq!(kind(&db, thread), None, "answered");

    let (db, thread) = alone(&[
        SENT,
        Email {
            text: "It does.",
            days: 1,
            ..RECEIVED
        },
    ]);
    assert_eq!(kind(&db, thread), None, "they answered");

    let (db, thread) = alone(&[
        RECEIVED,
        Email {
            days: 1,
            labels: &["DRAFT"],
            ..SENT
        },
    ]);
    assert_eq!(kind(&db, thread), Some(NudgeKind::Reply), "only a draft");
}

#[test]
fn the_last_word_isnt_a_question() {
    for email in [RECEIVED, SENT] {
        let (db, thread) = alone(&[Email {
            text: "Sounds good, see you then.",
            ..email
        }]);
        assert_eq!(kind(&db, thread), None);
    }
}

#[test]
fn it_waits_a_few_days_and_then_ages_out() {
    for (email, days, expected) in [
        (RECEIVED, 2, false),
        (RECEIVED, 3, true),
        (RECEIVED, 13, true),
        (RECEIVED, 15, false),
        (SENT, 4, false),
        (SENT, 5, true),
        (SENT, 20, true),
        (SENT, 22, false),
    ] {
        let (db, thread) = alone(&[Email { days, ..email }]);
        assert_eq!(nudge(&db, thread).is_some(), expected, "{days} days");
    }
}

#[test]
fn only_direct_mail_between_people_counts() {
    let quiet = [
        (
            "only copied",
            Email {
                to: "Sam <sam@okafor.example>",
                cc: "alex@x.example",
                ..RECEIVED
            },
        ),
        (
            "many people",
            Email {
                cc: "a@y.example, b@y.example, c@y.example, d@y.example",
                ..RECEIVED
            },
        ),
        (
            "a stranger",
            Email {
                from: "Pat <pat@stranger.example>",
                ..RECEIVED
            },
        ),
        (
            "a program",
            Email {
                from: "no-reply@harborbank.example",
                ..RECEIVED
            },
        ),
        (
            "a mailing list",
            Email {
                list: true,
                ..RECEIVED
            },
        ),
        (
            "a calendar answer",
            Email {
                subject: "Accepted: Lisbon",
                ..RECEIVED
            },
        ),
        (
            "in Spam",
            Email {
                labels: &["SPAM"],
                ..RECEIVED
            },
        ),
        (
            "in Trash",
            Email {
                labels: &["TRASH"],
                ..RECEIVED
            },
        ),
        (
            "asked a crowd",
            Email {
                cc: "a@y.example, b@y.example",
                ..SENT
            },
        ),
        (
            "asked a department",
            Email {
                to: "support@y.example",
                ..SENT
            },
        ),
        (
            "a note to yourself",
            Email {
                to: "alex@x.example",
                ..SENT
            },
        ),
    ];
    for (why, email) in quiet {
        let (db, thread) = alone(&[email]);
        assert_eq!(kind(&db, thread), None, "{why}");
    }
}

#[test]
fn the_body_decides_once_its_downloaded() {
    let (db, thread) = alone(&[Email {
        text: "Hi Alex, the photos are up. On Monday I",
        ..RECEIVED
    }]);
    assert_eq!(kind(&db, thread), None);
    let message = query::thread_detail(&db.conn(), thread).unwrap().messages[0].id;
    let body = |text: &str| StoredBody {
        text: Some(text.into()),
        html: None,
    };
    store::set_body(
        &mut db.conn(),
        message,
        &body(&format!("Hi Alex,\n\n{ASK}")),
        &[],
    )
    .unwrap();
    assert_eq!(kind(&db, thread), Some(NudgeKind::Reply));
    // A question in the email being answered isn't this one's.
    let quoted = format!("The photos are up.\n\nOn Mon, Alex wrote:\n> {ASK}");
    store::set_body(&mut db.conn(), message, &body(&quoted), &[]).unwrap();
    assert_eq!(kind(&db, thread), None);
}

#[test]
fn a_muted_conversation_never_nudges() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "alex");
    let labels = [IncomingLabel {
        gmail_label_id: "Label_1".into(),
        name: mail_core::mute::LABEL.into(),
        kind: LabelKind::User,
        color_bg: None,
        color_fg: None,
        list_visibility: "labelShow".into(),
        message_visibility: "show".into(),
    }];
    store::sync_labels(&mut db.conn(), a, &labels).unwrap();
    add(&db, a, "before", &[WROTE_HER]);
    let thread = add(
        &db,
        a,
        "t",
        &[Email {
            labels: &["INBOX", "Label_1"],
            ..RECEIVED
        }],
    );
    assert_eq!(kind(&db, thread), None);
}

#[test]
fn dismissing_lasts_until_a_new_email_and_can_be_undone() {
    let (db, thread) = alone(&[RECEIVED]);
    let message = nudge(&db, thread).unwrap().message_id;
    nudges::dismiss(&db.conn(), message, true, now_millis()).unwrap();
    assert_eq!(kind(&db, thread), None);
    assert!(list(&db, AccountFilter::All, MailView::ToReply).is_empty());

    nudges::dismiss(&db.conn(), message, false, now_millis()).unwrap();
    assert_eq!(kind(&db, thread), Some(NudgeKind::Reply));

    // Another email with a question of its own nudges again.
    nudges::dismiss(&db.conn(), message, true, now_millis()).unwrap();
    let account = query::thread_summary(&db.conn(), thread)
        .unwrap()
        .account_id;
    let again = add(
        &db,
        account,
        "t",
        &[
            RECEIVED,
            Email {
                days: 3,
                ..RECEIVED
            },
        ],
    );
    assert_eq!(again, thread);
    assert_eq!(kind(&db, thread), Some(NudgeKind::Reply));
}

/// Two accounts hold conversations with the same Gmail IDs: each counts,
/// lists and dismisses on its own.
#[test]
fn accounts_are_kept_apart() {
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "alex"), add_account(&db, "work"));
    add(&db, a, "before", &[WROTE_HER]);
    let in_a = add(&db, a, "t", &[RECEIVED]);
    let to_b = Email {
        to: "work@x.example",
        ..RECEIVED
    };
    let in_b = add(&db, b, "t", &[to_b]);
    let only = |id| AccountFilter::Only(vec![id]);
    let counts = || nudges::counts(&db.conn(), &AccountFilter::All, now_millis()).unwrap();
    let one = |account_id| NudgeCount {
        account_id,
        reply: 1,
        waiting: 0,
    };
    assert_eq!(list(&db, only(a), MailView::ToReply), [in_a]);
    assert_eq!(list(&db, only(b), MailView::ToReply), [in_b]);
    assert_eq!(list(&db, AccountFilter::All, MailView::ToReply).len(), 2);
    assert!(list(&db, AccountFilter::Only(vec![]), MailView::ToReply).is_empty());
    assert_eq!(counts(), [one(a), one(b)]);

    let message = nudge(&db, in_a).unwrap().message_id;
    nudges::dismiss(&db.conn(), message, true, now_millis()).unwrap();
    assert_eq!(counts(), [one(b)]);

    // Mail between the person's own accounts isn't waiting on anyone.
    let own = add(
        &db,
        a,
        "own",
        &[Email {
            to: "work@x.example",
            ..SENT
        }],
    );
    assert_eq!(kind(&db, own), None);
}

#[test]
fn each_kind_has_its_own_switch() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "alex");
    add(&db, a, "before", &[WROTE_HER]);
    let (received, sent) = (add(&db, a, "r", &[RECEIVED]), add(&db, a, "s", &[SENT]));
    for (reply, waiting) in [(true, true), (true, false), (false, true), (false, false)] {
        let nudges = NudgeSettings { reply, waiting };
        let all = AppSettings {
            nudges,
            ..AppSettings::default()
        };
        settings::save(&db.conn(), &all).unwrap();
        assert_eq!(nudge(&db, received).is_some(), reply);
        assert_eq!(nudge(&db, sent).is_some(), waiting);
        let listed = |view| !list(&db, AccountFilter::All, view).is_empty();
        assert_eq!(listed(MailView::ToReply), reply);
        assert_eq!(listed(MailView::Waiting), waiting);
    }
}
