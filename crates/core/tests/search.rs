//! The search box's matching and order: a quoted phrase is a phrase, words
//! match whole (the last one as a prefix too), and conversations matched by
//! their subject or people come before those matched only in the text.

use mail_core::db::store::{self, IncomingMessage, IncomingThread};
use mail_core::db::{accounts, query, Db};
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
