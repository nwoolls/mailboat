//! Saved searches: what a folder's search lists from the cache, its count,
//! and how folders are kept. All mail here is made up.

use mail_core::db::store::{self, IncomingLabel, IncomingMessage, IncomingThread};
use mail_core::db::{accounts, query, Db};
use mail_core::model::*;
use mail_core::saved_searches::{self, CountShown, SavedSearchInput};

fn add_account(db: &Db, sub: &str) -> AccountId {
    accounts::upsert(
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
    .id
}

fn label(id: &str, name: &str, kind: LabelKind) -> IncomingLabel {
    IncomingLabel {
        gmail_label_id: id.into(),
        name: name.into(),
        kind,
        color_bg: None,
        color_fg: None,
        list_visibility: "labelShow".into(),
        message_visibility: "show".into(),
    }
}

/// System labels plus one user label, `Label_1`, named `waiting`.
fn labels(db: &Db, account: AccountId, waiting: &str) {
    let mut all: Vec<IncomingLabel> = ["INBOX", "UNREAD", "STARRED", "SENT", "TRASH"]
        .iter()
        .map(|id| label(id, id, LabelKind::System))
        .collect();
    all.push(label("Label_1", waiting, LabelKind::User));
    store::sync_labels(&mut db.conn(), account, &all).unwrap();
}

fn put(db: &Db, account: AccountId, id: &str, from: &str, date: i64, labels: &[&str]) -> ThreadId {
    put_named(db, account, id, "Maya Chen", from, date, labels)
}

fn put_named(
    db: &Db,
    account: AccountId,
    id: &str,
    name: &str,
    from: &str,
    date: i64,
    labels: &[&str],
) -> ThreadId {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: id.into(),
            messages: vec![IncomingMessage {
                gmail_message_id: format!("m-{id}"),
                label_ids: labels.iter().map(|l| l.to_string()).collect(),
                internal_date: date,
                snippet: String::new(),
                subject: format!("Subject {id}"),
                from: Some(Address {
                    name: Some(name.into()),
                    email: from.into(),
                }),
                ..Default::default()
            }],
        },
    )
    .unwrap()
}

fn shown(db: &Db, accounts: AccountFilter, query: &str) -> Vec<String> {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts,
            view: MailView::SavedSearchDraft {
                query: query.into(),
            },
            cursor: None,
            limit: 50,
        },
    )
    .unwrap()
    .threads
    .into_iter()
    .map(|t| t.subject)
    .collect()
}

fn count(db: &Db, accounts: &AccountFilter, query: &str, unread_only: bool) -> Option<u32> {
    query::saved_search_count(&db.conn(), accounts, query, unread_only).unwrap()
}

#[test]
fn an_inbox_and_label_folder_drops_what_is_archived() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(
        &db,
        a,
        "t1",
        "maya@x.example",
        3_000,
        &["INBOX", "Label_1", "UNREAD"],
    );
    put(&db, a, "t2", "maya@x.example", 2_000, &["Label_1"]);
    put(&db, a, "t3", "maya@x.example", 1_000, &["INBOX"]);
    put(&db, a, "t4", "maya@x.example", 4_000, &["INBOX", "Label_1"]);

    let q = "in:inbox label:Waiting";
    assert_eq!(
        shown(&db, AccountFilter::All, q),
        ["Subject t4", "Subject t1"]
    );
    assert_eq!(count(&db, &AccountFilter::All, q, true), Some(1));
    assert_eq!(count(&db, &AccountFilter::All, q, false), Some(2));

    // Archived (out of the Inbox): off the list, though the label stays.
    put(
        &db,
        a,
        "t1",
        "maya@x.example",
        3_000,
        &["Label_1", "UNREAD"],
    );
    assert_eq!(shown(&db, AccountFilter::All, q), ["Subject t4"]);
    assert_eq!(count(&db, &AccountFilter::All, q, true), Some(0));
}

#[test]
fn a_label_is_matched_by_name_in_each_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    // The same name, written differently; the same Gmail label ID too.
    labels(&db, a, "On hold");
    labels(&db, b, "on hold");
    put(&db, a, "t1", "maya@x.example", 2_000, &["INBOX", "Label_1"]);
    put(
        &db,
        b,
        "t1",
        "priya@x.example",
        1_000,
        &["INBOX", "Label_1"],
    );

    for q in ["label:on-hold", r#"label:"On hold""#] {
        assert_eq!(shown(&db, AccountFilter::All, q).len(), 2, "{q}");
        assert_eq!(
            shown(&db, AccountFilter::Only(vec![b]), q),
            ["Subject t1"],
            "{q}"
        );
    }
    let only_a = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::Only(vec![a]),
            view: MailView::SavedSearchDraft {
                query: "label:on-hold".into(),
            },
            cursor: None,
            limit: 50,
        },
    )
    .unwrap();
    assert!(only_a.threads.iter().all(|t| t.account_id == a));
    // A label no account has matches nothing.
    assert!(shown(&db, AccountFilter::All, "label:nowhere").is_empty());
}

#[test]
fn trash_is_left_out_unless_asked_for() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(&db, a, "t1", "maya@x.example", 2_000, &["TRASH", "STARRED"]);
    put(&db, a, "t2", "maya@x.example", 1_000, &["STARRED"]);

    assert_eq!(shown(&db, AccountFilter::All, "is:starred"), ["Subject t2"]);
    assert_eq!(
        shown(&db, AccountFilter::All, "is:starred in:trash"),
        ["Subject t1"]
    );
    assert_eq!(
        shown(&db, AccountFilter::All, "is:starred in:anywhere").len(),
        2
    );
}

#[test]
fn from_unread_and_negation() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(&db, a, "t1", "maya@x.example", 3_000, &["INBOX", "UNREAD"]);
    put(&db, a, "t2", "priya@x.example", 2_000, &["INBOX"]);
    put(&db, a, "t3", "a@x.example", 1_000, &["SENT"]);

    assert_eq!(shown(&db, AccountFilter::All, "from:maya@"), ["Subject t1"]);
    // The sender's name counts too, and case doesn't.
    assert_eq!(shown(&db, AccountFilter::All, "from:CHEN").len(), 3);
    assert_eq!(shown(&db, AccountFilter::All, "from:me"), ["Subject t3"]);
    assert_eq!(
        shown(&db, AccountFilter::All, "in:inbox is:unread"),
        ["Subject t1"]
    );
    assert_eq!(
        shown(&db, AccountFilter::All, "in:inbox is:read"),
        ["Subject t2"]
    );
    assert_eq!(
        shown(&db, AccountFilter::All, "in:inbox -from:maya@"),
        ["Subject t2"]
    );
    // A `%` is a character to find, not a wildcard.
    assert!(shown(&db, AccountFilter::All, "from:%").is_empty());
}

#[test]
fn a_search_only_gmail_can_answer_lists_its_hits_and_has_no_count() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    let t1 = put(&db, a, "t1", "maya@x.example", 2_000, &["INBOX"]);
    put(&db, a, "t2", "maya@x.example", 1_000, &["INBOX"]);
    let q = "has:attachment larger:5M";
    assert!(shown(&db, AccountFilter::All, q).is_empty());
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id) VALUES (?1, ?2, ?3)",
            rusqlite::params![a, query::search_key(q, false), t1],
        )
        .unwrap();
    assert_eq!(shown(&db, AccountFilter::All, q), ["Subject t1"]);
    assert_eq!(count(&db, &AccountFilter::All, q, true), None);
}

fn input(name: &str, query: &str, account: Option<AccountId>) -> SavedSearchInput {
    SavedSearchInput {
        name: name.into(),
        query: query.into(),
        account,
    }
}

#[test]
fn folders_are_saved_ordered_and_deleted_with_undo() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let conn = db.conn();
    let waiting =
        saved_searches::create(&conn, &input(" Waiting ", "in:inbox  label:Waiting", None))
            .unwrap();
    assert_eq!(waiting.name, "Waiting");
    assert_eq!(
        waiting.query, "in:inbox  label:Waiting",
        "trimmed, spaces kept"
    );
    assert!(waiting.local);
    assert_eq!(waiting.count, CountShown::Unread);
    let gmail = saved_searches::create(&conn, &input("Big", "larger:5M", Some(a))).unwrap();
    assert!(!gmail.local);

    // The same search can be saved again: each is opened by its ID.
    let again =
        saved_searches::create(&conn, &input("Again", "in:inbox  label:Waiting", None)).unwrap();
    saved_searches::delete(&conn, again.id).unwrap();
    saved_searches::create(
        &conn,
        &input("Waiting (a)", "in:inbox label:Waiting", Some(a)),
    )
    .unwrap();
    for bad in [
        input("", "x", None),
        input("x", "  ", None),
        input("x", "y", Some(AccountId(99))),
    ] {
        assert!(saved_searches::create(&conn, &bad).is_err());
    }

    let names = |c: &rusqlite::Connection| -> Vec<String> {
        saved_searches::list(c)
            .unwrap()
            .into_iter()
            .map(|f| f.name)
            .collect()
    };
    assert_eq!(names(&conn), ["Waiting", "Big", "Waiting (a)"]);
    saved_searches::move_by_one(&conn, gmail.id, true).unwrap();
    assert_eq!(names(&conn), ["Big", "Waiting", "Waiting (a)"]);
    // Nothing above the first.
    saved_searches::move_by_one(&conn, gmail.id, true).unwrap();
    assert_eq!(names(&conn), ["Big", "Waiting", "Waiting (a)"]);

    let renamed = saved_searches::rename(&conn, waiting.id, "Pending").unwrap();
    assert_eq!(renamed.name, "Pending");
    let counted = saved_searches::set_count(&conn, waiting.id, CountShown::All).unwrap();
    assert_eq!(counted.count, CountShown::All);

    let deleted = saved_searches::delete(&conn, waiting.id).unwrap();
    assert_eq!(names(&conn), ["Big", "Waiting (a)"]);
    saved_searches::restore(&conn, &deleted).unwrap();
    assert_eq!(names(&conn), ["Big", "Pending", "Waiting (a)"]);
    assert_eq!(saved_searches::get(&conn, waiting.id).unwrap(), deleted);

    // A folder for one account goes with it.
    drop(conn);
    accounts::remove(&db.conn(), a).unwrap();
    assert_eq!(names(&db.conn()), ["Pending"]);
}

#[test]
fn counts_follow_each_folders_choice() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(
        &db,
        a,
        "t1",
        "maya@x.example",
        2_000,
        &["INBOX", "Label_1", "UNREAD"],
    );
    put(&db, a, "t2", "maya@x.example", 1_000, &["INBOX", "Label_1"]);
    let conn = db.conn();
    let unread = saved_searches::create(&conn, &input("Unread", "label:Waiting", None)).unwrap();
    let all = saved_searches::create(&conn, &input("All", "in:inbox label:Waiting", None)).unwrap();
    saved_searches::set_count(&conn, all.id, CountShown::All).unwrap();
    let none = saved_searches::create(&conn, &input("None", "in:inbox", None)).unwrap();
    saved_searches::set_count(&conn, none.id, CountShown::None).unwrap();
    saved_searches::create(&conn, &input("Gmail", "has:attachment", None)).unwrap();

    let counts: Vec<(SavedSearchId, u32)> = saved_searches::counts(&conn)
        .unwrap()
        .into_iter()
        .map(|c| (c.id, c.count))
        .collect();
    assert_eq!(counts, [(unread.id, 1), (all.id, 2)]);
}

#[test]
fn case_is_ignored_beyond_ascii_in_from() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put_named(
        &db,
        a,
        "t1",
        "Élodie Martin",
        "elodie@x.example",
        1_000,
        &["INBOX"],
    );
    for q in ["from:élodie", "from:ÉLODIE", "from:Élodie"] {
        assert_eq!(shown(&db, AccountFilter::All, q), ["Subject t1"], "{q}");
    }
}

#[test]
fn in_anywhere_over_every_account_counts_every_conversation() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(&db, a, "t1", "maya@x.example", 2_000, &["INBOX", "UNREAD"]);
    put(&db, a, "t2", "maya@x.example", 1_000, &["TRASH"]);
    // No condition at all: still a query, and the list agrees.
    assert_eq!(
        count(&db, &AccountFilter::All, "in:anywhere", false),
        Some(2)
    );
    assert_eq!(
        count(&db, &AccountFilter::All, "in:anywhere", true),
        Some(1)
    );
    assert_eq!(shown(&db, AccountFilter::All, "in:anywhere").len(), 2);
}

#[test]
fn undo_puts_it_back_in_its_place_once() {
    let db = Db::open_in_memory().unwrap();
    add_account(&db, "a");
    let conn = db.conn();
    let order = |c: &rusqlite::Connection| -> Vec<(String, i64)> {
        saved_searches::list(c)
            .unwrap()
            .into_iter()
            .map(|f| (f.name, f.position))
            .collect()
    };
    let one = saved_searches::create(&conn, &input("One", "in:inbox", None)).unwrap();
    saved_searches::create(&conn, &input("Two", "is:starred", None)).unwrap();
    let three = saved_searches::create(&conn, &input("Three", "from:maya", None)).unwrap();
    let deleted = saved_searches::delete(&conn, one.id).unwrap();
    // Three moves into the place One left, then Undo: One is first again.
    saved_searches::move_by_one(&conn, three.id, true).unwrap();
    saved_searches::restore(&conn, &deleted).unwrap();
    let once = order(&conn);
    assert_eq!(
        once.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(),
        ["One", "Three", "Two"]
    );
    // Undo again changes nothing, positions included.
    saved_searches::restore(&conn, &deleted).unwrap();
    assert_eq!(order(&conn), once);
}

#[test]
fn a_saved_search_is_opened_by_its_id_and_lists_its_current_text() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    labels(&db, a, "Waiting");
    put(&db, a, "t1", "maya@x.example", 2_000, &["INBOX"]);
    put(&db, a, "t2", "priya@x.example", 1_000, &["INBOX"]);
    let saved = saved_searches::create(&db.conn(), &input("Maya", "from:maya@", None)).unwrap();
    let by_id = |db: &Db, id: SavedSearchId| -> Vec<String> {
        query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: MailView::SavedSearch { id },
                cursor: None,
                limit: 50,
            },
        )
        .unwrap()
        .threads
        .into_iter()
        .map(|t| t.subject)
        .collect()
    };
    assert_eq!(by_id(&db, saved.id), ["Subject t1"]);
    saved_searches::set_search(&db.conn(), saved.id, "from:priya@", None).unwrap();
    assert_eq!(
        by_id(&db, saved.id),
        ["Subject t2"],
        "the same view, its new text"
    );
    saved_searches::delete(&db.conn(), saved.id).unwrap();
    assert!(by_id(&db, saved.id).is_empty(), "gone: nothing listed");
}

#[test]
fn a_search_keeps_its_spaces_inside_quotes() {
    let db = Db::open_in_memory().unwrap();
    add_account(&db, "a");
    let saved = saved_searches::create(
        &db.conn(),
        &input(" On hold ", r#"  label:"On  hold"  "#, None),
    )
    .unwrap();
    assert_eq!(saved.name, "On hold");
    assert_eq!(saved.query, r#"label:"On  hold""#);
}

#[test]
fn rename_and_a_new_search_each_change_only_their_part() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let conn = db.conn();
    let saved = saved_searches::create(&conn, &input("Waiting", "in:inbox", None)).unwrap();
    // Another copy of the app changes the search meanwhile; the rename
    // keeps it.
    saved_searches::set_search(&conn, saved.id, "from:maya", Some(a)).unwrap();
    let renamed = saved_searches::rename(&conn, saved.id, "Maya").unwrap();
    assert_eq!(
        (
            renamed.name.as_str(),
            renamed.query.as_str(),
            renamed.account
        ),
        ("Maya", "from:maya", Some(a))
    );
    let changed = saved_searches::set_search(&conn, saved.id, "is:starred", None).unwrap();
    assert_eq!(
        (
            changed.name.as_str(),
            changed.query.as_str(),
            changed.account
        ),
        ("Maya", "is:starred", None)
    );
    assert!(saved_searches::set_search(&conn, saved.id, &"x".repeat(1001), None).is_err());
    assert!(saved_searches::rename(&conn, saved.id, "  ").is_err());
}

#[test]
fn a_saved_search_for_one_account_lists_only_its_mail_whatever_is_asked() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    labels(&db, a, "Waiting");
    labels(&db, b, "Waiting");
    put(&db, a, "t1", "maya@x.example", 2_000, &["INBOX"]);
    put(&db, b, "t2", "maya@x.example", 1_000, &["INBOX"]);
    let saved = saved_searches::create(&db.conn(), &input("Inbox", "in:inbox", Some(b))).unwrap();
    let shown = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::SavedSearch { id: saved.id },
            cursor: None,
            limit: 50,
        },
    )
    .unwrap();
    assert_eq!(shown.threads.len(), 1);
    assert_eq!(shown.threads[0].account_id, b);
}

/// A search that names its own accounts is kept for every account, whatever
/// account it's saved or edited with, so the stored account can't narrow
/// its `account:` terms down to nothing.
#[test]
fn a_search_naming_accounts_is_kept_for_every_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let conn = db.conn();
    let saved =
        saved_searches::create(&conn, &input("Work", "account:work invoice", Some(a))).unwrap();
    assert_eq!(saved.account, None);
    let edited = saved_searches::set_search(&conn, saved.id, "invoice", Some(a)).unwrap();
    assert_eq!(edited.account, Some(a));
    let edited =
        saved_searches::set_search(&conn, saved.id, "-account:home invoice", Some(a)).unwrap();
    assert_eq!(edited.account, None);
    // An `account:` Gmail reads as words (next to an OR) doesn't count.
    let other =
        saved_searches::create(&conn, &input("Either", "x OR account:work", Some(a))).unwrap();
    assert_eq!(other.account, Some(a));
}
