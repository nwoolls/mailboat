//! The search box's matching and order: a quoted phrase is a phrase, words
//! match whole (the last one as a prefix too), and conversations matched by
//! their subject or people come before those matched only in the text.

use mail_core::db::store::{self, IncomingMessage, IncomingThread};
use mail_core::db::{accounts, local_search, query, Db};
use mail_core::model::*;

fn add_account(db: &Db) -> Account {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-a",
            email: "maya@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
}

fn add(db: &Db, account: AccountId, id: &str, from: &str, subject: &str, snippet: &str, date: i64) {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: id.into(),
            messages: vec![IncomingMessage {
                gmail_message_id: id.into(),
                label_ids: vec!["INBOX".into()],
                internal_date: date,
                snippet: snippet.into(),
                subject: subject.into(),
                from: Some(Address {
                    name: Some(from.into()),
                    email: format!("{}@x.example", from.to_lowercase().replace(' ', ".")),
                }),
                ..Default::default()
            }],
        },
    )
    .unwrap();
}

fn search_page(db: &Db, text: &str, cursor: Option<ListCursor>, limit: u32) -> ThreadPage {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::Search {
                text: text.into(),
                with_spam_trash: false,
            },
            cursor,
            limit,
        },
    )
    .unwrap()
}

fn subjects(page: &ThreadPage) -> Vec<String> {
    page.threads.iter().map(|t| t.subject.clone()).collect()
}

fn search(db: &Db, text: &str) -> Vec<String> {
    subjects(&search_page(db, text, None, 50))
}

#[test]
fn a_quoted_phrase_matches_only_its_words_side_by_side() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(
        &db,
        a,
        "t1",
        "Priya Raman",
        "Change control for the May release",
        "Attached.",
        1_000,
    );
    add(
        &db,
        a,
        "t2",
        "Jordan Park",
        "Sale ends soon",
        "Change your settings. You're in control.",
        2_000,
    );
    add(
        &db,
        a,
        "t3",
        "Jordan Park",
        "Weekly notes",
        "Three changes to the controls.",
        3_000,
    );

    assert_eq!(
        search(&db, "\"change control\""),
        vec!["Change control for the May release"]
    );
    // Without quotes both words must be there, anywhere.
    assert_eq!(
        search(&db, "change control"),
        vec!["Change control for the May release", "Sale ends soon"]
    );
}

#[test]
fn words_match_whole_except_the_last_one() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(
        &db,
        a,
        "t1",
        "Priya Raman",
        "Weekly notes",
        "Three changes to the controls.",
        1_000,
    );

    // "change" no longer finds "changes" once another word follows it.
    assert_eq!(search(&db, "change controls"), Vec::<String>::new());
    // The last word, still being typed, matches as a prefix.
    assert_eq!(search(&db, "changes contr"), vec!["Weekly notes"]);
    // Not when it's quoted: a phrase is exact.
    assert_eq!(search(&db, "\"contr\""), Vec::<String>::new());
}

#[test]
fn quotes_and_operators_in_the_text_are_never_fts_syntax() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(
        &db,
        a,
        "t1",
        "Priya Raman",
        "Notes",
        "Plans OR ideas NEAR here",
        1_000,
    );

    // None of these may fail to parse.
    for text in [
        "\"",
        "\"\"",
        "a\"b OR",
        "OR",
        "\"unclosed phrase",
        "NEAR(",
        "*",
        "subject:notes",
    ] {
        search(&db, text);
    }
    assert_eq!(search(&db, "\"ideas NEAR\""), vec!["Notes"]);
    assert_eq!(search(&db, "\"plans or"), vec!["Notes"]);
}

#[test]
fn subject_and_sender_matches_come_first_newest_first_within_each() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(
        &db,
        a,
        "t1",
        "Priya Raman",
        "Change control: June",
        "Attached.",
        1_000,
    );
    add(
        &db,
        a,
        "t2",
        "Jordan Park",
        "Promo",
        "Change control is our motto.",
        5_000,
    );
    add(
        &db,
        a,
        "t3",
        "Change Control Board",
        "Minutes",
        "Attached.",
        2_000,
    );
    add(
        &db,
        a,
        "t4",
        "Jordan Park",
        "Weekly",
        "On change control.",
        4_000,
    );
    add(
        &db,
        a,
        "t5",
        "Priya Raman",
        "Change control: July",
        "Attached.",
        3_000,
    );

    assert_eq!(
        search(&db, "\"change control\""),
        vec![
            "Change control: July",
            "Minutes",
            "Change control: June",
            "Promo",
            "Weekly"
        ]
    );
}

#[test]
fn a_ranked_search_pages_through_every_row_once_in_order() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    for i in 0..9 {
        let subject = if i % 3 == 0 {
            format!("Budget {i}")
        } else {
            format!("Note {i}")
        };
        let snippet = if i % 3 == 0 {
            "Attached."
        } else {
            "About the budget."
        };
        // Two rows share a date, so the id breaks the tie.
        add(
            &db,
            a,
            &format!("t{i}"),
            "Priya Raman",
            &subject,
            snippet,
            1_000 + (i / 2) as i64,
        );
    }
    let all = search(&db, "budget");
    assert_eq!(all.len(), 9);
    assert!(all[..3].iter().all(|s| s.starts_with("Budget")));

    let mut paged = Vec::new();
    let mut cursor = None;
    loop {
        let page = search_page(&db, "budget", cursor, 2);
        paged.extend(subjects(&page));
        match page.next_cursor {
            Some(next) => {
                assert!(next.rank.is_some());
                cursor = Some(next);
            }
            None => break,
        }
    }
    assert_eq!(paged, all);
}

#[test]
fn other_views_page_without_a_rank() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(&db, a, "t1", "Priya Raman", "One", "", 1_000);
    add(&db, a, "t2", "Priya Raman", "Two", "", 2_000);
    let page = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::System {
                label: SystemLabel::Inbox,
            },
            cursor: None,
            limit: 1,
        },
    )
    .unwrap();
    assert_eq!(page.next_cursor.unwrap().rank, None);
}

/// A conversation of several emails: `(id, subject, snippet, date, label)`.
fn add_emails(db: &Db, account: AccountId, id: &str, emails: &[(&str, &str, &str, i64, &str)]) {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: id.into(),
            messages: emails
                .iter()
                .map(|(m, subject, snippet, date, label)| IncomingMessage {
                    gmail_message_id: (*m).into(),
                    label_ids: vec![(*label).into()],
                    internal_date: *date,
                    snippet: (*snippet).into(),
                    subject: (*subject).into(),
                    from: Some(Address {
                        name: Some("Jordan Park".into()),
                        email: "jordan@x.example".into(),
                    }),
                    ..Default::default()
                })
                .collect(),
        },
    )
    .unwrap();
}

#[test]
fn ai_apps_page_a_ranked_search_by_visible_date_in_one_account_with_gmails_hits() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    let b = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: "sub-b",
            email: "priya@x.example",
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    // A subject match whose newer email, in Trash, is left out of its date.
    add_emails(
        &db,
        a,
        "t1",
        &[
            ("m1", "Budget review", "Attached.", 1_000, "INBOX"),
            (
                "m1b",
                "Re: Budget review",
                "About the budget.",
                9_000,
                "TRASH",
            ),
        ],
    );
    add_emails(
        &db,
        a,
        "t2",
        &[("m2", "Notes", "About the budget.", 2_000, "INBOX")],
    );
    add_emails(
        &db,
        a,
        "t3",
        &[("m3", "Budget plan", "Attached.", 1_500, "INBOX")],
    );
    // Found by Gmail alone: nothing in the cache matches.
    add_emails(
        &db,
        a,
        "t4",
        &[("m4", "Numbers", "Attached.", 5_000, "INBOX")],
    );
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id)
             SELECT ?1, ?2, id FROM threads WHERE account_id = ?1 AND gmail_thread_id = 't4'",
            rusqlite::params![a, query::search_key("budget", false)],
        )
        .unwrap();
    // Another account's match, newer than them all, isn't asked for.
    add_emails(
        &db,
        b,
        "t5",
        &[("m5", "Budget", "Attached.", 8_000, "INBOX")],
    );

    let mut paged = Vec::new();
    let mut cursor = None;
    loop {
        let page = query::list_threads_outside_spam_trash(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::Only(vec![a]),
                view: MailView::Search {
                    text: "budget".into(),
                    with_spam_trash: false,
                },
                cursor,
                limit: 1,
            },
        )
        .unwrap();
        paged.extend(
            page.threads
                .iter()
                .map(|t| (t.subject.clone(), t.last_message_at)),
        );
        match page.next_cursor {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    let expected = [
        ("Budget plan", 1_500),
        ("Budget review", 1_000),
        ("Numbers", 5_000),
        ("Notes", 2_000),
    ];
    assert_eq!(paged, expected.map(|(s, d)| (s.to_string(), d)).to_vec());
}

#[test]
fn odd_cursors_and_control_characters_are_harmless() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db).id;
    add(
        &db,
        a,
        "t1",
        "Priya Raman",
        "Budget plan",
        "Attached.",
        1_000,
    );
    add(
        &db,
        a,
        "t2",
        "Priya Raman",
        "Notes",
        "About the budget plan.",
        2_000,
    );

    // The lowest values a token can carry don't overflow: the cursor is
    // before nothing in group 0, so the page is group 1.
    let cursor = ListCursor {
        last_message_at: i64::MIN,
        thread_id: ThreadId(i64::MIN),
        rank: Some(0),
    };
    assert_eq!(
        subjects(&search_page(&db, "budget", Some(cursor), 50)),
        vec!["Notes"]
    );
    // SQLite refuses a NUL in an FTS query; it's a space here.
    assert_eq!(search(&db, "budget\0plan"), vec!["Budget plan", "Notes"]);
    assert_eq!(
        search(&db, "\"budget\0plan\""),
        vec!["Budget plan", "Notes"]
    );
}

fn add_named_account(db: &Db, sub: &str, email: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email,
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

fn list(db: &Db, accounts: AccountFilter, view: MailView) -> Vec<String> {
    let mut found = subjects(
        &query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts,
                view,
                cursor: None,
                limit: 50,
            },
        )
        .unwrap(),
    );
    found.sort();
    found
}

fn three_accounts() -> Db {
    let db = Db::open_in_memory().unwrap();
    let home = add_named_account(&db, "sub-home", "alex@rivera.example");
    let work = add_named_account(&db, "sub-work", "alex@northwind.example");
    let club = add_named_account(&db, "sub-club", "alex@runclub.example");
    add(
        &db,
        home,
        "t1",
        "Maya Chen",
        "Home invoice",
        "Due soon.",
        1_000,
    );
    add(
        &db,
        work,
        "t1",
        "Maya Chen",
        "Work invoice",
        "Due soon.",
        2_000,
    );
    add(
        &db,
        club,
        "t1",
        "Sam Okafor",
        "Club invoice",
        "Due soon.",
        3_000,
    );
    db
}

fn boxed(text: &str) -> MailView {
    MailView::Search {
        text: text.into(),
        with_spam_trash: false,
    }
}

#[test]
fn account_picks_the_accounts_a_search_covers() {
    let db = three_accounts();
    let all = || AccountFilter::All;
    assert_eq!(
        list(&db, all(), boxed("account:northwind invoice")),
        ["Work invoice"]
    );
    // Written twice, either account; case doesn't matter.
    assert_eq!(
        list(
            &db,
            all(),
            boxed("invoice ACCOUNT:northwind account:Rivera")
        ),
        ["Home invoice", "Work invoice"]
    );
    // `-account:` leaves one out: two of three.
    assert_eq!(
        list(&db, all(), boxed("-account:runclub invoice")),
        ["Home invoice", "Work invoice"]
    );
    // Alone, it lists the account's mail, as All Mail does.
    assert_eq!(list(&db, all(), boxed("account:runclub")), ["Club invoice"]);
    // A piece no account has matches nothing.
    assert!(list(&db, all(), boxed("account:nowhere invoice")).is_empty());
}

#[test]
fn account_only_narrows_the_accounts_asked_for() {
    let db = three_accounts();
    let home = AccountFilter::Only(vec![AccountId(1)]);
    assert!(list(&db, home, boxed("account:northwind invoice")).is_empty());
}

#[test]
fn a_saved_search_with_account_is_answered_by_the_cache() {
    let db = three_accounts();
    let draft = |q: &str| MailView::SavedSearchDraft { query: q.into() };
    assert!(mail_core::db::local_search::parse("account:northwind from:maya").is_some());
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            draft("-account:northwind from:maya")
        ),
        ["Home invoice"]
    );
    assert_eq!(
        query::saved_search_count(
            &db.conn(),
            &AccountFilter::All,
            "account:rivera account:runclub in:inbox",
            false
        )
        .unwrap(),
        Some(2)
    );
    // Gmail's part (a word) still searches; the account narrows it.
    assert_eq!(
        list(&db, AccountFilter::All, draft("account:rivera invoice")),
        ["Home invoice"]
    );
}

#[test]
fn a_whole_address_picks_that_account_only() {
    let db = three_accounts();
    let other = add_named_account(&db, "sub-other", "malex@rivera.example");
    add(
        &db,
        other,
        "t1",
        "Maya Chen",
        "Other invoice",
        "Due soon.",
        4_000,
    );
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            boxed("account:alex@rivera.example invoice")
        ),
        ["Home invoice"]
    );
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            boxed("-account:alex@rivera.example invoice")
        ),
        ["Club invoice", "Other invoice", "Work invoice"]
    );
    // A piece still takes in both.
    assert_eq!(
        list(&db, AccountFilter::All, boxed("account:rivera invoice")),
        ["Home invoice", "Other invoice"]
    );
}

/// The desktop takes in Spam and Trash for a search that names them
/// (`search_box_view`); the view as an AI app sends it (Spam and Trash
/// off) never does, whatever its text: a conversation matched only by its
/// trashed reply stays out.
#[test]
fn naming_trash_never_takes_it_in_for_an_ai_app() {
    use mail_core::db::local_search::search_box_view;
    let db = Db::open_in_memory().unwrap();
    let a = add_named_account(&db, "sub-a", "alex@rivera.example");
    store::upsert_thread(
        &mut db.conn(),
        a,
        &IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![
                IncomingMessage {
                    gmail_message_id: "m1".into(),
                    label_ids: vec!["INBOX".into()],
                    internal_date: 1_000,
                    snippet: "Public notes.".into(),
                    subject: "Public notes".into(),
                    ..Default::default()
                },
                IncomingMessage {
                    gmail_message_id: "m2".into(),
                    label_ids: vec!["TRASH".into()],
                    internal_date: 2_000,
                    snippet: "A private keyword.".into(),
                    subject: "Public notes".into(),
                    ..Default::default()
                },
            ],
        },
    )
    .unwrap();
    let text = "in:trash keyword";
    // Gmail matched the conversation (its trashed reply), under either key.
    for with_spam_trash in [false, true] {
        db.conn()
            .execute(
                "INSERT INTO search_hits (account_id, query, thread_id)
                 SELECT ?1, ?2, id FROM threads",
                rusqlite::params![a, query::search_key(text, with_spam_trash)],
            )
            .unwrap();
    }
    let ai = boxed(text);
    assert!(list(&db, AccountFilter::All, ai.clone()).is_empty());
    // The desktop's search, which names Trash, does show it.
    assert_eq!(
        list(&db, AccountFilter::All, search_box_view(ai.clone())),
        ["Public notes"]
    );
    assert_eq!(
        search_box_view(ai),
        MailView::Search {
            text: text.into(),
            with_spam_trash: true
        }
    );
    assert_eq!(search_box_view(boxed("keyword")), boxed("keyword"));
}

/// Text made only of terms the cache answers (`in:`, `is:`, `label:`,
/// `from:`, and the subject and recipient terms tested below) is answered
/// by the cache, as a saved search's is: offline,
/// with nothing from Gmail, it finds what those terms mean rather than
/// emails holding the words ("in", "trash").
#[test]
fn the_box_answers_the_caches_own_terms_from_the_cache() {
    use mail_core::db::local_search::search_box_view;
    let db = Db::open_in_memory().unwrap();
    let a = add_named_account(&db, "sub-a", "alex@rivera.example");
    let email = |id: &str, label: &str, subject: &str, snippet: &str, date: i64| IncomingThread {
        gmail_thread_id: id.into(),
        messages: vec![IncomingMessage {
            gmail_message_id: id.into(),
            label_ids: vec![label.into()],
            internal_date: date,
            snippet: snippet.into(),
            subject: subject.into(),
            from: Some(Address {
                name: Some("Maya Chen".into()),
                email: "maya@x.example".into(),
            }),
            ..Default::default()
        }],
    };
    for t in [
        email("t1", "TRASH", "Old draft", "Thrown away.", 1_000),
        email(
            "t2",
            "INBOX",
            "Words only",
            "Left in trash by mistake.",
            2_000,
        ),
        email("t3", "UNREAD", "Unread one", "Not read yet.", 3_000),
    ] {
        store::upsert_thread(&mut db.conn(), a, &t).unwrap();
    }
    let desktop = |text: &str| list(&db, AccountFilter::All, search_box_view(boxed(text)));
    assert_eq!(desktop("in:trash"), ["Old draft"]);
    assert_eq!(desktop("is:unread from:maya"), ["Unread one"]);
    assert_eq!(desktop("-in:inbox"), ["Unread one"]);
    // With an `account:` term too, which is taken out first.
    assert_eq!(desktop("account:rivera in:trash"), ["Old draft"]);
    assert!(desktop("account:northwind in:trash").is_empty());
    // A word alone is looked for as before.
    assert_eq!(desktop("trash"), ["Words only"]);
    // An AI app's search (Spam and Trash off) never takes in the Trash.
    assert!(list(&db, AccountFilter::All, boxed("in:trash")).is_empty());
    // Settings → Viewing's choice to search Spam and Trash still holds.
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            MailView::Search {
                text: "from:maya".into(),
                with_spam_trash: true,
            }
        ),
        ["Old draft", "Unread one", "Words only"]
    );
    // Listed newest first, with no rank to page by.
    let page = search_page(&db, "from:maya", None, 1);
    assert_eq!(subjects(&page), ["Unread one"]);
    let cursor = page.next_cursor.unwrap();
    assert_eq!(cursor.rank, None);
    assert_eq!(
        subjects(&search_page(&db, "from:maya", Some(cursor), 5)),
        ["Words only"]
    );
}

/// Without Spam and Trash (an AI app's search, or the desktop's by
/// default), the cache's terms are checked only on the emails outside them,
/// as words are: a conversation never matches on its trashed reply alone.
#[test]
fn a_trashed_reply_alone_never_matches_the_caches_terms() {
    let db = Db::open_in_memory().unwrap();
    let a = add_named_account(&db, "sub-a", "alex@rivera.example");
    db.conn()
        .execute(
            "INSERT INTO labels (account_id, gmail_label_id, name, kind)
             VALUES (?1, 'Label_1', 'Projects', 'user')",
            [a],
        )
        .unwrap();
    let from = |name: &str, email: &str| {
        Some(Address {
            name: Some(name.into()),
            email: email.into(),
        })
    };
    store::upsert_thread(
        &mut db.conn(),
        a,
        &IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![
                IncomingMessage {
                    gmail_message_id: "m1".into(),
                    label_ids: vec!["INBOX".into()],
                    internal_date: 1_000,
                    subject: "Plans".into(),
                    from: from("Maya Chen", "maya@x.example"),
                    ..Default::default()
                },
                IncomingMessage {
                    gmail_message_id: "m2".into(),
                    label_ids: vec![
                        "TRASH".into(),
                        "UNREAD".into(),
                        "STARRED".into(),
                        "Label_1".into(),
                    ],
                    internal_date: 2_000,
                    subject: "Plans".into(),
                    from: from("Jordan Park", "jordan@x.example"),
                    to: vec![Address {
                        name: Some("Sam Okafor".into()),
                        email: "sam@x.example".into(),
                    }],
                    cc: vec![Address {
                        name: Some("Priya Raman".into()),
                        email: "priya@x.example".into(),
                    }],
                    ..Default::default()
                },
            ],
        },
    )
    .unwrap();
    let hidden = |text: &str| list(&db, AccountFilter::All, boxed(text));
    for text in [
        "in:trash",
        "from:jordan",
        "is:unread",
        "is:starred",
        "label:projects",
        "cc:priya",
        "to:sam",
    ] {
        assert!(hidden(text).is_empty(), "{text} matched a trashed reply");
    }
    assert_eq!(hidden("from:maya in:inbox"), ["Plans"]);
    assert_eq!(hidden("is:read"), ["Plans"]);
    // Taking Spam and Trash in, the reply counts.
    let shown = |text: &str| {
        list(
            &db,
            AccountFilter::All,
            MailView::Search {
                text: text.into(),
                with_spam_trash: true,
            },
        )
    };
    for text in [
        "in:trash",
        "from:jordan",
        "is:unread",
        "label:projects",
        "cc:priya",
        "to:sam",
    ] {
        assert_eq!(shown(text), ["Plans"], "{text}");
    }
}

/// `from:me` counts mail sent from one of the account's own "Send mail as"
/// addresses, as Gmail does, and never another account's.
#[test]
fn from_me_counts_the_accounts_own_send_as_addresses() {
    let db = Db::open_in_memory().unwrap();
    let home = add_named_account(&db, "sub-home", "alex@rivera.example");
    let work = add_named_account(&db, "sub-work", "alex@northwind.example");
    for (account, email) in [
        (home, "alex@rivera.example"),
        (home, "hello@rivera.example"),
        (work, "team@northwind.example"),
    ] {
        db.conn()
            .execute(
                "INSERT INTO send_as (account_id, email) VALUES (?1, ?2)",
                rusqlite::params![account, email],
            )
            .unwrap();
    }
    let sent = |id: &str, email: &str, subject: &str, date: i64| IncomingThread {
        gmail_thread_id: id.into(),
        messages: vec![IncomingMessage {
            gmail_message_id: id.into(),
            label_ids: vec!["SENT".into()],
            internal_date: date,
            subject: subject.into(),
            from: Some(Address {
                name: None,
                email: email.into(),
            }),
            ..Default::default()
        }],
    };
    for t in [
        sent("t1", "Alex@Rivera.example", "Main address", 1_000),
        sent("t2", "hello@rivera.example", "Alias", 2_000),
        sent(
            "t3",
            "team@northwind.example",
            "Other account's alias",
            3_000,
        ),
    ] {
        store::upsert_thread(&mut db.conn(), home, &t).unwrap();
    }
    store::upsert_thread(
        &mut db.conn(),
        work,
        &sent("t1", "team@northwind.example", "Work alias", 4_000),
    )
    .unwrap();
    let all = || AccountFilter::All;
    assert_eq!(
        list(&db, all(), boxed("from:me")),
        ["Alias", "Main address", "Work alias"]
    );
    assert_eq!(
        list(&db, all(), boxed("-from:me")),
        ["Other account's alias"]
    );
    // Saved searches read it the same way.
    assert_eq!(
        list(
            &db,
            all(),
            MailView::SavedSearchDraft {
                query: "from:me account:rivera".into()
            }
        ),
        ["Alias", "Main address"]
    );
}

fn person(name: &str, email: &str) -> Address {
    Address {
        name: Some(name.into()),
        email: email.into(),
    }
}

/// One email from Maya, with its subject, recipients, text and label.
#[allow(clippy::too_many_arguments)]
fn add_sent(
    db: &Db,
    account: AccountId,
    id: &str,
    subject: &str,
    to: Vec<Address>,
    cc: Vec<Address>,
    bcc: Vec<Address>,
    snippet: &str,
    label: &str,
    date: i64,
) {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: id.into(),
            messages: vec![IncomingMessage {
                gmail_message_id: id.into(),
                label_ids: vec![label.into()],
                internal_date: date,
                snippet: snippet.into(),
                subject: subject.into(),
                from: Some(person("Maya Chen", "maya@x.example")),
                to,
                cc,
                bcc,
                ..Default::default()
            }],
        },
    )
    .unwrap();
}

fn recipients_db() -> (Db, AccountId) {
    let db = Db::open_in_memory().unwrap();
    let a = add_named_account(&db, "sub-a", "alex@rivera.example");
    add_sent(
        &db,
        a,
        "t1",
        "Launch plan",
        vec![person("Priya Raman", "priya@x.example")],
        vec![person("Jordan Park", "jordan@x.example")],
        vec![],
        "Notes for next week.",
        "INBOX",
        1_000,
    );
    add_sent(
        &db,
        a,
        "t2",
        "Budget",
        vec![person("Jordan Park", "jordan@x.example")],
        vec![],
        vec![person("Sam Okafor", "sam@x.example")],
        "Launch notes attached.",
        "SENT",
        2_000,
    );
    add_sent(
        &db,
        a,
        "t3",
        "Launch recap",
        vec![person("Priya Raman", "priya@x.example")],
        vec![],
        vec![],
        "Thanks, all.",
        "TRASH",
        3_000,
    );
    (db, a)
}

/// `subject:`, `to:`, `cc:` and `bcc:` are answered by the cache, as
/// `from:` is: a piece of the subject, or of a recipient's address or name
/// (`to:` on any of the three lines, as Gmail's does).
#[test]
fn the_cache_answers_subject_and_recipient_terms() {
    let (db, _) = recipients_db();
    let found = |text: &str| list(&db, AccountFilter::All, boxed(text));
    assert_eq!(found("subject:launch"), ["Launch plan"]);
    assert_eq!(found(r#"subject:"launch plan""#), ["Launch plan"]);
    assert!(
        found("subject:notes").is_empty(),
        "the text isn't the subject"
    );
    assert_eq!(found("to:priya"), ["Launch plan"]);
    assert_eq!(found("to:jordan"), ["Budget", "Launch plan"]);
    assert_eq!(found("to:sam@x.example"), ["Budget"]);
    assert_eq!(found("cc:jordan"), ["Launch plan"]);
    assert_eq!(found("bcc:okafor"), ["Budget"]);
    assert_eq!(found("to:jordan -cc:jordan"), ["Budget"]);
    // Recipients' fields aren't words to match: "name" and "email" are
    // the JSON's keys, not anyone's.
    assert!(found("to:email").is_empty());
    // The Trash counts only when the search takes it in: the desktop's
    // does for text that names it, an AI app's never.
    assert!(found("subject:recap").is_empty());
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            local_search::search_box_view(boxed("subject:recap in:trash"))
        ),
        ["Launch recap"]
    );
    assert!(local_search::parse("subject:launch").is_some());
    assert_eq!(found(r#"subject:"Launch plan" to:priya"#), ["Launch plan"]);
}

/// An email cached before Bcc was kept has it as not known yet: what
/// Gmail found for `to:` or `bcc:` counts, in the box, in a saved search's
/// list and in its count, as the cache can't tell.
#[test]
fn gmails_matches_count_for_a_bcc_not_known_yet() {
    let (db, a) = recipients_db();
    db.conn()
        .execute(
            "UPDATE messages SET bcc_json = NULL WHERE subject = 'Budget'",
            [],
        )
        .unwrap();
    let found = |text: &str| list(&db, AccountFilter::All, boxed(text));
    let saved = |text: &str| {
        list(
            &db,
            AccountFilter::All,
            MailView::SavedSearchDraft { query: text.into() },
        )
    };
    let count = |text: &str| {
        query::saved_search_count(&db.conn(), &AccountFilter::All, text, false).unwrap()
    };
    assert!(found("bcc:sam").is_empty());
    assert_eq!(count("to:sam"), Some(0));
    for text in ["bcc:sam", "to:sam"] {
        db.conn()
            .execute(
                "INSERT INTO search_hits (account_id, query, thread_id)
                 SELECT ?1, ?2, thread_id FROM messages WHERE subject = 'Budget'",
                rusqlite::params![a, query::search_key(text, false)],
            )
            .unwrap();
        assert_eq!(found(text), ["Budget"], "{text}");
        assert_eq!(saved(text), ["Budget"], "{text}");
        assert_eq!(count(text), Some(1), "{text}");
    }
    // The cache's own matches still count beside them.
    assert_eq!(found("to:jordan"), ["Budget", "Launch plan"]);
    // Gmail's match stands in for `to:` only: the other terms must hold
    // now, so a match recorded before the email left the Inbox (Budget
    // is in Sent) doesn't count.
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id)
             SELECT ?1, ?2, thread_id FROM messages WHERE subject = 'Budget'",
            rusqlite::params![a, query::search_key("to:sam in:inbox", false)],
        )
        .unwrap();
    assert!(found("to:sam in:inbox").is_empty());
    assert!(saved("to:sam in:inbox").is_empty());
    assert_eq!(count("to:sam in:inbox"), Some(0));
    // A saved search with only the cache's terms gets a count.
    assert_eq!(count("subject:launch"), Some(1));
    assert_eq!(count("cc:jordan"), Some(1));
}

/// Words next to the cache's terms are looked for in the cache's text, and
/// the terms keep their meaning: `from:maya subject:launch notes` finds
/// Maya's emails about the launch that mention notes, without Gmail.
#[test]
fn words_next_to_the_caches_terms_are_answered_by_the_cache() {
    let (db, a) = recipients_db();
    let found = |text: &str| list(&db, AccountFilter::All, boxed(text));
    assert_eq!(found("from:maya subject:launch notes"), ["Launch plan"]);
    assert_eq!(found("subject:launch next week"), ["Launch plan"]);
    assert_eq!(found(r#"to:jordan "launch notes""#), ["Budget"]);
    assert_eq!(found("from:maya launch"), ["Budget", "Launch plan"]);
    // The last word may be half typed, as with words alone.
    assert_eq!(found("to:priya not"), ["Launch plan"]);
    // An empty phrase leaves the terms as they are.
    assert_eq!(found(r#"subject:launch """#), ["Launch plan"]);
    assert!(found("from:priya notes").is_empty());
    // The trashed recap is left out, as words alone leave it.
    assert!(found("to:priya thanks").is_empty());
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            MailView::Search {
                text: "to:priya thanks".into(),
                with_spam_trash: true,
            }
        ),
        ["Launch recap"]
    );
    // What Gmail's own search found for the whole text counts too (an
    // email whose text isn't in the cache).
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id)
             SELECT ?1, ?2, thread_id FROM messages WHERE subject = 'Budget'",
            rusqlite::params![a, query::search_key("subject:budget forecast", false)],
        )
        .unwrap();
    assert_eq!(found("subject:budget forecast"), ["Budget"]);
}

/// Text with terms and words is ranked by its words: a subject match on
/// them comes before one only in the text.
#[test]
fn terms_with_words_rank_by_the_words() {
    let (db, _) = recipients_db();
    let page = search_page(&db, "from:maya launch", None, 10);
    assert_eq!(subjects(&page), ["Launch plan", "Budget"]);
    assert!(page.next_cursor.is_none());
    // A page at a time, by the same order.
    let first = search_page(&db, "from:maya launch", None, 1);
    assert_eq!(subjects(&first), ["Launch plan"]);
    let cursor = first.next_cursor.unwrap();
    assert!(cursor.rank.is_some());
    assert_eq!(
        subjects(&search_page(&db, "from:maya launch", Some(cursor), 1)),
        ["Budget"]
    );
}

/// A saved search's `account:` terms hold whatever Gmail found: a match
/// recorded for the same text over every account never brings in an
/// account the search leaves out.
#[test]
fn gmails_matches_never_bring_in_an_account_left_out() {
    let db = Db::open_in_memory().unwrap();
    let home = add_named_account(&db, "sub-home", "alex@rivera.example");
    let work = add_named_account(&db, "sub-work", "alex@northwind.example");
    for (account, id) in [(home, "t1"), (work, "t2")] {
        add_sent(
            &db,
            account,
            id,
            if account == home {
                "Home budget"
            } else {
                "Work budget"
            },
            vec![],
            vec![],
            vec![],
            "Figures.",
            "SENT",
            1_000,
        );
    }
    db.conn()
        .execute("UPDATE messages SET bcc_json = NULL", [])
        .unwrap();
    // Gmail found the work email for `bcc:sam` over every account.
    db.conn()
        .execute(
            "INSERT INTO search_hits (account_id, query, thread_id)
             SELECT ?1, ?2, thread_id FROM messages WHERE subject = 'Work budget'",
            rusqlite::params![work, query::search_key("bcc:sam", false)],
        )
        .unwrap();
    let saved = |text: &str| {
        list(
            &db,
            AccountFilter::All,
            MailView::SavedSearchDraft { query: text.into() },
        )
    };
    let count = |text: &str| {
        query::saved_search_count(&db.conn(), &AccountFilter::All, text, false).unwrap()
    };
    assert_eq!(saved("bcc:sam"), ["Work budget"]);
    for text in ["account:rivera bcc:sam", "-account:northwind bcc:sam"] {
        assert!(saved(text).is_empty(), "{text}");
        assert_eq!(count(text), Some(0), "{text}");
    }
    assert_eq!(saved("account:northwind bcc:sam"), ["Work budget"]);
}
