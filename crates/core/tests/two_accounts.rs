//! Proves the multi-account rules in AGENTS.md: two accounts whose Gmail
//! thread, message and label IDs collide must never bleed into each other,
//! and unified views must show both.

use mail_core::compose::identities;
use mail_core::db::store::{self, IncomingLabel, IncomingMessage, IncomingThread};
use mail_core::db::{accounts, query, Db};
use mail_core::model::*;
use mail_core::saved_searches::{self, SavedSearchInput};

fn add_account(db: &Db, sub: &str, email: &str) -> Account {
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
}

fn thread(
    gmail_thread: &str,
    gmail_message: &str,
    from: &str,
    subject: &str,
    date: i64,
    labels: &[&str],
) -> IncomingThread {
    IncomingThread {
        gmail_thread_id: gmail_thread.into(),
        messages: vec![IncomingMessage {
            gmail_message_id: gmail_message.into(),
            label_ids: labels.iter().map(|l| l.to_string()).collect(),
            internal_date: date,
            snippet: format!("snippet for {subject}"),
            subject: subject.into(),
            from: Some(Address {
                name: None,
                email: from.into(),
            }),
            ..Default::default()
        }],
    }
}

fn work_label() -> Vec<IncomingLabel> {
    vec![
        IncomingLabel {
            gmail_label_id: "INBOX".into(),
            name: "INBOX".into(),
            kind: LabelKind::System,
            color_bg: None,
            color_fg: None,
            list_visibility: "labelShow".into(),
            message_visibility: "show".into(),
        },
        IncomingLabel {
            gmail_label_id: "Label_1".into(),
            name: "Work".into(),
            kind: LabelKind::User,
            color_bg: None,
            color_fg: None,
            list_visibility: "labelShow".into(),
            message_visibility: "show".into(),
        },
    ]
}

fn list(db: &Db, accounts: AccountFilter, view: MailView) -> Vec<ThreadSummary> {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts,
            view,
            cursor: None,
            limit: 50,
        },
    )
    .unwrap()
    .threads
}

const INBOX: MailView = MailView::System {
    label: SystemLabel::Inbox,
};

#[test]
fn two_accounts_with_overlapping_gmail_ids() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let b = add_account(&db, "sub-b", "me@work.example.com");

    // Both accounts have a label "Label_1" named "Work", and a thread "t1"
    // containing message "m1". Only the IDs collide; the content differs.
    store::sync_labels(&mut db.conn(), a.id, &work_label()).unwrap();
    store::sync_labels(&mut db.conn(), b.id, &work_label()).unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread(
            "t1",
            "m1",
            "alice@x.example",
            "Personal hello",
            1_000,
            &["INBOX", "Label_1"],
        ),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread(
            "t1",
            "m1",
            "bob@y.example",
            "Work update",
            2_000,
            &["INBOX"],
        ),
    )
    .unwrap();
    // Only account B has t2; it is starred but archived (not in INBOX).
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread(
            "t2",
            "m2",
            "carol@z.example",
            "Starred thing",
            3_000,
            &["STARRED"],
        ),
    )
    .unwrap();

    // Unified inbox: both t1 threads, newest first, each tagged with its account.
    let unified = list(&db, AccountFilter::All, INBOX);
    assert_eq!(unified.len(), 2);
    assert_eq!(
        (unified[0].account_id, unified[0].subject.as_str()),
        (b.id, "Work update")
    );
    assert_eq!(
        (unified[1].account_id, unified[1].subject.as_str()),
        (a.id, "Personal hello")
    );
    assert_ne!(unified[0].id, unified[1].id, "local thread IDs must differ");

    // Selecting both accounts explicitly is the same as All.
    assert_eq!(
        list(&db, AccountFilter::Only(vec![a.id, b.id]), INBOX),
        unified
    );

    // Per-account inbox: exactly one thread each, with that account's content.
    let only_a = list(&db, AccountFilter::Only(vec![a.id]), INBOX);
    assert_eq!(only_a.len(), 1);
    assert_eq!(only_a[0].subject, "Personal hello");
    let only_b = list(&db, AccountFilter::Only(vec![b.id]), INBOX);
    assert_eq!(only_b.len(), 1);
    assert_eq!(only_b[0].subject, "Work update");

    // Starred is a system label, so it unifies, but only B has a starred thread.
    let starred = list(
        &db,
        AccountFilter::All,
        MailView::System {
            label: SystemLabel::Starred,
        },
    );
    assert_eq!(starred.len(), 1);
    assert_eq!(starred[0].account_id, b.id);
    assert!(starred[0].starred);
    assert!(list(
        &db,
        AccountFilter::Only(vec![a.id]),
        MailView::System {
            label: SystemLabel::Starred
        }
    )
    .is_empty());

    // User labels never unify: both accounts have "Work" (Label_1), but they
    // are two separate label rows, and only A's thread carries it.
    let labels = query::user_labels(&db.conn(), &AccountFilter::All).unwrap();
    assert_eq!(labels.len(), 2);
    assert_ne!(labels[0].id, labels[1].id);
    let a_work = labels.iter().find(|l| l.account_id == a.id).unwrap();
    let b_work = labels.iter().find(|l| l.account_id == b.id).unwrap();
    let a_work_threads = list(
        &db,
        AccountFilter::All,
        MailView::UserLabel {
            label_id: a_work.id,
        },
    );
    assert_eq!(a_work_threads.len(), 1);
    assert_eq!(a_work_threads[0].account_id, a.id);
    assert!(list(
        &db,
        AccountFilter::All,
        MailView::UserLabel {
            label_id: b_work.id
        }
    )
    .is_empty());

    // Local search covers all accounts, and respects the account filter.
    let search = |filter, text: &str| {
        list(
            &db,
            filter,
            MailView::Search {
                text: text.into(),
                with_spam_trash: false,
            },
        )
    };
    assert_eq!(search(AccountFilter::All, "snippet").len(), 3);
    assert_eq!(search(AccountFilter::All, "bob").len(), 1);
    assert_eq!(search(AccountFilter::Only(vec![a.id]), "bob").len(), 0);
    assert_eq!(search(AccountFilter::Only(vec![a.id]), "snippet").len(), 1);

    // Threads never merge: each t1 detail contains only its own account's message.
    for t in &unified {
        let detail = query::thread_detail(&db.conn(), t.id).unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert!(detail.messages.iter().all(|m| m.account_id == t.account_id));
    }
    let a_detail = query::thread_detail(&db.conn(), unified[1].id).unwrap();
    assert_eq!(a_detail.messages[0].from.email, "alice@x.example");
    assert_eq!(a_detail.labels.len(), 1);
    assert_eq!(a_detail.labels[0].account_id, a.id);

    // Re-syncing B's t1 (e.g. B archived it) changes nothing for A.
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t1", "m1", "bob@y.example", "Work update", 2_000, &[]),
    )
    .unwrap();
    let unified = list(&db, AccountFilter::All, INBOX);
    assert_eq!(unified.len(), 1);
    assert_eq!(unified[0].account_id, a.id);

    // Deleting B's "m1" must not touch A's "m1".
    store::delete_messages(&mut db.conn(), b.id, &["m1".into()]).unwrap();
    assert_eq!(list(&db, AccountFilter::Only(vec![a.id]), INBOX).len(), 1);

    // Removing account B removes only B's data.
    accounts::remove(&db.conn(), b.id).unwrap();
    assert_eq!(
        list(
            &db,
            AccountFilter::All,
            MailView::Search {
                text: "snippet".into(),
                with_spam_trash: false
            }
        )
        .len(),
        1
    );
    assert_eq!(
        query::user_labels(&db.conn(), &AccountFilter::All)
            .unwrap()
            .len(),
        1
    );
    // Nothing of B's is left behind in any table, the search index included.
    let conn = db.conn();
    for table in [
        "labels",
        "threads",
        "messages",
        "message_labels",
        "thread_labels",
        "message_bodies",
        "attachments",
        "drafts",
        "sync_state",
    ] {
        let left: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE account_id = ?1"),
                [b.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(left, 0, "{table} still has rows for the removed account");
    }
    let fts: i64 = conn
        .query_row("SELECT COUNT(*) FROM messages_fts", [], |r| r.get(0))
        .unwrap();
    let messages: i64 = conn
        .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
        .unwrap();
    assert_eq!(fts, messages, "search index has rows for deleted messages");
}

#[test]
fn label_from_another_account_is_rejected_by_the_schema() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    store::sync_labels(&mut db.conn(), b.id, &work_label()).unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "x@x.example", "s", 1, &[]),
    )
    .unwrap();
    let conn = db.conn();
    let b_label: i64 = conn
        .query_row(
            "SELECT id FROM labels WHERE account_id = ?1 AND gmail_label_id = 'Label_1'",
            [b.id],
            |r| r.get(0),
        )
        .unwrap();
    let a_msg: i64 = conn
        .query_row(
            "SELECT id FROM messages WHERE account_id = ?1",
            [a.id],
            |r| r.get(0),
        )
        .unwrap();
    // Claiming the row is account A's while pointing at B's label fails the composite foreign key.
    let err = conn.execute(
        "INSERT INTO message_labels (account_id, message_id, label_id) VALUES (?1, ?2, ?3)",
        rusqlite::params![a.id, a_msg, b_label],
    );
    assert!(err.is_err());
}

#[test]
fn paging_walks_every_thread_once() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    for i in 0..25 {
        let acct = if i % 2 == 0 { a.id } else { b.id };
        // Same timestamps for pairs, to exercise the tie-breaker.
        store::upsert_thread(
            &mut db.conn(),
            acct,
            &thread(
                &format!("t{i}"),
                &format!("m{i}"),
                "x@x.example",
                "s",
                (i / 2) as i64,
                &["INBOX"],
            ),
        )
        .unwrap();
    }
    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let page = query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view: INBOX,
                cursor,
                limit: 7,
            },
        )
        .unwrap();
        seen.extend(page.threads.iter().map(|t| t.id));
        match page.next_cursor {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }
    assert_eq!(seen.len(), 25);
    let mut dedup = seen.clone();
    dedup.sort();
    dedup.dedup();
    assert_eq!(dedup.len(), 25);
}

#[test]
fn all_mail_and_archive_views_across_accounts() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    // Same Gmail IDs in both accounts, different states.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "x@x.example", "A inbox", 5, &["INBOX"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t2", "m2", "x@x.example", "A archived", 4, &["Label_1"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t3", "m3", "x@x.example", "A spam", 3, &["SPAM"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t1", "m1", "y@y.example", "B archived", 6, &[]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t2", "m2", "y@y.example", "B trash", 2, &["TRASH"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t3", "m3", "y@y.example", "B sent", 1, &["SENT"]),
    )
    .unwrap();

    let subjects = |filter, view| -> Vec<String> {
        list(&db, filter, view)
            .into_iter()
            .map(|t| t.subject)
            .collect()
    };

    // All Mail: everything but Spam and Trash, unified and newest first.
    assert_eq!(
        subjects(AccountFilter::All, MailView::AllMail),
        vec!["B archived", "A inbox", "A archived", "B sent"]
    );
    // Archive: All Mail minus Inbox. Sent-only threads are archived too.
    assert_eq!(
        subjects(AccountFilter::All, MailView::Archive),
        vec!["B archived", "A archived", "B sent"]
    );
    assert_eq!(
        subjects(AccountFilter::Only(vec![a.id]), MailView::Archive),
        vec!["A archived"]
    );
    // Spam and Trash still have their own (system label) views.
    assert_eq!(
        subjects(
            AccountFilter::All,
            MailView::System {
                label: SystemLabel::Spam
            }
        ),
        vec!["A spam"]
    );
    assert_eq!(
        subjects(
            AccountFilter::All,
            MailView::System {
                label: SystemLabel::Trash
            }
        ),
        vec!["B trash"]
    );
    // Search skips Spam and Trash, like Gmail.
    assert_eq!(
        subjects(
            AccountFilter::All,
            MailView::Search {
                text: "spam".into(),
                with_spam_trash: false
            }
        ),
        Vec::<String>::new()
    );
    assert_eq!(
        subjects(
            AccountFilter::All,
            MailView::Search {
                text: "archived".into(),
                with_spam_trash: false
            }
        ),
        vec!["B archived", "A archived"]
    );
    // Unless asked to look there too (Settings → Viewing), in every account.
    let everywhere = |text: &str| MailView::Search {
        text: text.into(),
        with_spam_trash: true,
    };
    assert_eq!(
        subjects(AccountFilter::All, everywhere("spam")),
        vec!["A spam"]
    );
    assert_eq!(
        subjects(AccountFilter::All, everywhere("trash")),
        vec!["B trash"]
    );
    assert_eq!(
        subjects(AccountFilter::Only(vec![a.id]), everywhere("trash")),
        Vec::<String>::new()
    );
}

#[test]
fn spam_and_trash_for_images_are_decided_per_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    // Same Gmail IDs: spam in account A, inbox in account B.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "x@x.example", "A spam", 1, &["SPAM"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t1", "m1", "x@x.example", "B inbox", 1, &["INBOX"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t2", "m2", "y@y.example", "B trash", 2, &["TRASH"]),
    )
    .unwrap();
    let id = |account: AccountId, gmail: &str| -> MessageId {
        MessageId(
            db.conn()
                .query_row(
                    "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                    (account.0, gmail),
                    |r| r.get(0),
                )
                .unwrap(),
        )
    };

    // Each lookup takes and releases the lock on its own. Holding one
    // `db.conn()` while `id` asks for another deadlocked this test.
    let spam_trash = |m| store::message_spam_trash(&db.conn(), m).unwrap();
    assert_eq!(spam_trash(id(a.id, "m1")), (true, false));
    assert_eq!(spam_trash(id(b.id, "m1")), (false, false));
    assert_eq!(spam_trash(id(b.id, "m2")), (false, true));
}

/// A reply's or forward's quote, and a reopened draft, follow the image
/// rule of the message they come from, per account: never from Spam, from
/// Trash only for an allowed sender, and not for a blocked sender. With no
/// such message here, the default in Settings decides.
#[test]
fn a_quote_loads_images_only_as_its_message_would() {
    use mail_core::mail::images::{preview, rule_for, ImagePolicy};
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    // Same Gmail IDs: spam in account A, inbox in account B.
    for (account, thread_id, message_id, sender, labels) in [
        (a.id, "t1", "m1", "x@x.example", "SPAM"),
        (b.id, "t1", "m1", "x@x.example", "INBOX"),
        (b.id, "t2", "m2", "y@y.example", "TRASH"),
        (b.id, "t3", "m3", "z@z.example", "INBOX"),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(thread_id, message_id, sender, "Plans", 1, &[labels]),
        )
        .unwrap();
    }
    let id = |account: AccountId, gmail: &str| -> MessageId {
        MessageId(
            db.conn()
                .query_row(
                    "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                    (account.0, gmail),
                    |r| r.get(0),
                )
                .unwrap(),
        )
    };
    let (spam, inbox, trash, blocked) = (
        id(a.id, "m1"),
        id(b.id, "m1"),
        id(b.id, "m2"),
        id(b.id, "m3"),
    );
    let allowed = |m: Option<MessageId>| rule_for(&db.conn(), m).unwrap().allows();

    assert!(!allowed(Some(spam)), "never from Spam");
    assert!(
        allowed(Some(inbox)),
        "the same Gmail ID in the other account loads"
    );
    assert!(!allowed(Some(trash)), "not from Trash");
    assert!(allowed(Some(blocked)));
    store::set_sender_allows_images(&db.conn(), "y@y.example", true).unwrap();
    store::set_sender_allows_images(&db.conn(), "z@z.example", false).unwrap();
    store::set_sender_allows_images(&db.conn(), "x@x.example", true).unwrap();
    assert!(allowed(Some(trash)), "Trash, for an allowed sender");
    assert!(!allowed(Some(blocked)), "not for a blocked sender");
    assert!(
        !allowed(Some(spam)),
        "Spam stays blocked for an allowed sender"
    );
    // The notice names the sender the rule is about.
    let rule = rule_for(&db.conn(), Some(blocked)).unwrap();
    assert_eq!(rule.policy, ImagePolicy::BlockedForSender);
    assert_eq!(rule.sender.unwrap().email, "z@z.example");

    // No message named: no sender, and the default in Settings decides.
    let rule = rule_for(&db.conn(), None).unwrap();
    assert_eq!(rule.policy, ImagePolicy::LoadedByDefault);
    assert_eq!(rule.sender, None);
    // One named but gone (deleted for good while the reply is open): held,
    // though Settings loads images for everyone.
    let rule = rule_for(&db.conn(), Some(MessageId(999_999))).unwrap();
    assert_eq!(rule.policy, ImagePolicy::BlockedUntilShown);
    assert_eq!(rule.sender, None);
    assert!(!preview(
        &db,
        "<img src=\"https://img.x.example/a.png\">",
        Some(MessageId(999_999))
    )
    .unwrap()
    .1
    .document
    .contains("img.x.example"));
    let mut settings = mail_core::settings::load(&db.conn()).unwrap();
    settings.remote_images = mail_core::mail::images::RemoteImages::Block;
    mail_core::settings::save(&db.conn(), &settings).unwrap();
    assert_eq!(
        rule_for(&db.conn(), None).unwrap().policy,
        ImagePolicy::BlockedByDefault
    );
    settings.remote_images = mail_core::mail::images::RemoteImages::Correspondents;
    mail_core::settings::save(&db.conn(), &settings).unwrap();
    assert_eq!(
        rule_for(&db.conn(), None).unwrap().policy,
        ImagePolicy::BlockedNotWrittenTo
    );
    settings.remote_images = mail_core::mail::images::RemoteImages::Load;
    mail_core::settings::save(&db.conn(), &settings).unwrap();

    // What the quote shows: its remote image is in the preview only when
    // its message would load it (`images::preview`, quote_preview's work).
    let html = r#"<p>Hi</p><img src="https://img.x.example/photo.png" width="200" height="100">"#;
    let shows_image = |m: Option<MessageId>| {
        preview(&db, html, m)
            .unwrap()
            .1
            .document
            .contains("img.x.example")
    };
    assert!(!shows_image(Some(spam)));
    assert!(!shows_image(Some(blocked)));
    assert!(shows_image(Some(inbox)));
    assert!(shows_image(Some(trash)), "Trash, for the allowed sender");
}

#[test]
fn a_reopened_draft_follows_the_strictest_copy_of_its_email() {
    use mail_core::mail::images::{draft_rule, ImagePolicy};
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    let put = |account: AccountId, gmail_id: &str, rfc_id: &str, label: &str| {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(gmail_id, gmail_id, "x@x.example", "Plans", 1, &[label]),
        )
        .unwrap();
        db.conn()
            .execute(
                "UPDATE messages SET rfc822_message_id = ?1
                 WHERE account_id = ?2 AND gmail_message_id = ?3",
                (rfc_id, account.0, gmail_id),
            )
            .unwrap();
    };
    let policy = |account: AccountId, rfc: Option<&str>| {
        draft_rule(&db.conn(), account, rfc).unwrap().policy
    };
    let one = Some("<one@x.example>");

    // In A's Inbox only: a draft saved in B (From changed) finds it.
    put(a.id, "m1", "<one@x.example>", "INBOX");
    assert_eq!(policy(b.id, one), ImagePolicy::LoadedByDefault);
    // A copy in B's Trash blocks, over A's Inbox.
    put(b.id, "m1", "<one@x.example>", "TRASH");
    assert_eq!(policy(a.id, one), ImagePolicy::BlockedInTrash);
    // A's copy moves to Spam later: read again, Spam wins, even over the
    // draft's own account's Trash copy, and even once the sender is
    // allowed (which opens Trash, never Spam).
    put(a.id, "m1", "<one@x.example>", "SPAM");
    assert_eq!(policy(b.id, one), ImagePolicy::BlockedInSpam);
    store::set_sender_allows_images(&db.conn(), "x@x.example", true).unwrap();
    assert_eq!(policy(b.id, one), ImagePolicy::BlockedInSpam);
    let rule = draft_rule(&db.conn(), b.id, one).unwrap();
    assert_eq!(rule.sender.unwrap().email, "x@x.example");

    // Equal ranks: the draft's own account's copy, told by its sender.
    for (account, sender) in [(a.id, "own-a@x.example"), (b.id, "own-b@x.example")] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread("m2", "m2", sender, "Plans", 1, &["INBOX"]),
        )
        .unwrap();
        db.conn()
            .execute(
                "UPDATE messages SET rfc822_message_id = '<two@x.example>'
                 WHERE account_id = ?1 AND gmail_message_id = 'm2'",
                [account.0],
            )
            .unwrap();
    }
    let sender = |account: AccountId| {
        draft_rule(&db.conn(), account, Some("<two@x.example>"))
            .unwrap()
            .sender
            .unwrap()
            .email
    };
    assert_eq!(sender(a.id), "own-a@x.example");
    assert_eq!(sender(b.id), "own-b@x.example");

    // Not here, no header, or an empty one: held until Show here, though
    // Settings loads images for everyone.
    for rfc in [Some("<gone@x.example>"), None, Some("  ")] {
        let rule = draft_rule(&db.conn(), a.id, rfc).unwrap();
        assert_eq!(rule.policy, ImagePolicy::BlockedUntilShown);
        assert_eq!(rule.sender, None);
    }
}

#[test]
fn unread_counts_stay_per_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    store::sync_labels(&mut db.conn(), a.id, &work_label()).unwrap();
    store::sync_labels(&mut db.conn(), b.id, &work_label()).unwrap();
    // Same Gmail IDs in both accounts. A: one unread in Inbox + Work, one
    // read in Inbox. B: one unread in Inbox only.
    for (account, t, m, labels) in [
        (a.id, "t1", "m1", vec!["INBOX", "Label_1", "UNREAD"]),
        (a.id, "t2", "m2", vec!["INBOX"]),
        (b.id, "t1", "m1", vec!["INBOX", "UNREAD"]),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(t, m, "x@y.example", "Hi", 1_000, &labels),
        )
        .unwrap();
    }

    let all = query::unread_counts(&db.conn(), &AccountFilter::All).unwrap();
    let count = |account: AccountId, gmail: &str| {
        all.iter()
            .find(|c| c.account_id == account && c.gmail_label_id == gmail)
            .map(|c| c.unread)
    };
    assert_eq!(
        count(a.id, "INBOX"),
        Some(1),
        "the read thread doesn't count"
    );
    assert_eq!(count(b.id, "INBOX"), Some(1));
    assert_eq!(count(a.id, "Label_1"), Some(1));
    assert_eq!(
        count(b.id, "Label_1"),
        None,
        "B's Work label has nothing unread"
    );

    let only_b = query::unread_counts(&db.conn(), &AccountFilter::Only(vec![b.id])).unwrap();
    assert!(only_b.iter().all(|c| c.account_id == b.id));
}

#[test]
fn drafts_count_saved_drafts_per_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    // A: two drafts (one read, one in a thread with unread mail), one in
    // Trash and one in Spam (a reply started in a conversation that then
    // went to Spam). B: one, with the same Gmail IDs as A's.
    for (account, t, m, labels) in [
        (a.id, "t1", "m1", vec!["DRAFT"]),
        (a.id, "t2", "m2", vec!["DRAFT", "UNREAD"]),
        (a.id, "t3", "m3", vec!["DRAFT", "TRASH"]),
        (a.id, "t4", "m4", vec!["DRAFT", "SPAM"]),
        (b.id, "t1", "m1", vec!["DRAFT"]),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(t, m, "me@x.example", "Draft", 1_000, &labels),
        )
        .unwrap();
    }
    // A, mixed: an email in the Inbox with a reply draft in Spam, and one
    // with a reply draft in Trash. Neither draft counts or lists.
    for (t, m, draft, label) in [("t5", "m5", "d5", "SPAM"), ("t6", "m6", "d6", "TRASH")] {
        let mut mixed = thread(t, m, "maya@x.example", "Hello", 1_000, &["INBOX"]);
        mixed.messages.extend(
            thread(
                t,
                draft,
                "me@x.example",
                "Re: Hello",
                2_000,
                &["DRAFT", label],
            )
            .messages,
        );
        store::upsert_thread(&mut db.conn(), a.id, &mixed).unwrap();
    }
    let all = query::unread_counts(&db.conn(), &AccountFilter::All).unwrap();
    let drafts = |account: AccountId| {
        all.iter()
            .find(|c| c.account_id == account && c.gmail_label_id == "DRAFT")
            .map(|c| c.unread)
    };
    assert_eq!(drafts(a.id), Some(2), "drafts in Trash or Spam don't count");
    // The count is what the Drafts list shows.
    let drafts_view = MailView::System {
        label: SystemLabel::Draft,
    };
    assert_eq!(
        list(&db, AccountFilter::Only(vec![a.id]), drafts_view).len(),
        2
    );
    assert_eq!(drafts(b.id), Some(1));
    assert_eq!(
        all.iter().filter(|c| c.gmail_label_id == "DRAFT").count(),
        2,
        "one row per account's Drafts"
    );
    let only_a = query::unread_counts(&db.conn(), &AccountFilter::Only(vec![a.id])).unwrap();
    assert!(only_a.iter().all(|c| c.account_id == a.id));
}

#[test]
fn dock_badge_counts_unread_in_every_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    store::sync_labels(&mut db.conn(), a.id, &work_label()).unwrap();
    store::sync_labels(&mut db.conn(), b.id, &work_label()).unwrap();
    // Same Gmail IDs in both accounts. Unread: A's t1 (Inbox), B's t1
    // (Inbox) and B's t2 (archived, in Work). Read: A's t2 (Inbox).
    for (account, t, m, labels) in [
        (a.id, "t1", "m1", vec!["INBOX", "UNREAD"]),
        (a.id, "t2", "m2", vec!["INBOX"]),
        (b.id, "t1", "m1", vec!["INBOX", "UNREAD"]),
        (b.id, "t2", "m2", vec!["Label_1", "UNREAD"]),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(t, m, "x@y.example", "Hi", 1_000, &labels),
        )
        .unwrap();
    }
    let none = query::CategorySplit::default();
    let inbox = query::unread_threads(&db.conn(), true, &none).unwrap();
    let anywhere = query::unread_threads(&db.conn(), false, &none).unwrap();
    assert_eq!(inbox, 2, "one per account, not merged by Gmail ID");
    assert_eq!(anywhere, 3);
}

/// Settings → Accounts → Show in All accounts: an account left out isn't in
/// the folders over all accounts, their Subscriptions or the Dock badge. Its
/// own folders and a search over all accounts still have its mail.
#[test]
fn an_account_left_out_of_all_accounts() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@home.example");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    for account in [a.id, b.id] {
        for (t, m, labels) in [
            ("t1", "m1", vec!["INBOX", "UNREAD", "STARRED"]),
            ("t2", "m2", vec!["SENT"]),
        ] {
            store::upsert_thread(
                &mut db.conn(),
                account,
                &thread(t, m, "x@y.example", "Hi", 1_000, &labels),
            )
            .unwrap();
        }
    }
    let of = |accounts: AccountFilter, view: MailView| -> Vec<AccountId> {
        let mut ids: Vec<_> = list(&db, accounts, view)
            .iter()
            .map(|t| t.account_id)
            .collect();
        ids.sort();
        ids
    };
    let star = || MailView::System {
        label: SystemLabel::Starred,
    };
    let badge =
        || query::unread_threads(&db.conn(), false, &query::CategorySplit::default()).unwrap();
    assert_eq!(of(AccountFilter::All, INBOX), [a.id, b.id]);
    assert_eq!(badge(), 2);

    assert!(
        !accounts::set_in_all(&db.conn(), b.id, false)
            .unwrap()
            .in_all
    );
    assert_eq!(of(AccountFilter::All, INBOX), [a.id]);
    assert_eq!(of(AccountFilter::All, star()), [a.id]);
    assert_eq!(of(AccountFilter::All, MailView::Archive), [a.id]);
    assert_eq!(of(AccountFilter::All, MailView::AllMail), [a.id, a.id]);
    assert_eq!(badge(), 1);
    assert_eq!(of(AccountFilter::Only(vec![b.id]), INBOX), [b.id]);
    assert_eq!(
        query::in_all_accounts(&db.conn(), &AccountFilter::All).unwrap(),
        AccountFilter::Only(vec![a.id])
    );
    let search = MailView::Search {
        text: "Hi".into(),
        with_spam_trash: false,
    };
    assert_eq!(
        of(AccountFilter::All, search),
        [a.id, a.id, b.id, b.id],
        "search covers every account"
    );

    // The last one shown there stays.
    assert!(accounts::set_in_all(&db.conn(), a.id, false).is_err());
    assert_eq!(of(AccountFilter::All, INBOX), [a.id]);
    // Removing it shows the others there again.
    accounts::remove(&db.conn(), a.id).unwrap();
    assert_eq!(of(AccountFilter::All, INBOX), [b.id]);
}

/// Settings → Accounts → Use this account: one that's off is in no list,
/// count, search, From menu or saved search, and its open conversation is
/// gone. Its mail stays here, and comes back with it.
#[test]
fn an_account_turned_off() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@home.example");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    for account in [a.id, b.id] {
        store::sync_labels(&mut db.conn(), account, &work_label()).unwrap();
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread("t1", "m1", "x@y.example", "Hi", 1_000, &["INBOX", "UNREAD"]),
        )
        .unwrap();
    }
    let saved = |name: &str, account: Option<AccountId>| {
        let input = SavedSearchInput {
            name: name.into(),
            query: "is:unread".into(),
            account,
        };
        saved_searches::create(&db.conn(), &input).unwrap().id
    };
    let (first, _of_b, last) = (saved("1", None), saved("2", Some(b.id)), saved("3", None));
    let theirs = list(&db, AccountFilter::Only(vec![b.id]), INBOX)[0].id;
    let split = query::CategorySplit::default();
    let search = || MailView::Search {
        text: "Hi".into(),
        with_spam_trash: false,
    };
    // How many accounts each part of the app has something of.
    let seen = || {
        let conn = db.conn();
        let all = AccountFilter::All;
        [
            query::user_labels(&conn, &all).unwrap().len(),
            query::category_counts(&conn, &all, &split).unwrap().len(),
            query::unread_threads(&conn, true, &split).unwrap() as usize,
            query::saved_search_count(&conn, &all, "is:unread", true)
                .unwrap()
                .unwrap() as usize,
            identities::list(&conn).unwrap().len(),
        ]
    };
    let unread_in = |account: AccountId| {
        let counts = query::unread_counts(&db.conn(), &AccountFilter::All).unwrap();
        counts.iter().any(|c| c.account_id == account)
    };
    assert_eq!(seen(), [2; 5]);
    assert!(unread_in(b.id));

    assert!(
        !accounts::set_active(&db.conn(), b.id, false)
            .unwrap()
            .active
    );
    assert_eq!(seen(), [1; 5]);
    assert!(!unread_in(b.id) && unread_in(a.id));
    for view in [INBOX, search()] {
        assert_eq!(list(&db, AccountFilter::All, view.clone()).len(), 1);
        assert_eq!(list(&db, AccountFilter::Only(vec![b.id]), view).len(), 0);
    }
    assert!(query::thread_detail(&db.conn(), theirs).is_err());
    assert!(!mail_core::mail::notify::allowed(&db.conn(), b.id).unwrap());
    // Its saved search is out of the sidebar, and moving skips over it.
    let order = || -> Vec<_> {
        let shown = saved_searches::shown(&db.conn()).unwrap();
        shown.iter().map(|f| f.id).collect()
    };
    assert_eq!(order(), [first, last]);
    saved_searches::move_by_one(&db.conn(), last, true).unwrap();
    assert_eq!(order(), [last, first]);

    // The only one in use stays on.
    assert!(accounts::set_active(&db.conn(), a.id, false).is_err());
    accounts::set_active(&db.conn(), b.id, true).unwrap();
    assert_eq!(seen(), [2; 5], "its mail was kept");
    assert_eq!(order().len(), 3);
}

/// The switches never leave the app with nothing to show.
#[test]
fn some_account_is_always_in_use_and_in_all_accounts() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@home.example");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    let c = add_account(&db, "sub-c", "me@club.example");
    let get = |id| accounts::get(&db.conn(), id).unwrap();
    // The only one shown in All accounts is turned off: the rest show.
    accounts::set_in_all(&db.conn(), b.id, false).unwrap();
    accounts::set_in_all(&db.conn(), c.id, false).unwrap();
    accounts::set_active(&db.conn(), a.id, false).unwrap();
    assert!(get(b.id).in_all && get(c.id).in_all);
    // One that's off doesn't count as shown there.
    accounts::set_in_all(&db.conn(), c.id, false).unwrap();
    assert!(accounts::set_in_all(&db.conn(), b.id, false).is_err());
    // One that's off keeps its choice when the rest are shown again.
    accounts::set_active(&db.conn(), a.id, true).unwrap();
    accounts::set_in_all(&db.conn(), a.id, false).unwrap();
    accounts::set_active(&db.conn(), a.id, false).unwrap();
    accounts::set_active(&db.conn(), b.id, false).unwrap();
    assert!(get(c.id).in_all && !get(a.id).in_all);
    accounts::set_active(&db.conn(), b.id, true).unwrap();
    // The only one in use is removed: the next one is in use.
    accounts::set_active(&db.conn(), c.id, false).unwrap();
    accounts::remove(&db.conn(), b.id).unwrap();
    assert!(get(a.id).active && !get(c.id).active);
    // Signing in again with one that's off turns it on.
    assert!(add_account(&db, "sub-c", "me@club.example").active);
}

/// Every conversation the Inbox lists is in exactly one category, and no
/// other conversation is in any, including a conversation whose only Inbox
/// email is in the Trash while a reply is archived: the Inbox lists it, by
/// the same rule as before categories, so its tabs must too (Primary, as it
/// has no visible Inbox email to take a category from). Review, round 3.
#[test]
fn every_inbox_conversation_is_in_exactly_one_category() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@home.example");
    let split = query::CategorySplit::new([(a.id, vec![Category::Promotions, Category::Social])]);
    let message = |id: &str, date: i64, labels: &[&str]| IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: labels.iter().map(|l| l.to_string()).collect(),
        internal_date: date,
        subject: id.into(),
        ..Default::default()
    };
    let threads = [
        IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![message("m1", 1_000, &["INBOX", "CATEGORY_PROMOTIONS"])],
        },
        IncomingThread {
            gmail_thread_id: "t2".into(),
            messages: vec![message("m2", 2_000, &["INBOX", "CATEGORY_SOCIAL"])],
        },
        // A trashed email that kept INBOX, and an archived reply.
        IncomingThread {
            gmail_thread_id: "t3".into(),
            messages: vec![
                message("m3a", 3_000, &["INBOX", "TRASH", "CATEGORY_PROMOTIONS"]),
                message("m3b", 4_000, &["CATEGORY_PROMOTIONS"]),
            ],
        },
        // Archived: in no category.
        IncomingThread {
            gmail_thread_id: "t4".into(),
            messages: vec![message("m4", 5_000, &["CATEGORY_SOCIAL"])],
        },
    ];
    for t in &threads {
        store::upsert_thread(&mut db.conn(), a.id, t).unwrap();
    }
    let ids = |view: MailView| -> Vec<ThreadId> {
        let mut ids: Vec<ThreadId> = query::list_threads_split(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::All,
                view,
                cursor: None,
                limit: 50,
            },
            &split,
        )
        .unwrap()
        .threads
        .into_iter()
        .map(|t| t.id)
        .collect();
        ids.sort();
        ids
    };
    let inbox = ids(INBOX);
    let mut in_tabs: Vec<ThreadId> = Category::ALL
        .into_iter()
        .flat_map(|category| ids(MailView::InboxCategory { category }))
        .collect();
    in_tabs.sort();
    assert_eq!(in_tabs, inbox, "each Inbox conversation once, nothing else");
    assert_eq!(inbox.len(), 3);
    let counts = query::category_counts(&db.conn(), &AccountFilter::All, &split).unwrap();
    assert_eq!(counts.iter().map(|c| c.total).sum::<u32>(), 3);
}

/// Inbox categories (Settings → Viewing) are per account: with A's on and
/// B's off, and the same Gmail IDs in both, each conversation lands where
/// its own account's choice puts it, in one unified view per category.
#[test]
fn inbox_categories_with_one_account_on_and_one_off() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@home.example");
    let b = add_account(&db, "sub-b", "me@work.example.com");
    // A shows Promotions and Social apart; Updates stays in Primary. B's
    // categories are off, so its whole Inbox is Primary.
    let split = query::CategorySplit::new([(a.id, vec![Category::Promotions, Category::Social])]);
    for (account, t, m, date, labels) in [
        (
            a.id,
            "t1",
            "m1",
            1_000,
            vec!["INBOX", "UNREAD", "CATEGORY_PERSONAL"],
        ),
        (
            a.id,
            "t2",
            "m2",
            2_000,
            vec!["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"],
        ),
        (a.id, "t3", "m3", 3_000, vec!["INBOX", "CATEGORY_UPDATES"]),
        // Archived: in no category of the Inbox.
        (
            a.id,
            "t4",
            "m4",
            4_000,
            vec!["CATEGORY_PROMOTIONS", "UNREAD"],
        ),
        (
            b.id,
            "t1",
            "m1",
            5_000,
            vec!["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"],
        ),
        (b.id, "t2", "m2", 6_000, vec!["INBOX", "CATEGORY_SOCIAL"]),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(t, m, "x@y.example", t, date, &labels),
        )
        .unwrap();
    }
    // A conversation takes its newest Inbox email's category: a promotion
    // answered by a person is Primary.
    let mut t5 = thread(
        "t5",
        "m5a",
        "x@y.example",
        "t5",
        7_000,
        &["INBOX", "CATEGORY_PROMOTIONS"],
    );
    t5.messages.push(IncomingMessage {
        gmail_message_id: "m5b".into(),
        label_ids: vec!["INBOX".into(), "CATEGORY_PERSONAL".into()],
        internal_date: 8_000,
        subject: "t5".into(),
        ..Default::default()
    });
    store::upsert_thread(&mut db.conn(), a.id, &t5).unwrap();

    let list_in = |accounts: AccountFilter, category: Category| -> Vec<(AccountId, String)> {
        query::list_threads_split(
            &db.conn(),
            &ListQuery {
                accounts,
                view: MailView::InboxCategory { category },
                cursor: None,
                limit: 50,
            },
            &split,
        )
        .unwrap()
        .threads
        .into_iter()
        .map(|t| (t.account_id, t.subject))
        .collect()
    };
    let s = |account: AccountId, subject: &str| (account, subject.to_string());
    assert_eq!(
        list_in(AccountFilter::All, Category::Primary),
        vec![
            s(a.id, "t5"),
            s(b.id, "t2"),
            s(b.id, "t1"),
            s(a.id, "t3"),
            s(a.id, "t1")
        ],
        "B's promotion and social mail, and A's Updates, stay in Primary"
    );
    assert_eq!(
        list_in(AccountFilter::All, Category::Promotions),
        vec![s(a.id, "t2")]
    );
    assert!(list_in(AccountFilter::All, Category::Social).is_empty());
    assert_eq!(
        list_in(AccountFilter::Only(vec![b.id]), Category::Primary),
        vec![s(b.id, "t2"), s(b.id, "t1")],
        "one account's view never shows the other's"
    );
    // Without the split (every account off), Primary is the whole Inbox.
    let whole = query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view: MailView::InboxCategory {
                category: Category::Primary,
            },
            cursor: None,
            limit: 50,
        },
    )
    .unwrap()
    .threads;
    assert_eq!(whole.len(), list(&db, AccountFilter::All, INBOX).len());

    let counts = query::category_counts(&db.conn(), &AccountFilter::All, &split).unwrap();
    let count = |account: AccountId, category: Category| {
        counts
            .iter()
            .find(|c| c.account_id == account && c.category == category)
            .map(|c| (c.total, c.unread))
    };
    assert_eq!(count(a.id, Category::Primary), Some((3, 1)));
    assert_eq!(count(a.id, Category::Promotions), Some((1, 1)));
    assert_eq!(
        count(a.id, Category::Social),
        None,
        "empty categories are left out"
    );
    assert_eq!(count(b.id, Category::Primary), Some((2, 1)));
    assert_eq!(counts.len(), 3);

    // The badge's Inbox count is Primary's while categories are on.
    assert_eq!(query::unread_threads(&db.conn(), true, &split).unwrap(), 2);
    assert_eq!(
        query::unread_threads(&db.conn(), true, &query::CategorySplit::default()).unwrap(),
        3
    );

    // Notifications: of A's new promotion and person, and B's promotion,
    // only A's promotion is left out.
    let message = |account: AccountId, gmail: &str| -> MessageId {
        db.conn()
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                rusqlite::params![account, gmail],
                |r| r.get(0),
            )
            .unwrap()
    };
    let new = [
        message(a.id, "m2"),
        message(a.id, "m1"),
        message(b.id, "m1"),
    ];
    assert_eq!(
        store::in_primary(&db.conn(), &new, &split).unwrap(),
        vec![new[1], new[2]]
    );
}

#[test]
fn unread_leaves_out_spam_and_trash() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "me@gmail.com");
    let system = |id: &str| IncomingLabel {
        gmail_label_id: id.into(),
        name: id.into(),
        kind: LabelKind::System,
        color_bg: None,
        color_fg: None,
        list_visibility: "labelShow".into(),
        message_visibility: "show".into(),
    };
    store::sync_labels(
        &mut db.conn(),
        a.id,
        &[
            system("INBOX"),
            system("UNREAD"),
            system("SPAM"),
            system("TRASH"),
        ],
    )
    .unwrap();
    for (t, m, labels) in [
        ("t1", "m1", vec!["INBOX", "UNREAD"]),
        ("t2", "m2", vec!["SPAM", "UNREAD"]),
        ("t3", "m3", vec!["TRASH", "UNREAD"]),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            a.id,
            &thread(t, m, "x@y.example", "Hi", 1_000, &labels),
        )
        .unwrap();
    }
    let unread = MailView::System {
        label: SystemLabel::Unread,
    };
    assert_eq!(list(&db, AccountFilter::All, unread).len(), 1);
    let counts = query::unread_counts(&db.conn(), &AccountFilter::All).unwrap();
    let unread_count = counts
        .iter()
        .find(|c| c.gmail_label_id == "UNREAD")
        .unwrap();
    assert_eq!(unread_count.unread, 1);
    // Spam itself still counts its own unread mail.
    assert!(counts
        .iter()
        .any(|c| c.gmail_label_id == "SPAM" && c.unread == 1));
}

/// The ID of a deleted email or conversation is never given to a new one,
/// another account's least of all: code that read an ID and waited on
/// Gmail would otherwise write onto that new one (backlog, 2026-11-27).
/// SQLite on its own gives the highest ID out again once its row is
/// deleted, so the newest email is deleted here.
#[test]
fn a_deleted_ids_never_come_back_for_another_account() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    let ids = |db: &Db, account: AccountId, gmail_thread: &str| -> (i64, i64) {
        db.conn()
            .query_row(
                "SELECT t.id, m.id FROM threads t JOIN messages m ON m.thread_id = t.id
                 WHERE t.account_id = ?1 AND t.gmail_thread_id = ?2",
                rusqlite::params![account, gmail_thread],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap()
    };
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "p@x.example", "One", 1_000, &["INBOX"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t2", "m2", "p@x.example", "Two", 2_000, &["INBOX"]),
    )
    .unwrap();
    let (gone_thread, gone_message) = ids(&db, a.id, "t2");

    // The newest email goes (sync saw it deleted in Gmail), and with it
    // its conversation; then account b's sync adds one.
    store::delete_messages(&mut db.conn(), a.id, &["m2".to_string()]).unwrap();
    store::delete_thread(&db.conn(), a.id, "t2").unwrap();
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t9", "m9", "q@x.example", "New", 3_000, &["INBOX"]),
    )
    .unwrap();

    let (new_thread, new_message) = ids(&db, b.id, "t9");
    assert!(
        new_message > gone_message,
        "{new_message} after {gone_message}"
    );
    assert!(new_thread > gone_thread, "{new_thread} after {gone_thread}");
}

/// Nor is a deleted draft's or file's: a message being written holds them
/// for as long as it's open, and could otherwise replace another account's
/// draft or send its file.
#[test]
fn a_deleted_drafts_or_files_id_never_comes_back() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    let file = |account: AccountId, name: &str| -> i64 {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(name, name, "p@x.example", "Plan", 1_000, &["INBOX"]),
        )
        .unwrap();
        let message = db
            .conn()
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                rusqlite::params![account, name],
                |r| r.get(0),
            )
            .unwrap();
        let plan = [store::IncomingAttachment {
            part_id: "1".into(),
            filename: "plan.pdf".into(),
            mime_type: "application/pdf".into(),
            ..Default::default()
        }];
        let body = store::StoredBody {
            html: None,
            text: None,
        };
        store::set_body(&mut db.conn(), message, &body, &plan).unwrap();
        let id = |db: &Db| -> i64 {
            db.conn()
                .query_row(
                    "SELECT id FROM attachments WHERE message_id = ?1",
                    [message],
                    |r| r.get(0),
                )
                .unwrap()
        };
        let first = id(&db);
        // Fetched again, it keeps its ID.
        store::set_body(&mut db.conn(), message, &body, &plan).unwrap();
        assert_eq!(id(&db), first);
        first
    };
    let gone = file(a.id, "m1");
    store::delete_messages(&mut db.conn(), a.id, &["m1".to_string()]).unwrap();
    assert!(file(b.id, "m1") > gone);

    let draft = |account: AccountId| -> i64 {
        db.conn()
            .query_row(
                &format!(
                    "INSERT INTO drafts (id, account_id, gmail_draft_id, updated_at)
                     VALUES ({}, ?1, 'd1', 0) RETURNING id",
                    store::NEXT_DRAFT_ID
                ),
                [account],
                |r| r.get(0),
            )
            .unwrap()
    };
    let gone = draft(a.id);
    db.conn().execute("DELETE FROM drafts", []).unwrap();
    assert!(draft(b.id) > gone);
}

/// A copy of the app from before IDs were kept (open on the same cache, as
/// a development build beside the installed app can be) inserts without an
/// ID, and SQLite would give it the deleted one: the database refuses that
/// insert instead.
#[test]
fn an_insert_that_would_reuse_an_id_is_refused() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "p@x.example", "One", 1_000, &["INBOX"]),
    )
    .unwrap();
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t2", "m2", "p@x.example", "Two", 2_000, &["INBOX"]),
    )
    .unwrap();
    store::delete_messages(&mut db.conn(), a.id, &["m2".to_string()]).unwrap();
    store::delete_thread(&db.conn(), a.id, "t2").unwrap();

    // The SQL from before: no ID given, so SQLite would reuse the deleted ones.
    let conn = db.conn();
    let thread_refused = conn.execute(
        "INSERT INTO threads (account_id, gmail_thread_id, synced_at) VALUES (?1, 't9', 0)",
        [b.id],
    );
    assert!(thread_refused.is_err(), "a deleted conversation's ID");
    let t1: i64 = conn
        .query_row(
            "SELECT id FROM threads WHERE gmail_thread_id = 't1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let message_refused = conn.execute(
        "INSERT INTO messages (account_id, thread_id, gmail_message_id, internal_date)
         VALUES (?1, ?2, 'm9', 0)",
        rusqlite::params![a.id, t1],
    );
    assert!(message_refused.is_err(), "a deleted email's ID");
    let rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))
        .unwrap();
    assert_eq!(rows, 1, "only m1 is left");
}

/// A copy of the app from before IDs were kept empties every table it
/// doesn't know on Delete all data, `row_ids` included: the marks stay, and
/// IDs still count on past the erased ones.
#[test]
fn an_older_copys_erase_keeps_the_id_marks() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread("t1", "m1", "p@x.example", "One", 1_000, &["INBOX"]),
    )
    .unwrap();
    let highest = |table: &str| -> i64 {
        db.conn()
            .query_row(&format!("SELECT MAX(id) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    };
    let (message, conversation) = (highest("messages"), highest("threads"));

    // That copy's erase: accounts first, then every table but its own two.
    db.conn()
        .execute_batch(
            "PRAGMA defer_foreign_keys = ON;
             DELETE FROM accounts;
             DELETE FROM threads;
             DELETE FROM messages;
             DELETE FROM row_ids;",
        )
        .unwrap();

    let b = add_account(&db, "sub-b", "b@x.example");
    store::upsert_thread(
        &mut db.conn(),
        b.id,
        &thread("t9", "m9", "q@x.example", "New", 2_000, &["INBOX"]),
    )
    .unwrap();
    assert!(highest("messages") > message, "a new email's ID");
    assert!(highest("threads") > conversation, "a new conversation's ID");
}

#[test]
fn shipment_cards_are_left_out_of_spam_and_trash_per_account() {
    use mail_core::db::store::StoredBody;
    use mail_core::mail::shipment;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    // Same Gmail IDs: spam in A, inbox in B, trash in B.
    for (account, t, m, labels) in [
        (a.id, "t1", "m1", "SPAM"),
        (b.id, "t1", "m1", "INBOX"),
        (b.id, "t2", "m2", "TRASH"),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(
                t,
                m,
                "store@x.example",
                "Your order has shipped",
                1,
                &[labels],
            ),
        )
        .unwrap();
    }
    let id = |account: AccountId, gmail: &str| -> MessageId {
        MessageId(
            db.conn()
                .query_row(
                    "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                    (account.0, gmail),
                    |r| r.get(0),
                )
                .unwrap(),
        )
    };
    let body = StoredBody {
        html: None,
        text: Some("Tracking number: 1Z999AA10123456784".into()),
    };
    let card = |m| shipment::for_message(&db.conn(), m, &body).unwrap();
    assert_eq!(card(id(a.id, "m1")), None);
    assert_eq!(card(id(b.id, "m2")), None);
    let inbox = card(id(b.id, "m1")).unwrap();
    assert_eq!(inbox.carrier, Some(shipment::Carrier::Ups));
    assert_eq!(inbox.status, Some(shipment::ShipmentStatus::Shipped));
}

#[test]
fn shipment_cards_join_emails_about_one_package_within_one_account() {
    use mail_core::db::store::StoredBody;
    use mail_core::mail::shipment::{self, ShipmentStatus};
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "sub-a", "a@x.example");
    let b = add_account(&db, "sub-b", "b@x.example");
    const DAY: i64 = 24 * 60 * 60 * 1000;
    let start = 1_800_000_000_000;
    let ordered = r#"<script type="application/ld+json">{"@type":"Order",
        "orderNumber":"FP-77120","orderStatus":"http://schema.org/OrderProcessing",
        "seller":{"@type":"Organization","name":"Fernhill Paper Co."},
        "acceptedOffer":{"itemOffered":{"name":"Linen planner"}}}</script>"#;
    let shipped = "Shipped with UPS. Tracking number: 1Z999AA10123456784. Order FP-77120.";
    // The delivery email writes the number in small letters and names the
    // order only as a reference beside another number, so it joins by the
    // tracking number learned from the shipping email.
    let delivered = "Delivered. Tracking number: 1z999aa10123456784. Order 5550199 (ref FP-77120).";
    // Same Gmail IDs in both accounts; B also has the delivery email, and
    // A has a copy of it in Spam. Neither may join A's order.
    for (account, t, m, subject, date, label, html, text) in [
        (
            a.id,
            "t1",
            "m1",
            "Thanks for your order",
            start,
            "INBOX",
            Some(ordered),
            "",
        ),
        (
            a.id,
            "t2",
            "m2",
            "Your order has shipped",
            start + DAY,
            "INBOX",
            None,
            shipped,
        ),
        (
            b.id,
            "t1",
            "m1",
            "Delivered",
            start + 3 * DAY,
            "INBOX",
            None,
            delivered,
        ),
        (
            a.id,
            "t4",
            "m4",
            "Delivered",
            start + 3 * DAY,
            "SPAM",
            None,
            delivered,
        ),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            account,
            &thread(t, m, "store@x.example", subject, date, &[label]),
        )
        .unwrap();
        let id = message_id(&db, account, m);
        let body = StoredBody {
            html: html.map(str::to_string),
            text: Some(text.to_string()).filter(|t| !t.is_empty()),
        };
        store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    }
    let open = |account: AccountId, m: &str| {
        let id = message_id(&db, account, m);
        let body = store::get_body(&db.conn(), id).unwrap().unwrap();
        let card = shipment::for_message(&db.conn(), id, &body)
            .unwrap()
            .unwrap();
        shipment::join(&db, id, card).unwrap()
    };
    // Without the delivery email, A's order reaches the shipping email by
    // its order number, and takes its tracking number and carrier.
    let card = open(a.id, "m1");
    assert_eq!(card.status, Some(ShipmentStatus::Shipped));
    assert_eq!(card.emails, 2);
    assert_eq!(card.tracking_number.as_deref(), Some("1Z999AA10123456784"));
    assert_eq!(card.carrier, Some(shipment::Carrier::Ups));
    assert_eq!(card.store.as_deref(), Some("Fernhill Paper Co."));

    // A delivery email in A's inbox is found by the tracking number the
    // shipping email gave, in the second round.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread(
            "t3",
            "m3",
            "store@x.example",
            "Delivered",
            start + 3 * DAY,
            &["INBOX"],
        ),
    )
    .unwrap();
    let id = message_id(&db, a.id, "m3");
    let body = StoredBody {
        html: None,
        text: Some(delivered.into()),
    };
    store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    let card = open(a.id, "m1");
    assert_eq!(card.status, Some(ShipmentStatus::Delivered));
    assert_eq!(card.emails, 3);
    assert_eq!(card.item.as_deref(), Some("Linen planner"));

    // B's delivery email stands alone.
    let card = open(b.id, "m1");
    assert_eq!(card.emails, 1);

    // In A, emails with the same number join only from outside Sent, Trash
    // and Drafts, with a subject about an order or a package, and within
    // 120 days.
    for (m, subject, date, label) in [
        ("m5", "Fwd: Delivered", start + 2 * DAY, "SENT"),
        ("m6", "Delivered", start + 2 * DAY, "TRASH"),
        ("m7", "Delivered", start + 2 * DAY, "DRAFT"),
        ("m8", "Hello again", start + 2 * DAY, "INBOX"),
        ("m9", "Delivered", start + 200 * DAY, "INBOX"),
    ] {
        store::upsert_thread(
            &mut db.conn(),
            a.id,
            &thread(m, m, "store@x.example", subject, date, &[label]),
        )
        .unwrap();
        let id = message_id(&db, a.id, m);
        let body = StoredBody {
            html: None,
            text: Some(delivered.into()),
        };
        store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    }
    assert_eq!(open(a.id, "m1").emails, 3);

    // An email found only by its tracking number, written in small letters.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread(
            "t11",
            "m11",
            "store@x.example",
            "Out for delivery",
            start + 2 * DAY,
            &["INBOX"],
        ),
    )
    .unwrap();
    let id = message_id(&db, a.id, "m11");
    let body = StoredBody {
        html: None,
        text: Some("Out for delivery today. Tracking number: 1z999aa10123456784.".into()),
    };
    store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    assert_eq!(open(a.id, "m1").emails, 4);

    // And one that writes it in groups, with no-break spaces between some.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread(
            "t13",
            "m13",
            "store@x.example",
            "Out for delivery",
            start + 2 * DAY,
            &["INBOX"],
        ),
    )
    .unwrap();
    let id = message_id(&db, a.id, "m13");
    let body = StoredBody {
        html: None,
        text: Some("Arriving today. Tracking number: 1Z\u{a0}999\u{a0}AA1 01 2345 6784".into()),
    };
    store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    assert_eq!(open(a.id, "m1").emails, 5);

    // A thin space, then a narrow no-break space, each in an email of its own.
    for (m, gap, emails) in [("m14", '\u{2009}', 6), ("m15", '\u{202f}', 7)] {
        store::upsert_thread(
            &mut db.conn(),
            a.id,
            &thread(
                m,
                m,
                "store@x.example",
                "Out for delivery",
                start + 2 * DAY,
                &["INBOX"],
            ),
        )
        .unwrap();
        let id = message_id(&db, a.id, m);
        let body = StoredBody {
            html: None,
            text: Some(format!(
                "Arriving today.\nTracking number: 1Z{gap}999{gap}AA1{gap}01{gap}2345{gap}6784\n"
            )),
        };
        store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
        assert_eq!(open(a.id, "m1").emails, emails, "{m}");
    }

    // Many nearer emails about orders whose bodies aren't cached don't
    // crowd out the ones that are.
    for i in 0..250 {
        let m = format!("n{i}");
        store::upsert_thread(
            &mut db.conn(),
            a.id,
            &thread(&m, &m, "store@x.example", "Order update", start, &["INBOX"]),
        )
        .unwrap();
    }
    assert_eq!(open(a.id, "m1").emails, 7);

    // The order ships as a second package too: the order confirmation
    // can't tell which is its own, so it keeps its own card.
    store::upsert_thread(
        &mut db.conn(),
        a.id,
        &thread(
            "t12",
            "m12",
            "store@x.example",
            "Your order has shipped",
            start + 2 * DAY,
            &["INBOX"],
        ),
    )
    .unwrap();
    let id = message_id(&db, a.id, "m12");
    let body = StoredBody {
        html: None,
        text: Some("Shipped. Tracking number: TRK55501234567. Order FP-77120.".into()),
    };
    store::set_body(&mut db.conn(), id, &body, &[]).unwrap();
    let card = open(a.id, "m1");
    assert_eq!(card.emails, 1);
    assert_eq!(card.status, Some(ShipmentStatus::Ordered));
    assert_eq!(card.tracking_number, None);
    // The shipping email still joins its own package's emails.
    assert_eq!(open(a.id, "m2").emails, 7);
}

fn message_id(db: &Db, account: AccountId, gmail: &str) -> MessageId {
    MessageId(
        db.conn()
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                (account.0, gmail),
                |r| r.get(0),
            )
            .unwrap(),
    )
}
