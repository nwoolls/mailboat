//! Which new mail notifies, by each account's own choice (Settings →
//! Notifications → Notify about). All mail here is made up.

use mail_core::db::store::{self, IncomingMessage, IncomingThread, StoredBody};
use mail_core::db::{accounts, erase, Db};
use mail_core::mail::notify::{self, Plan};
use mail_core::mail::{codes, notify_people};
use mail_core::model::*;
use mail_core::settings::{self, InboxCategories, NotificationContent};

const MAYA: &str = "maya@chen.example";
const SAM: &str = "sam@okafor.example";
const STRANGER: &str = "hello@shop.example";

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

fn person(email: &str) -> Address {
    Address {
        name: None,
        email: email.into(),
    }
}

struct Mail<'a> {
    id: &'a str,
    from: &'a str,
    labels: &'a [&'a str],
    subject: &'a str,
    snippet: &'a str,
    to: Vec<Address>,
}

fn store_mail(db: &Db, account: AccountId, mail: Mail<'_>) -> MessageId {
    store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: mail.id.into(),
            messages: vec![IncomingMessage {
                gmail_message_id: mail.id.into(),
                label_ids: mail.labels.iter().map(|l| l.to_string()).collect(),
                internal_date: mail_core::db::now_millis(),
                subject: mail.subject.into(),
                snippet: mail.snippet.into(),
                from: Some(person(mail.from)),
                to: mail.to,
                ..Default::default()
            }],
        },
    )
    .unwrap();
    db.conn()
        .query_row(
            "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
            (account, mail.id),
            |r| r.get(0),
        )
        .unwrap()
}

/// An ordinary email in the Inbox.
fn arrives(db: &Db, account: AccountId, id: &str, from: &str) -> MessageId {
    with_labels(db, account, id, from, &["INBOX", "UNREAD"])
}

fn with_labels(db: &Db, account: AccountId, id: &str, from: &str, labels: &[&str]) -> MessageId {
    let mail = Mail {
        id,
        from,
        labels,
        subject: "Lunch on Friday",
        snippet: "Are you around?",
        to: vec![],
    };
    store_mail(db, account, mail)
}

/// An email with a sign-in code: in the snippet, or only in its body.
fn code_arrives(db: &Db, account: AccountId, id: &str, from: &str, snippet: &str) -> MessageId {
    let mail = Mail {
        id,
        from,
        labels: &["INBOX", "UNREAD"],
        subject: "Your sign-in code",
        snippet,
        to: vec![],
    };
    store_mail(db, account, mail)
}

const CODE: &str = "Your sign-in code is 482913";
const NO_CODE_YET: &str = "Hello, and thanks for using our made-up service";

fn body_read(db: &Db, m: MessageId, text: &str) {
    let body = StoredBody {
        html: None,
        text: Some(text.into()),
    };
    store::set_body(&mut db.conn(), m, &body, &[]).unwrap();
}

fn wrote(db: &Db, account: AccountId, to: &str) {
    let mail = Mail {
        id: &format!("sent-{to}"),
        from: "me@x.example",
        labels: &["SENT"],
        subject: "Hello",
        snippet: "",
        to: vec![person(to)],
    };
    store_mail(db, account, mail);
}

fn choose(db: &Db, account: AccountId, about: NotifyAbout) {
    let saved = accounts::set_notify_about(&db.conn(), account, about).unwrap();
    assert_eq!(saved.notify_about, about);
}

fn list(db: &Db, email: &str) {
    notify_people::add(&db.conn(), &person(email)).unwrap();
}

fn written_to(db: &Db, on: bool) {
    notify_people::set_written_to(&db.conn(), on).unwrap();
}

fn show(db: &Db, content: NotificationContent) {
    let conn = db.conn();
    let mut s = settings::load(&conn).unwrap();
    s.notification_content = content;
    settings::save(&conn, &s).unwrap();
}

/// As the app does when mail arrives, all of it in the Inbox.
fn plan(db: &Db, account: AccountId, inbox: &[MessageId]) -> Plan {
    plan_all(db, account, inbox, inbox).unwrap()
}

fn plan_all(
    db: &Db,
    account: AccountId,
    inbox: &[MessageId],
    all: &[MessageId],
) -> mail_core::error::Result<Plan> {
    let conn = db.conn();
    let (found, needs_body) = codes::in_messages(&conn, inbox).unwrap();
    let with_code: Vec<MessageId> = found.iter().map(|c| c.message_id).collect();
    notify::plan(&conn, account, inbox, all, &with_code, &needs_body)
}

const EVERY_CONTENT: [NotificationContent; 3] = [
    NotificationContent::Everything,
    NotificationContent::Sender,
    NotificationContent::Nothing,
];

#[test]
fn each_account_goes_by_its_own_choice() {
    let db = Db::open_in_memory().unwrap();
    let (a, b, c) = (
        add_account(&db, "a"),
        add_account(&db, "b"),
        add_account(&db, "c"),
    );
    choose(&db, b, NotifyAbout::AllNew);
    choose(&db, c, NotifyAbout::People);
    list(&db, MAYA);
    for (account, skipped_notifies, stranger_notifies) in
        [(a, false, true), (b, true, true), (c, false, false)]
    {
        let maya = arrives(&db, account, "m1", MAYA);
        let stranger = arrives(&db, account, "m2", STRANGER);
        // Skipped the Inbox, so it's only in `all`.
        let skipped = with_labels(&db, account, "m3", MAYA, &["UNREAD"]);
        let plan = plan_all(&db, account, &[maya, stranger], &[maya, stranger, skipped]).unwrap();
        assert!(plan.now.contains(&maya));
        assert_eq!(plan.now.contains(&stranger), stranger_notifies);
        assert_eq!(plan.now.contains(&skipped), skipped_notifies);
        assert!(plan.later.is_empty());
    }
}

#[test]
fn people_are_the_ones_listed_and_the_ones_written_to_while_that_is_on() {
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    let both = "both@x.example";
    list(&db, both);
    // Written to from the other account, which counts too.
    wrote(&db, b, SAM);
    wrote(&db, b, both);
    let new = [
        arrives(&db, a, "m1", MAYA),
        arrives(&db, a, "m2", SAM),
        arrives(&db, a, "m3", both),
        arrives(&db, a, "m4", STRANGER),
    ];
    assert_eq!(plan(&db, a, &new).now, new[..3]);
    written_to(&db, false);
    assert_eq!(plan(&db, a, &new).now, [new[0], new[2]]);
    // No one listed, and the switch off: nothing.
    notify_people::remove(&db.conn(), MAYA).unwrap();
    notify_people::remove(&db.conn(), both).unwrap();
    assert_eq!(plan(&db, a, &new), Plan::default());
}

#[test]
fn a_person_is_their_address_in_any_case_and_never_their_name() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, " Maya@Chen.example ");
    wrote(&db, a, "Sam@Okafor.example");
    let maya = arrives(&db, a, "m1", "MAYA@chen.EXAMPLE");
    let sam = arrives(&db, a, "m2", "sAm@okafor.example");
    let pretender = arrives(&db, a, "m3", STRANGER);
    db.conn()
        .execute(
            "UPDATE messages SET from_name = ?1 WHERE id = ?2",
            (MAYA, pretender),
        )
        .unwrap();
    assert_eq!(plan(&db, a, &[maya, sam, pretender]).now, [maya, sam]);
    // Added again in another case: still one, now with a name.
    let again = Address {
        name: Some("Maya Chen".into()),
        email: MAYA.into(),
    };
    let saved = notify_people::add(&db.conn(), &again).unwrap();
    assert_eq!(saved.people.len(), 1);
    assert_eq!(saved.people[0].name.as_deref(), Some("Maya Chen"));
    let left = notify_people::remove(&db.conn(), "MAYA@CHEN.EXAMPLE").unwrap();
    assert!(left.people.is_empty());
    assert!(notify_people::add(&db.conn(), &person("not an address")).is_err());
}

#[test]
fn people_notify_from_any_category_where_the_inbox_only_does_from_primary() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let mut s = settings::load(&db.conn()).unwrap();
    s.inbox_categories = vec![InboxCategories {
        account_id: a,
        on: true,
        shown: vec![Category::Promotions],
    }];
    settings::save(&db.conn(), &s).unwrap();
    let m = with_labels(
        &db,
        a,
        "m1",
        MAYA,
        &["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"],
    );
    list(&db, MAYA);
    assert!(plan(&db, a, &[m]).now.is_empty());
    choose(&db, a, NotifyAbout::People);
    assert_eq!(plan(&db, a, &[m]).now, [m]);
}

#[test]
fn a_code_found_at_once_notifies_whoever_sent_it() {
    for content in EVERY_CONTENT {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        choose(&db, a, NotifyAbout::People);
        show(&db, content);
        let code = code_arrives(&db, a, "m1", STRANGER, CODE);
        let other = arrives(&db, a, "m2", STRANGER);
        let plan = plan(&db, a, &[code, other]);
        assert_eq!(plan.now, [code], "{content:?}");
        assert!(plan.later.is_empty());
    }
}

#[test]
fn a_code_only_in_the_body_notifies_once_it_is_read() {
    for content in EVERY_CONTENT {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        choose(&db, a, NotifyAbout::People);
        show(&db, content);
        let code = code_arrives(&db, a, "m1", STRANGER, NO_CODE_YET);
        let none = code_arrives(&db, a, "m2", STRANGER, NO_CODE_YET);
        let Plan { now, mut later } = plan(&db, a, &[code, none]);
        assert!(now.is_empty(), "{content:?}");
        // The wait ran out before either was read: both go on waiting.
        let settle = |later: &mut _| notify::settle(&db.conn(), a, later, true).unwrap();
        assert!(settle(&mut later).is_empty());
        assert!(!later.is_empty());
        body_read(&db, code, CODE);
        body_read(&db, none, "Nothing of the sort in here.");
        assert_eq!(settle(&mut later), [code], "{content:?}");
        assert!(later.is_empty());
        assert!(settle(&mut later).is_empty(), "told once");
    }
}

#[test]
fn someone_who_notifies_waits_only_for_a_banner_that_shows_codes() {
    for content in EVERY_CONTENT {
        let db = Db::open_in_memory().unwrap();
        let a = add_account(&db, "a");
        choose(&db, a, NotifyAbout::People);
        list(&db, MAYA);
        show(&db, content);
        let m = code_arrives(&db, a, "m1", MAYA, NO_CODE_YET);
        let Plan { now, mut later } = plan(&db, a, &[m]);
        if content == NotificationContent::Everything {
            assert!(now.is_empty());
            // Never read in time: the banner goes without the code, once.
            assert_eq!(
                notify::settle(&db.conn(), a, &mut later, true).unwrap(),
                [m]
            );
        } else {
            assert_eq!(now, [m]);
        }
        assert!(later.is_empty());
    }
}

#[test]
fn the_settings_are_read_again_after_the_wait() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    let maya = code_arrives(&db, a, "m1", MAYA, NO_CODE_YET);
    let code = code_arrives(&db, a, "m2", STRANGER, NO_CODE_YET);
    let settled = |change: &dyn Fn()| {
        let mut later = plan(&db, a, &[maya, code]).later;
        change();
        notify::settle(&db.conn(), a, &mut later, true).unwrap()
    };
    assert_eq!(settled(&|| ()), [maya]);
    let silence = || {
        accounts::set_notifications(&db.conn(), a, false).unwrap();
    };
    assert!(settled(&silence).is_empty());
    accounts::set_notifications(&db.conn(), a, true).unwrap();
    let off_the_list = || {
        notify_people::remove(&db.conn(), MAYA).unwrap();
    };
    assert!(settled(&off_the_list).is_empty());
    // Inbox by the time the wait runs out: an email that waited for a code
    // doesn't need one any more, and notifies once.
    let mut later = plan(&db, a, &[code]).later;
    choose(&db, a, NotifyAbout::Inbox);
    let settle = |later: &mut _| notify::settle(&db.conn(), a, later, true).unwrap();
    assert_eq!(settle(&mut later), [code]);
    assert!(settle(&mut later).is_empty());
    // And so does someone put on the list meanwhile.
    choose(&db, a, NotifyAbout::People);
    let mut later = plan(&db, a, &[code]).later;
    list(&db, STRANGER);
    assert_eq!(settle(&mut later), [code]);
}

#[test]
fn someone_taken_off_the_list_during_the_wait_still_notifies_for_a_code() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    let m = code_arrives(&db, a, "m1", MAYA, NO_CODE_YET);
    let mut later = plan(&db, a, &[m]).later;
    notify_people::remove(&db.conn(), MAYA).unwrap();
    let settle = |later: &mut _| notify::settle(&db.conn(), a, later, true).unwrap();
    assert!(settle(&mut later).is_empty());
    body_read(&db, m, CODE);
    assert_eq!(settle(&mut later), [m]);
    assert!(settle(&mut later).is_empty(), "told once");
}

/// One code isn't kept waiting by another email's slow download, and the
/// banners that go either way still wait to go together.
#[test]
fn a_code_shows_as_soon_as_its_own_body_is_read() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    let code = code_arrives(&db, a, "m1", STRANGER, NO_CODE_YET);
    let slow = code_arrives(&db, a, "m2", STRANGER, NO_CODE_YET);
    let maya = code_arrives(&db, a, "m3", MAYA, NO_CODE_YET);
    let mut later = plan(&db, a, &[code, slow, maya]).later;
    let settle = |later: &mut _, time_up| notify::settle(&db.conn(), a, later, time_up).unwrap();
    body_read(&db, code, CODE);
    assert_eq!(settle(&mut later, false), [code]);
    assert_eq!(settle(&mut later, true), [maya]);
    body_read(&db, slow, CODE);
    assert_eq!(settle(&mut later, false), [slow]);
    assert!(later.is_empty());
}

#[test]
fn ten_at_once_with_two_from_people_give_two_notifications() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    list(&db, SAM);
    let new: Vec<MessageId> = (0..10)
        .map(|i| {
            let from = match i {
                3 => MAYA,
                7 => SAM,
                _ => STRANGER,
            };
            arrives(&db, a, &format!("m{i}"), from)
        })
        .collect();
    let now = plan(&db, a, &new).now;
    assert_eq!(now, [new[3], new[7]]);
    let shown = notify::notices(&db.conn(), a, &now, None, NotificationContent::Everything);
    let titles: Vec<String> = shown.unwrap().into_iter().map(|n| n.title).collect();
    assert_eq!(titles, [MAYA, SAM]);
}

#[test]
fn nothing_shows_when_the_choice_or_the_people_cannot_be_read() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    list(&db, MAYA);
    let m = arrives(&db, a, "m1", MAYA);
    // A choice from a later version: the account still lists.
    let save = |about: &str| {
        db.conn()
            .execute("UPDATE accounts SET notify_about = ?1", [about])
            .unwrap();
    };
    save("somethingNew");
    assert!(plan_all(&db, a, &[m], &[m]).is_err());
    assert_eq!(accounts::list(&db.conn()).unwrap().len(), 1);
    save("people");
    // The switch matters only for someone who isn't listed.
    db.conn()
        .execute(
            "INSERT INTO app_settings (key, value) VALUES ('notifyWrittenTo', 'perhaps')",
            [],
        )
        .unwrap();
    let stranger = arrives(&db, a, "m2", STRANGER);
    assert!(plan_all(&db, a, &[stranger], &[stranger]).is_err());
    written_to(&db, true);
    assert_eq!(plan(&db, a, &[m]).now, [m]);
    db.conn()
        .execute_batch("ALTER TABLE notify_people RENAME TO gone")
        .unwrap();
    assert!(plan_all(&db, a, &[m], &[m]).is_err());
}

#[test]
fn an_account_with_notifications_off_shows_none_not_even_codes() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    list(&db, MAYA);
    accounts::set_notifications(&db.conn(), a, false).unwrap();
    let new = [
        arrives(&db, a, "m1", MAYA),
        code_arrives(&db, a, "m2", STRANGER, CODE),
        code_arrives(&db, a, "m3", STRANGER, NO_CODE_YET),
    ];
    for about in [NotifyAbout::Inbox, NotifyAbout::AllNew, NotifyAbout::People] {
        choose(&db, a, about);
        assert_eq!(plan(&db, a, &new), Plan::default(), "{about:?}");
    }
}

#[test]
fn a_new_account_follows_the_others_only_when_all_take_all_new_mail() {
    let db = Db::open_in_memory().unwrap();
    let about = |id| accounts::notify_about(&db.conn(), id).unwrap();
    let a = add_account(&db, "a");
    assert_eq!(about(a), NotifyAbout::Inbox);
    choose(&db, a, NotifyAbout::AllNew);
    let b = add_account(&db, "b");
    assert_eq!(about(b), NotifyAbout::AllNew);
    choose(&db, a, NotifyAbout::People);
    assert_eq!(about(add_account(&db, "c")), NotifyAbout::Inbox);
    accounts::set_notify_about_all(&db.conn(), NotifyAbout::People).unwrap();
    assert_eq!(about(add_account(&db, "d")), NotifyAbout::Inbox);
    // Signing in again keeps it.
    assert_eq!(add_account(&db, "a"), a);
    assert_eq!(about(a), NotifyAbout::People);
}

#[test]
fn removing_an_account_keeps_the_people_and_delete_all_data_does_not() {
    let db = Db::open_in_memory().unwrap();
    let (a, b) = (add_account(&db, "a"), add_account(&db, "b"));
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    written_to(&db, false);
    accounts::remove(&db.conn(), a).unwrap();
    assert!(accounts::notify_about(&db.conn(), a).is_err());
    let kept = notify_people::get(&db.conn()).unwrap();
    assert_eq!((kept.people.len(), kept.written_to), (1, false));
    // Back, it starts as a new one.
    let again = add_account(&db, "a");
    let about = accounts::notify_about(&db.conn(), again).unwrap();
    assert_eq!(about, NotifyAbout::Inbox);
    choose(&db, b, NotifyAbout::People);
    erase::erase_all(&mut db.conn()).unwrap();
    let after = notify_people::get(&db.conn()).unwrap();
    assert!(after.people.is_empty() && after.written_to);
}

#[test]
fn restoring_the_defaults_keeps_the_list() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    written_to(&db, false);
    notify_people::restore_defaults(&db.conn()).unwrap();
    let about = accounts::notify_about(&db.conn(), a).unwrap();
    assert_eq!(about, NotifyAbout::Inbox);
    let people = notify_people::get(&db.conn()).unwrap();
    assert!(people.written_to);
    assert_eq!(people.people.len(), 1);
}

/// An older version adds accounts without naming the new column, and saves
/// the settings' JSON with only what it knows.
#[test]
fn what_an_older_version_writes_leaves_the_choices_alone() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    choose(&db, a, NotifyAbout::People);
    list(&db, MAYA);
    written_to(&db, false);
    db.conn()
        .execute_batch(
            "INSERT OR REPLACE INTO app_settings (key, value)
               VALUES ('app', '{\"notifyFor\":\"allNew\"}');
             INSERT INTO accounts (id, google_sub, email, color, oauth_client, created_at)
               VALUES (90, 'old', 'old@x.example', '#5b8def', 'default', 0);",
        )
        .unwrap();
    let about = |id| accounts::notify_about(&db.conn(), id).unwrap();
    assert_eq!(about(a), NotifyAbout::People);
    assert_eq!(about(AccountId(90)), NotifyAbout::Inbox);
    let kept = notify_people::get(&db.conn()).unwrap();
    assert_eq!((kept.people.len(), kept.written_to), (1, false));
}
