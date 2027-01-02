//! Demo mode's made-up Google, driven by the app's real Gmail client and
//! sync: the demo mail syncs, sending lands in Sent and gets an answer,
//! scheduled mail arrives, and searches, labels and drafts work.

use crate::common;

use common::http;
use std::time::Duration;

use mail_core::compose;
use mail_core::compose::mime::{self, MimeMessage};
use mail_core::conversation_window::{self, Opening};
use mail_core::db::{accounts, query, Db};
use mail_core::demo::{self, DemoData, FakeGoogle, Timing};
use mail_core::gmail::GmailClient;
use mail_core::labels;
use mail_core::mail::suspicious::{Checker, Suspicion};
use mail_core::model::*;
use mail_core::nudges;
use mail_core::sync::*;

fn quick() -> Timing {
    Timing {
        reply_after: Duration::from_millis(50),
        arrivals: 0.002,
        imports: Duration::ZERO,
    }
}

async fn start() -> (FakeGoogle, DemoData) {
    let data = DemoData::builtin();
    (
        FakeGoogle::start(data.clone(), quick()).await.unwrap(),
        data,
    )
}

fn add_account(db: &Db, email: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: email,
            email,
            display_name: None,
            avatar_url: None,
            oauth_client: "demo",
        },
    )
    .unwrap()
    .id
}

async fn sync(db: &Db, gmail: &GmailClient, account: AccountId) -> SyncOutcome {
    let config = SyncConfig {
        body_prefetch: 5,
        ..SyncConfig::default()
    };
    let progress = |_: SyncProgress| {};
    SyncEngine {
        db,
        gmail,
        account,
        config: &config,
        progress: &progress,
    }
    .run()
    .await
    .unwrap()
}

fn view(db: &Db, view: MailView) -> Vec<ThreadSummary> {
    query::list_threads(
        &db.conn(),
        &ListQuery {
            accounts: AccountFilter::All,
            view,
            cursor: None,
            limit: 200,
        },
    )
    .unwrap()
    .threads
}

fn inbox(db: &Db) -> Vec<ThreadSummary> {
    view(
        db,
        MailView::System {
            label: SystemLabel::Inbox,
        },
    )
}

fn subject_in<'a>(threads: &'a [ThreadSummary], subject: &str) -> &'a ThreadSummary {
    threads
        .iter()
        .find(|t| t.subject == subject)
        .unwrap_or_else(|| panic!("no conversation \"{subject}\""))
}

/// Every Inbox category has demo mail, so the Inbox's tabs can be pictured
/// (Settings → Viewing → Inbox categories, with every category shown).
#[tokio::test]
async fn demo_mail_fills_every_inbox_category() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let mut ids = Vec::new();
    for account in &data.accounts {
        let id = add_account(&db, &account.email);
        let gmail = demo::client(http(), &google, &account.email);
        sync(&db, &gmail, id).await;
        ids.push(id);
    }
    let everything = vec![
        Category::Social,
        Category::Updates,
        Category::Forums,
        Category::Promotions,
    ];
    let split = query::CategorySplit::new(ids.iter().map(|id| (*id, everything.clone())));
    let counts = query::category_counts(&db.conn(), &AccountFilter::All, &split).unwrap();
    for category in Category::ALL {
        assert!(
            counts.iter().any(|c| c.category == category && c.total > 0),
            "no demo mail in {category:?}"
        );
    }
}

/// Emoji reactions can be shown: once their text is read, two people's sit
/// on one of your emails.
#[tokio::test]
async fn demo_mail_has_reactions_on_one_of_your_emails() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let work = &data.accounts[1].email;
    let id = add_account(&db, work);
    let gmail = demo::client(http(), &google, work);
    sync(&db, &gmail, id).await;
    let thread = subject_in(&inbox(&db), "Fernhill rebrand: round 2 feedback").id;
    let messages = || query::thread_detail(&db.conn(), thread).unwrap().messages;
    for m in messages() {
        mail_core::sync::fetch_body(&db, &gmail, m.id)
            .await
            .unwrap();
    }
    let messages = messages();
    let on_mine: Vec<_> = messages
        .iter()
        .filter_map(|m| m.reaction.as_ref().map(|r| (m, r)))
        .map(|(m, r)| {
            let answered = messages.iter().find(|a| a.id == r.on).unwrap();
            assert_eq!(&answered.from.email, work);
            (m.from.name.as_deref().unwrap(), r.emoji.as_str())
        })
        .collect();
    assert_eq!(on_mine, [("Lena Fischer", "🎉"), ("Jordan Park", "👍")]);
}

/// Translate can be shown: one email is in Portuguese, long enough for its
/// language to be told.
#[test]
fn demo_mail_has_an_email_in_another_language() {
    let data = serde_json::from_str::<serde_json::Value>(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../demo/mail.json"
    )))
    .unwrap();
    let conversations = data["accounts"][0]["conversations"].as_array().unwrap();
    let email = conversations
        .iter()
        .map(|c| &c["messages"][0])
        .find(|m| m["subject"] == "A sua oficina de azulejos")
        .expect("the email in Portuguese");
    let text = email["text"].as_str().unwrap();
    assert!(text.contains("está confirmada") && text.len() > 200);
}

/// Sending one works there too: Google's copy reads back as a reaction, and
/// nobody answers it, as they do an email.
#[tokio::test]
async fn a_reaction_can_be_sent_in_the_demo() {
    let data = DemoData::builtin();
    let timing = Timing {
        arrivals: 1000.0,
        ..quick()
    };
    let google = FakeGoogle::start(data.clone(), timing).await.unwrap();
    let db = Db::open_in_memory().unwrap();
    let work = &data.accounts[1].email;
    let id = add_account(&db, work);
    let gmail = demo::client(http(), &google, work);
    sync(&db, &gmail, id).await;
    let thread = subject_in(&inbox(&db), "Fernhill rebrand: round 2 feedback").id;
    let messages = || query::thread_detail(&db.conn(), thread).unwrap().messages;
    let before = messages();
    let on = before.iter().rfind(|m| m.can_react).unwrap().id;
    let secrets = mail_core::auth::tokens::MemoryStore::default();
    compose::react::react(&db, &gmail, &secrets, on, "🎉")
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    sync(&db, &gmail, id).await;
    let after = messages();
    let new: Vec<_> = after
        .iter()
        .filter(|m| before.iter().all(|b| b.id != m.id))
        .collect();
    let [mine] = new[..] else {
        panic!("{} new emails", new.len())
    };
    let expected = Some(Reaction {
        emoji: "🎉".into(),
        on,
    });
    assert_eq!(mine.reaction, expected);
    // Read again from the email itself.
    db.conn()
        .execute(
            "UPDATE messages SET reaction = NULL WHERE id = ?1",
            [mine.id],
        )
        .unwrap();
    db.conn()
        .execute(
            "DELETE FROM message_bodies WHERE message_id = ?1",
            [mine.id],
        )
        .unwrap();
    mail_core::sync::fetch_body(&db, &gmail, mine.id)
        .await
        .unwrap();
    assert_eq!(messages().last().unwrap().reaction, expected);
}

#[tokio::test]
async fn both_demo_accounts_sync_into_a_unified_inbox() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    for account in &data.accounts {
        let id = add_account(&db, &account.email);
        let gmail = demo::client(http(), &google, &account.email);
        let outcome = sync(&db, &gmail, id).await;
        assert_eq!(outcome.kind, SyncKind::Full);
    }
    let inbox = inbox(&db);
    let accounts: std::collections::BTreeSet<_> = inbox.iter().map(|t| t.account_id).collect();
    assert_eq!(accounts.len(), 2, "mail from both accounts");

    let lisbon = subject_in(&inbox, "Lisbon in May?");
    assert_eq!(lisbon.message_count, 5);
    // It opens in a window of its own, named by its subject.
    let opening = conversation_window::opening(&db.conn(), ["main"].into_iter(), lisbon.id);
    assert!(matches!(opening, Ok(Opening::New { title, .. }) if title == "Lisbon in May?"));
    assert!(lisbon.unread && lisbon.starred && lisbon.has_attachments);
    assert_eq!(lisbon.label_ids.len(), 1, "Travel");
    let names: Vec<_> = lisbon.senders.iter().map(|s| s.name.clone()).collect();
    assert!(names.contains(&Some("Maya Chen".into())), "{names:?}");

    // Non-ASCII names come through decoded, as Gmail gives them.
    let casa = subject_in(&inbox, "Your stay at Casa Azul");
    assert_eq!(casa.senders[0].name.as_deref(), Some("Tomás Silva"));

    // Sent, drafts, spam and trash are where Gmail keeps them.
    let sent = view(
        &db,
        MailView::System {
            label: SystemLabel::Sent,
        },
    );
    subject_in(&sent, "That book I mentioned");
    let drafts = view(
        &db,
        MailView::System {
            label: SystemLabel::Draft,
        },
    );
    assert!(subject_in(&drafts, "Packing list").only_draft);
    let spam = view(
        &db,
        MailView::System {
            label: SystemLabel::Spam,
        },
    );
    assert!(subject_in(&spam, "You've been selected!!! Claim your prize now").in_spam);
    let trash = view(
        &db,
        MailView::System {
            label: SystemLabel::Trash,
        },
    );
    assert!(subject_in(&trash, "Autumn notebooks are here").in_trash);
    assert!(
        !inbox.iter().any(|t| t.subject.starts_with("You've been")),
        "spam stays out of the Inbox"
    );
}

#[tokio::test]
async fn bodies_attachments_and_the_original_come_from_the_real_message() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = &data.accounts[0].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    sync(&db, &gmail, id).await;
    let lisbon = subject_in(&inbox(&db), "Lisbon in May?").id;
    let detail = query::thread_detail(&db.conn(), lisbon).unwrap();
    let newest = detail.messages.last().unwrap().id;
    let body = fetch_body(&db, &gmail, newest).await.unwrap();
    assert!(body.text.unwrap().contains("book by Friday"));
    let files = mail_core::db::store::attachments_for(&db.conn(), newest).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].filename, "Lisbon itinerary.pdf");

    let gmail_id = mail_core::db::store::message_gmail_ref(&db.conn(), newest)
        .unwrap()
        .1;
    let raw = gmail.message_raw(&gmail_id).await.unwrap();
    let raw = String::from_utf8_lossy(&raw);
    assert!(raw.contains("Message-ID:") && raw.contains("In-Reply-To:"));
}

#[tokio::test]
async fn sending_lands_in_sent_and_the_other_person_answers() {
    let data = DemoData::builtin();
    // No scheduled mail arriving meanwhile.
    let timing = Timing {
        arrivals: 1000.0,
        ..quick()
    };
    let google = FakeGoogle::start(data.clone(), timing).await.unwrap();
    let db = Db::open_in_memory().unwrap();
    let account = &data.accounts[0];
    let id = add_account(&db, &account.email);
    let gmail = demo::client(http(), &google, &account.email);
    sync(&db, &gmail, id).await;
    let lisbon = subject_in(&inbox(&db), "Lisbon in May?").clone();
    let thread_gmail_id = {
        let conn = db.conn();
        conn.query_row(
            "SELECT gmail_thread_id FROM threads WHERE id = ?1",
            [lisbon.id],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    let raw = mime::build(&MimeMessage {
        from: Address {
            name: Some(account.name.clone()),
            email: account.email.clone(),
        },
        to: vec![Address {
            name: Some("Maya Chen".into()),
            email: "maya@chen.example".into(),
        }],
        subject: "Re: Lisbon in May?".into(),
        text: "Yes, book it!".into(),
        ..Default::default()
    })
    .unwrap();
    gmail
        .send_message(&raw, Some(&thread_gmail_id))
        .await
        .unwrap();

    // Sync until Maya's answer is in. On a busy machine the sync right after
    // sending can already find it (it comes `reply_after` later), so the
    // test doesn't count on a sync between the two.
    let mut arrived = Vec::new();
    for _ in 0..100 {
        let outcome = sync(&db, &gmail, id).await;
        assert_eq!(outcome.kind, SyncKind::Incremental);
        arrived.extend(outcome.new_inbox);
        if !arrived.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(arrived.len(), 1, "Maya's answer arrives as new mail");

    let after = subject_in(&inbox(&db), "Lisbon in May?").clone();
    assert_eq!(
        after.message_count, 7,
        "the sent reply and the answer join it"
    );
    assert!(after.unread);
    let detail = query::thread_detail(&db.conn(), after.id).unwrap();
    assert!(
        detail.messages.iter().any(|m| m.from.email == account.email
            && !m.draft
            && m.snippet.contains("Yes, book it!")),
        "the sent reply joins the conversation"
    );
    let body = fetch_body(&db, &gmail, arrived[0]).await.unwrap();
    assert!(body.text.unwrap().contains("book the apartment tonight"));

    // Its notification is about the conversation, so it has the buttons.
    let content = mail_core::settings::NotificationContent::Everything;
    let shown = mail_core::mail::notify::notices(&db.conn(), id, &arrived, None, content).unwrap();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].title, "Maya Chen");
    let about = shown[0].thread.as_ref().unwrap();
    assert_eq!(about.find(&db.conn()).unwrap(), Some((id, after.id)));
}

#[tokio::test]
async fn scheduled_mail_arrives_later() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = &data.accounts[0].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    // The sign-in code is due 45 s after the clock starts (the window
    // has loaded), scaled to 90 ms here.
    let arrived = |db: &Db| {
        inbox(db)
            .iter()
            .any(|t| t.subject == "Your Harbor Bank sign-in code")
    };
    sync(&db, &gmail, id).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    sync(&db, &gmail, id).await;
    assert!(!arrived(&db), "nothing arrives before the clock starts");
    google.start_clock();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let outcome = sync(&db, &gmail, id).await;
    assert!(arrived(&db));
    let codes = mail_core::mail::codes::in_messages(&db.conn(), &outcome.new_inbox).unwrap();
    assert_eq!(codes.0.len(), 1, "the code shows as it arrives");
    assert_eq!(codes.0[0].code, "482913");
}

#[tokio::test]
async fn searches_labels_and_actions_work_like_gmail() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = &data.accounts[1].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    sync(&db, &gmail, id).await;

    let found = gmail
        .search_threads(None, Some("from:lena has:attachment"), false, None, 50)
        .await
        .unwrap();
    assert_eq!(found.threads.len(), 1);
    let none = gmail
        .search_threads(None, Some("from:lena -fernhill"), false, None, 50)
        .await
        .unwrap();
    assert!(none.threads.is_empty());

    let label = gmail.create_label("Ideas").await.unwrap();
    let thread = &found.threads[0].id;
    gmail
        .modify_thread(thread, &[label.id.as_str()], &["INBOX"])
        .await
        .unwrap();
    sync(&db, &gmail, id).await;
    assert!(
        !inbox(&db)
            .iter()
            .any(|t| t.subject == "Fernhill rebrand: round 2 feedback"),
        "archived"
    );
    let labelled = gmail
        .search_threads(Some(&label.id), None, false, None, 50)
        .await
        .unwrap();
    assert_eq!(labelled.threads.len(), 1);

    let drafts = gmail.list_drafts(None).await.unwrap();
    assert!(drafts.drafts.is_empty(), "the work account has no drafts");
    // The work account starts with the demo's own rules.
    let filters = gmail.filters().await.unwrap();
    assert_eq!(filters.filter.len(), data.accounts[1].rules.len());
    let send_as = gmail.send_as().await.unwrap();
    assert!(send_as.send_as[0]
        .signature
        .as_deref()
        .unwrap()
        .contains("Northwind"));
}

#[tokio::test]
async fn another_account_s_token_sees_only_its_own_mail() {
    let (google, data) = start().await;
    let personal = demo::client(http(), &google, &data.accounts[0].email);
    let work = demo::client(http(), &google, &data.accounts[1].email);
    let mine = personal
        .search_threads(None, Some("lisbon"), false, None, 50)
        .await
        .unwrap();
    assert!(!mine.threads.is_empty());
    let theirs = work
        .search_threads(None, Some("lisbon"), false, None, 50)
        .await
        .unwrap();
    assert!(theirs.threads.is_empty());
    let stranger = demo::client(http(), &google, "nobody@x.example");
    assert!(stranger.profile().await.is_err());
}

#[tokio::test]
async fn prepare_adds_the_accounts_synced_with_their_summaries() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    assert_eq!(added.len(), data.accounts.len());
    // Its addresses with their own mail server, on their account, from the
    // first start of the demo.
    let servers = mail_core::smtp::list(&db.conn()).unwrap();
    assert_eq!(servers.len(), data.mail_servers.len());
    assert!(!servers.is_empty());
    for want in &data.mail_servers {
        let (owner, _) = added.iter().find(|(_, e)| *e == want.account).unwrap();
        let got = servers.iter().find(|s| s.email == want.email).unwrap();
        assert_eq!(got.account_id, *owner);
        assert_eq!(
            (got.host.as_str(), got.port),
            (want.host.as_str(), want.port)
        );
        assert_eq!(got.security, want.security);
        assert_eq!(got.username, want.username);
    }
    let server_ids: Vec<i64> = servers.iter().map(|s| s.id).collect();
    let all = accounts::list(&db.conn()).unwrap();
    assert!(all.iter().all(|a| a.missing_permissions.is_empty()));
    assert_eq!(all[0].color, data.accounts[0].color.clone().unwrap());
    let inbox = inbox(&db);
    let lisbon = subject_in(&inbox, "Lisbon in May?").id;
    let lines = mail_core::ai::summaries::current_lines(&db.conn(), &[lisbon]).unwrap();
    assert_eq!(lines.len(), 1);
    assert!(lines[0].text.starts_with("Maya found cheap flights"));
    let reader = mail_core::ai::summaries::current(
        &db.conn(),
        lisbon,
        mail_core::ai::summaries::SummaryKind::Full,
    )
    .unwrap()
    .unwrap();
    assert!(reader.text.starts_with("- Maya wants to book"));

    // The demo's templates, saved as if the owner had written them, once:
    // preparing again (a later start of the demo) doesn't add them twice.
    let names = |db: &Db| -> Vec<String> {
        mail_core::templates::list(&db.conn())
            .unwrap()
            .into_iter()
            .map(|t| t.input.name)
            .collect()
    };
    assert_eq!(names(&db).len(), data.templates.len());
    assert!(names(&db).contains(&"Change control".to_string()));
    demo::prepare(&db, &http(), &google, &data).await.unwrap();
    assert_eq!(names(&db).len(), data.templates.len());

    // Its saved searches too, once, each showing some of the demo's mail.
    let folders = mail_core::saved_searches::list(&db.conn()).unwrap();
    assert_eq!(folders.len(), data.saved_searches.len());
    for folder in folders.iter().filter(|f| f.local) {
        let shown = mail_core::db::query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: folder.accounts(),
                view: MailView::SavedSearch { id: folder.id },
                cursor: None,
                limit: 50,
            },
        )
        .unwrap();
        assert!(!shown.threads.is_empty(), "{} is empty", folder.name);
    }
    assert!(folders.iter().any(|f| f.account.is_some()));
    assert!(folders.iter().any(|f| !f.local));

    // The work account notifies only about a few people, who are listed.
    let about: Vec<NotifyAbout> = accounts::list(&db.conn())
        .unwrap()
        .iter()
        .map(|a| a.notify_about)
        .collect();
    assert_eq!(about, [NotifyAbout::Inbox, NotifyAbout::People]);
    let people = mail_core::mail::notify_people::get(&db.conn()).unwrap();
    let names: Vec<_> = people
        .people
        .iter()
        .filter_map(|p| p.name.as_deref())
        .collect();
    assert_eq!(names, ["Lena Fischer", "Priya Raman"]);
    assert!(people.written_to);

    // Preparing again kept the same addresses with their own mail server.
    let again: Vec<i64> = mail_core::smtp::list(&db.conn())
        .unwrap()
        .iter()
        .map(|s| s.id)
        .collect();
    assert_eq!(again, server_ids);
}

/// The accounts start with rules, and a vacation reply that is on but not
/// started yet (so no banner shows over the demo's other screens).
#[tokio::test]
async fn the_demo_accounts_start_with_rules_and_a_scheduled_vacation() {
    let (google, data) = start().await;
    let http = http();

    let personal = demo::client(http.clone(), &google, &data.accounts[0].email);
    let filters = personal.filters().await.unwrap().filter;
    assert_eq!(filters.len(), data.accounts[0].rules.len());
    // A rule's label names became the account's label IDs, and "skip the
    // inbox" and "mark as read" became removed labels.
    let travel = filters
        .iter()
        .find(|f| f.criteria.from.as_deref() == Some("bookings@ternair.example"))
        .unwrap();
    assert!(travel.action.add_label_ids.contains(&"STARRED".to_string()));
    assert!(travel
        .action
        .add_label_ids
        .iter()
        .any(|l| l.starts_with("Label_")));
    let newsletter = filters
        .iter()
        .find(|f| f.criteria.from.as_deref() == Some("letters@slowweb.example"))
        .unwrap();
    assert_eq!(newsletter.action.remove_label_ids, ["INBOX", "UNREAD"]);
    let vacation = personal.vacation().await.unwrap();
    assert!(vacation.enable_auto_reply);
    let start: i64 = vacation.start_time.unwrap().parse().unwrap();
    let end: i64 = vacation.end_time.unwrap().parse().unwrap();
    let now = mail_core::db::now_millis();
    assert!(start > now && end > start, "{start} {end} {now}");

    let work = demo::client(http, &google, &data.accounts[1].email);
    assert!(!work.vacation().await.unwrap().enable_auto_reply);
}

#[tokio::test]
async fn a_labels_color_and_visibility_change_in_demo_mode_and_sync_back() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = data.accounts[0].email.clone();
    let id = add_account(&db, &email);
    let gmail = demo::client(http(), &google, &email);
    sync(&db, &gmail, id).await;
    let travel = query::user_labels(&db.conn(), &AccountFilter::Only(vec![id]))
        .unwrap()
        .into_iter()
        .find(|l| l.name == "Travel")
        .expect("the demo's Travel label");
    let gmail_for = |_| Ok(demo::client(http(), &google, &email));
    for change in [
        labels::LabelChange::Color(Some("#16a766".into())),
        labels::LabelChange::Sidebar(LabelSidebar::ShowIfUnread),
        labels::LabelChange::OnConversations(false),
    ] {
        labels::change(&db, &gmail_for, travel.id, change)
            .await
            .unwrap();
    }
    // Synced again from the stand-in server, not only the cache's own copy:
    // labels are read again once five minutes have passed since the last
    // read (here, set back), even with no label change in the history.
    db.conn()
        .execute("UPDATE sync_state SET labels_synced_at = 0", [])
        .unwrap();
    db.conn()
        .execute("UPDATE labels SET color_bg = NULL, list_visibility = 'labelShow', message_visibility = 'show'", [])
        .unwrap();
    sync(&db, &gmail, id).await;
    let travel = query::user_labels(&db.conn(), &AccountFilter::Only(vec![id]))
        .unwrap()
        .into_iter()
        .find(|l| l.name == "Travel")
        .unwrap();
    assert_eq!(travel.color_bg.as_deref(), Some("#16a766"));
    assert_eq!(travel.color_fg.as_deref(), Some("#000000"));
    assert_eq!(travel.sidebar, LabelSidebar::ShowIfUnread);
    assert!(!travel.on_conversations);
}

/// Send again on the demo's sent invoice: the conversation says it holds
/// an email you sent, and the copy keeps its recipients and its file.
#[tokio::test]
async fn send_again_copies_the_sent_invoice_with_its_attachment() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let work = &data.accounts[1];
    let id = add_account(&db, &work.email);
    let gmail = demo::client(http(), &google, &work.email);
    sync(&db, &gmail, id).await;
    let sent = view(
        &db,
        MailView::System {
            label: SystemLabel::Sent,
        },
    );
    let invoice = subject_in(&sent, "Invoice 2041: Fernhill rebrand, phase 1").clone();
    assert!(invoice.in_sent);
    // Received mail only: not in Sent, so Send again doesn't apply.
    assert!(inbox(&db).iter().any(|t| !t.in_sent));
    let source = compose::again::source(&db, &gmail, invoice.id)
        .await
        .unwrap();
    assert!(source.from_still_yours);
    assert_eq!(source.from.email, work.email);
    assert_eq!(source.subject, "Invoice 2041: Fernhill rebrand, phase 1");
    assert_eq!(source.to.len(), 1);
    assert!(!source.bcc_unknown);
    let files: Vec<_> = source
        .attachments
        .iter()
        .map(|a| a.filename.as_str())
        .collect();
    assert_eq!(files, ["Invoice 2041.pdf"]);
    assert!(source.text.contains("Attached is the invoice"));
}

/// What the features gallery shows from the work account: Reply all to the
/// client's newest email copies a colleague of hers who isn't in the
/// account's contacts, so the composer marks her as outside the
/// organization; the studio-wide email's recipient line is long enough for
/// Details; and the personal account counts as a personal Gmail account
/// (`AccountData::personal`), so it is never warned about.
#[tokio::test]
async fn the_demo_shows_outside_recipients_and_a_long_recipient_line() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let personal = &data.accounts[0];
    let work = &data.accounts[1];
    assert!(google.is_personal(&personal.email));
    assert!(!google.is_personal(&work.email));

    // As the composer asks in demo mode (`FakeGoogle::outside_rule`): the
    // personal account is never warned about, the work account is.
    let mine = add_account(&db, &personal.email);
    assert!(!google.outside_rule(&db, mine).unwrap().workspace);
    assert!(compose::outside::rule(&db.conn(), mine).unwrap().workspace);

    let id = add_account(&db, &work.email);
    let gmail = demo::client(http(), &google, &work.email);
    sync(&db, &gmail, id).await;
    compose::contacts::refresh_google(&db, &gmail, id)
        .await
        .unwrap();
    let rule = google.outside_rule(&db, id).unwrap();
    assert!(rule.workspace);
    assert_eq!(rule.domains, ["northwind.example"]);
    assert!(rule.known.iter().any(|a| a == "lena@fernhill.example"));
    assert!(!rule.known.iter().any(|a| a == "rosa@fernhill.example"));

    let threads = inbox(&db);
    let fernhill = subject_in(&threads, "Fernhill rebrand: round 2 feedback").id;
    let detail = query::thread_detail(&db.conn(), fernhill).unwrap();
    let newest = detail.messages.last().unwrap();
    assert!(newest.cc.iter().any(|a| a.email == "rosa@fernhill.example"));

    let benefits = subject_in(&threads, "Benefits enrollment closes Friday").id;
    let detail = query::thread_detail(&db.conn(), benefits).unwrap();
    assert_eq!(detail.messages[0].to.len(), 8);
}

/// The newsletter's link carries tracking codes, so the demo shows them
/// coming off: the link the email's page holds opens without them.
#[test]
fn the_demo_newsletters_link_opens_without_its_tracking_codes() {
    let data = DemoData::builtin();
    let html = data.accounts[0]
        .conversations
        .iter()
        .flat_map(|c| &c.messages)
        .filter_map(|m| m.html.as_deref())
        .find(|h| h.contains("paperleaf.example/autumn"))
        .unwrap();
    assert!(html.contains("utm_source="));
    let page = mail_core::mail::sanitize::sanitize_html(html, true).document;
    let start = page.find(mail_core::mail::links::link_base()).unwrap();
    let href = &page[start..page[start..].find('"').unwrap() + start];
    let opens = mail_core::mail::links::unwrap(&href.replace("&amp;", "&")).unwrap();
    assert_eq!(opens, "https://paperleaf.example/autumn");
}

#[tokio::test]
async fn one_email_can_be_labeled_trashed_and_brought_back_in_demo_mode() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = &data.accounts[0].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    sync(&db, &gmail, id).await;
    let thread = inbox(&db)
        .into_iter()
        .find(|t| t.message_count >= 2)
        .expect("a conversation with replies");
    let detail = query::thread_detail(&db.conn(), thread.id).unwrap();
    let first = detail.messages[0].id;
    let (_, _, gmail_id) = mail_core::db::store::message_ref(&db.conn(), first).unwrap();

    let label = gmail.create_label("Kept").await.unwrap();
    gmail
        .modify_message(&gmail_id, &[label.id.as_str()], &[])
        .await
        .unwrap();
    gmail.trash_message(&gmail_id).await.unwrap();
    sync(&db, &gmail, id).await;
    let after = query::thread_detail(&db.conn(), thread.id).unwrap();
    assert!(after.messages[0].trashed && !after.messages[0].in_inbox);
    assert_eq!(
        after.messages[0].label_ids.len(),
        detail.messages[0].label_ids.len() + 1
    );
    assert!(after.messages[1..].iter().all(|m| !m.trashed));
    let trash = MailView::System {
        label: SystemLabel::Trash,
    };
    assert!(view(&db, trash.clone()).iter().any(|t| t.id == thread.id));
    assert!(
        inbox(&db).iter().any(|t| t.id == thread.id),
        "the rest stays"
    );

    gmail.untrash_message(&gmail_id).await.unwrap();
    sync(&db, &gmail, id).await;
    assert!(!view(&db, trash).iter().any(|t| t.id == thread.id));
}

/// The shipment as the reader shows it, from the stored emails: the order
/// confirmation joins the shipping email's card, which keeps the furthest
/// status, Shipped, on both.
#[tokio::test]
async fn the_demo_shipment_card_joins_its_order_email() {
    use mail_core::mail::shipment::{self, ShipmentStatus};
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let email = &data.accounts[0].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    sync(&db, &gmail, id).await;
    let message = |subject: &str| -> MessageId {
        db.conn()
            .query_row(
                "SELECT id FROM messages WHERE subject = ?1",
                [subject],
                |r| r.get(0),
            )
            .unwrap()
    };
    let ordered = message("Thanks for your Paperleaf order");
    let shipped = message("Your Paperleaf order has shipped");
    for m in [ordered, shipped] {
        fetch_body(&db, &gmail, m).await.unwrap();
    }
    for (m, subject) in [
        (ordered, "Thanks for your Paperleaf order"),
        (shipped, "Your Paperleaf order has shipped"),
    ] {
        let body = mail_core::db::store::get_body(&db.conn(), m)
            .unwrap()
            .unwrap();
        let own = shipment::from_body(subject, &body).expect(subject);
        let card = shipment::join(&db, m, own).unwrap();
        assert_eq!(card.status, Some(ShipmentStatus::Shipped), "{subject}");
        assert_eq!(card.emails, 2, "{subject}");
        assert_eq!(card.store.as_deref(), Some("Paperleaf"), "{subject}");
        assert!(card.expected.is_some(), "{subject}");
    }
}

#[tokio::test]
async fn muting_in_the_demo_labels_and_archives_the_conversation() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let thread = subject_in(&inbox(&db), "Lunch?").id;
    let gmail_for = |account: AccountId| -> mail_core::Result<GmailClient> {
        let (_, email) = added.iter().find(|(id, _)| *id == account).unwrap();
        Ok(demo::client(http(), &google, email))
    };
    let applied = mail_core::actions::set_muted(&db, gmail_for, &[thread], true).await;
    let applied = applied.unwrap();
    assert!(applied.refused.is_empty(), "{:?}", applied.error);
    assert_eq!(applied.changed, vec![thread]);
    let summary = mail_core::db::query::thread_summary(&db.conn(), thread).unwrap();
    assert!(summary.muted && !summary.in_inbox);
    assert!(inbox(&db).iter().all(|t| t.id != thread));
}

#[tokio::test]
async fn the_demo_has_mail_to_reply_to_and_mail_waiting_for_an_answer() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let subjects = |view: MailView| -> Vec<String> {
        let query = ListQuery {
            accounts: AccountFilter::All,
            view,
            cursor: None,
            limit: 50,
        };
        let page = query::list_threads(&db.conn(), &query).unwrap();
        page.threads.into_iter().map(|t| t.subject).collect()
    };
    assert_eq!(subjects(MailView::ToReply), ["Photos for the launch page"]);
    assert_eq!(
        subjects(MailView::Waiting),
        ["That book I mentioned", "Font license for Fernhill"]
    );
    // The Inbox marks the one to answer, still so with the emails' whole
    // text downloaded, and dismissing it empties the view.
    let account = |email: &str| added.iter().find(|(_, e)| e == email).unwrap().0;
    let gmail = demo::client(http(), &google, "alex@northwind.example");
    let mut row = subject_in(&inbox(&db), "Photos for the launch page").clone();
    assert_eq!(row.account_id, account("alex@northwind.example"));
    let message = query::thread_detail(&db.conn(), row.id).unwrap().messages[0].id;
    fetch_body(&db, &gmail, message).await.unwrap();
    let now = mail_core::db::now_millis();
    nudges::mark(&db.conn(), std::slice::from_mut(&mut row), now).unwrap();
    assert_eq!(row.nudge.map(|n| n.kind), Some(nudges::NudgeKind::Reply));
    nudges::dismiss(&db.conn(), message, true, now).unwrap();
    assert!(subjects(MailView::ToReply).is_empty());
}

#[tokio::test]
async fn the_demo_has_a_sender_that_imitates_a_client_and_a_misleading_link() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let checker = Checker::default();
    let mut found = Vec::new();
    for thread in inbox(&db) {
        let account = data
            .accounts
            .iter()
            .find(|a| accounts::get(&db.conn(), thread.account_id).unwrap().email == a.email);
        let gmail = demo::client(http(), &google, &account.unwrap().email);
        let messages = query::thread_detail(&db.conn(), thread.id)
            .unwrap()
            .messages;
        for m in messages {
            fetch_body(&db, &gmail, m.id).await.unwrap();
            if let Some(s) = checker.find(&db, m.id).unwrap() {
                found.push((thread.subject.clone(), s));
            }
        }
    }
    // These two, and nothing else in the demo's Inbox.
    found.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        found,
        [
            (
                "Confirm your card to keep your booking".to_string(),
                Suspicion::Link {
                    shown: "casa-azul.example".into(),
                    goes_to: "guest-payments.example".into(),
                }
            ),
            (
                "Our bank details have changed".to_string(),
                Suspicion::Imitates {
                    domain: "fernhi11.example".into(),
                    known: "fernhill.example".into(),
                }
            ),
        ]
    );
}

#[tokio::test]
async fn a_first_run_demo_starts_empty_and_each_sign_in_adds_the_next_account() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    demo::prepare_empty(&db, &data).unwrap();
    assert!(accounts::list(&db.conn()).unwrap().is_empty());
    assert_eq!(
        mail_core::templates::list(&db.conn()).unwrap().len(),
        data.templates.len()
    );

    for expected in &data.accounts {
        // The saved searches and mail servers wait for the last account.
        assert!(mail_core::saved_searches::list(&db.conn())
            .unwrap()
            .is_empty());
        assert!(mail_core::smtp::list(&db.conn()).unwrap().is_empty());
        let id = demo::add_next_account(&db, &http(), &google, &data)
            .await
            .unwrap()
            .expect("an account still to add");
        let account = accounts::get(&db.conn(), id).unwrap();
        assert_eq!(account.email, expected.email);
        // Synced once, as the full demo's are before the window opens.
        let own = query::list_threads(
            &db.conn(),
            &ListQuery {
                accounts: AccountFilter::Only(vec![id]),
                view: MailView::System {
                    label: SystemLabel::Inbox,
                },
                cursor: None,
                limit: 200,
            },
        )
        .unwrap()
        .threads;
        // No message naming the account: CodeQL counts anything from
        // `add_next_account` as private, even the id. The line says which
        // check failed.
        assert!(!own.is_empty());
    }
    assert_eq!(
        mail_core::saved_searches::list(&db.conn()).unwrap().len(),
        data.saved_searches.len()
    );
    assert_eq!(
        mail_core::smtp::list(&db.conn()).unwrap().len(),
        data.mail_servers.len()
    );
    assert_eq!(
        demo::add_next_account(&db, &http(), &google, &data)
            .await
            .unwrap(),
        None
    );
}

#[tokio::test]
async fn the_demo_lists_offer_unsubscribe_and_leaving_works_without_sending() {
    use mail_core::auth::tokens::MemoryStore;
    use mail_core::unsubscribe::{self, OneClick, Outcome, Unsubscribe, UnsubscribeKind};
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let newest = |subject: &str| -> MessageMeta {
        let thread = subject_in(&inbox(&db), subject).id;
        let detail = query::thread_detail(&db.conn(), thread).unwrap();
        detail.messages.last().unwrap().clone()
    };
    let gmail_for = |account: AccountId| -> GmailClient {
        let (_, email) = added.iter().find(|(id, _)| *id == account).unwrap();
        demo::client(http(), &google, email)
    };
    for (subject, kind) in [
        ("Fewer tabs, better afternoons", UnsubscribeKind::OneClick),
        (
            "Winter planners, 20% off this week",
            UnsubscribeKind::OneClick,
        ),
        ("Fares to Lisbon from $412", UnsubscribeKind::OneClick),
        ("[climbers] Route reset on Thursday", UnsubscribeKind::Email),
    ] {
        assert_eq!(
            newest(subject).unsubscribe,
            Unsubscribe::Offered { kind },
            "{subject}"
        );
    }
    assert_eq!(newest("Lunch?").unsubscribe, Unsubscribe::None);
    // The Subscriptions view lists those four and two more, busiest first,
    // with counts apart enough to show the order, from both accounts.
    let lists = || -> Vec<(String, u32)> {
        mail_core::subscriptions::list(&db.conn(), &AccountFilter::All, mail_core::db::now_millis())
            .unwrap()
            .into_iter()
            .map(|s| (s.name, s.count))
            .collect()
    };
    let named = |rows: &[(&str, u32)]| -> Vec<(String, u32)> {
        rows.iter().map(|(n, c)| (n.to_string(), *c)).collect()
    };
    assert_eq!(
        lists(),
        named(&[
            ("Paperleaf Stationery", 8),
            ("The Slow Web", 5),
            ("Grid & Margin", 3),
            ("Riverside Climbers", 3),
            ("Harbor Arts Center", 2),
            ("Tern Air", 2),
        ])
    );

    // One-click pretends in the demo; the list is remembered all the same.
    let planners = newest("Winter planners, 20% off this week");
    let outcome = unsubscribe::run(
        &db,
        &gmail_for(planners.account_id),
        &MemoryStore::default(),
        &OneClick::pretend().unwrap(),
        planners.id,
    )
    .await
    .unwrap();
    assert_eq!(outcome, Outcome::Unsubscribed);
    assert!(matches!(
        newest("Winter planners, 20% off this week").unsubscribe,
        Unsubscribe::Done { .. }
    ));

    // The email kind goes through the demo's own Gmail and lands in Sent.
    let climbers = newest("[climbers] Route reset on Thursday");
    let gmail = gmail_for(climbers.account_id);
    let outcome = unsubscribe::run(
        &db,
        &gmail,
        &MemoryStore::default(),
        &OneClick::pretend().unwrap(),
        climbers.id,
    )
    .await
    .unwrap();
    assert_eq!(outcome, Outcome::Unsubscribed);
    // Both lists left drop out of the view.
    assert_eq!(
        lists(),
        named(&[
            ("The Slow Web", 5),
            ("Grid & Margin", 3),
            ("Harbor Arts Center", 2),
            ("Tern Air", 2),
        ])
    );
    sync(&db, &gmail, climbers.account_id).await;
    let sent = view(
        &db,
        MailView::System {
            label: SystemLabel::Sent,
        },
    );
    assert_eq!(
        subject_in(&sent, "unsubscribe").account_id,
        climbers.account_id
    );
}

#[tokio::test]
async fn prepare_gives_each_account_made_up_photos_and_a_picture() {
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let photos = mail_core::contact_photos::index(&db.conn()).unwrap();
    for (account, _) in &added {
        let mine: Vec<&str> = photos
            .iter()
            .filter(|p| p.account_id == *account)
            .map(|p| p.email.as_str())
            .collect();
        assert!(
            mine.contains(&data.people["maya"].email.as_str()),
            "{mine:?}"
        );
        // Some people have no photo, as in a real address book.
        assert!(!mine.contains(&data.people["ana"].email.as_str()));
    }
    let maya = photos
        .iter()
        .find(|p| p.email == data.people["maya"].email)
        .unwrap();
    let url = mail_core::contact_photos::data_url(&db.conn(), maya.id)
        .unwrap()
        .unwrap();
    assert!(url.starts_with("data:image/png;base64,"));
    let all = accounts::list(&db.conn()).unwrap();
    for account in all {
        assert!(account
            .avatar_url
            .is_some_and(|u| u.starts_with("data:image/png;base64,")));
    }
}

/// Demo mode's Google takes imports as Gmail does (a resumable upload), so
/// the import's screens can be pictured: the emails land with their own
/// dates, labeled, read, and the top Inbox's in the Inbox.
#[tokio::test]
async fn an_export_imports_into_the_demo_account_with_its_labels_and_dates() {
    use mail_core::import::run::{self, Control};
    use mail_core::import::{ImportOptions, ImportState, LabelStyle, NewImport};
    use std::sync::Arc;

    let (google, data) = start().await;
    let db = Arc::new(Db::open_in_memory().unwrap());
    let email = &data.accounts[0].email;
    let id = add_account(&db, email);
    let gmail = demo::client(http(), &google, email);
    sync(&db, &gmail, id).await;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Inbox.mbox");
    let mail = |subject: &str, date: &str| {
        format!(
            "From priya@x.example Mon Mar  4 09:00:00 2019\n\
From: Priya Raman <priya@x.example>\n\
To: {email}\n\
Subject: {subject}\n\
Message-ID: <{}@x.example>\n\
Date: {date}\n\
\n\
Made-up text.\n\n",
            subject.replace(' ', "-")
        )
    };
    std::fs::create_dir_all(root.join("Receipts.mbox")).unwrap();
    std::fs::write(
        root.join("mbox"),
        mail("Old picnic plans", "Mon, 4 Mar 2019 09:00:00 +0000"),
    )
    .unwrap();
    std::fs::write(
        root.join("Receipts.mbox/mbox"),
        mail("Hardware store receipt", "Tue, 5 Mar 2019 10:00:00 +0000"),
    )
    .unwrap();
    let import = run::create(
        &db,
        &NewImport {
            account_id: id,
            source: root.to_string_lossy().into_owned(),
            mailboxes: vec![
                vec!["Inbox".into()],
                vec!["Inbox".into(), "Receipts".into()],
            ],
            options: ImportOptions {
                labels: LabelStyle::Nested,
                top_to_inbox: true,
                mark_read: true,
            },
        },
        None,
    )
    .unwrap();
    tokio::time::timeout(
        Duration::from_secs(20),
        run::run(
            db.clone(),
            gmail.clone(),
            import,
            Arc::new(Control::default()),
            Arc::new(|_| {}),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    let progress = mail_core::import::progress(&db.conn(), import).unwrap();
    assert_eq!(progress.state, ImportState::Done);
    assert_eq!((progress.done, progress.skipped), (2, 0));

    sync(&db, &gmail, id).await;
    let picnic = subject_in(&inbox(&db), "Old picnic plans").clone();
    assert!(!picnic.unread);
    assert_eq!(picnic.last_message_at, 1_551_690_000_000);
    let receipts = query::user_labels(&db.conn(), &AccountFilter::Only(vec![id]))
        .unwrap()
        .into_iter()
        .find(|l| l.name == "Receipts")
        .expect("the Receipts label was made");
    let labeled = view(
        &db,
        MailView::UserLabel {
            label_id: receipts.id,
        },
    );
    let receipt = subject_in(&labeled, "Hardware store receipt");
    assert!(!receipt.in_inbox);
}

/// Demo mode's resumable upload keeps to Gmail's rules for pieces: a piece
/// out of order is left out, a status probe says how much arrived, a piece
/// whose range doesn't match its bytes or the upload is refused, and the
/// email is added only once every byte is there.
#[tokio::test]
async fn the_demo_upload_takes_pieces_in_order_and_only_whole() {
    let (google, data) = start().await;
    let email = &data.accounts[0].email;
    let client = http();
    let raw = b"From: Priya Raman <priya@x.example>\r\nSubject: Pieces\r\nDate: Mon, 4 Mar 2019 09:00:00 +0000\r\n\r\nMade-up text.\r\n";
    let total = raw.len();
    let auth = format!("Bearer {email}");
    let started = client
        .post(format!(
            "{}/upload/gmail/v1/users/me/messages/import?uploadType=resumable",
            google.base_url()
        ))
        .header("authorization", &auth)
        .header("x-upload-content-length", total.to_string())
        .json(&serde_json::json!({ "labelIds": ["INBOX"] }))
        .send()
        .await
        .unwrap();
    assert_eq!(started.status(), 200);
    let session = started.headers()["location"].to_str().unwrap().to_string();
    let put = |range: String, body: Vec<u8>, to: String| {
        let request = client
            .put(to)
            .header("authorization", &auth)
            .header("content-range", range)
            .body(body);
        async move { request.send().await.unwrap() }
    };
    let has = |r: &reqwest::Response| {
        r.headers()
            .get("range")
            .map(|v| v.to_str().unwrap().to_string())
    };
    let split = 20;

    // The second piece first: left out, nothing has arrived.
    let r = put(
        format!("bytes {split}-{}/{total}", total - 1),
        raw[split..].to_vec(),
        session.clone(),
    )
    .await;
    assert_eq!((r.status().as_u16(), has(&r)), (308, None));
    let r = put(
        format!("bytes 0-{}/{total}", split - 1),
        raw[..split].to_vec(),
        session.clone(),
    )
    .await;
    assert_eq!(
        (r.status().as_u16(), has(&r)),
        (308, Some(format!("bytes=0-{}", split - 1)))
    );
    // Asking how much arrived changes nothing.
    let r = put(format!("bytes */{total}"), Vec::new(), session.clone()).await;
    assert_eq!(
        (r.status().as_u16(), has(&r)),
        (308, Some(format!("bytes=0-{}", split - 1)))
    );
    // A piece with more bytes than its range names, or another total.
    let mut long = raw[split..].to_vec();
    long.extend_from_slice(b"extra");
    let r = put(
        format!("bytes {split}-{}/{total}", total - 1),
        long,
        session.clone(),
    )
    .await;
    assert_eq!(r.status(), 400);
    let r = put(
        format!("bytes {split}-{}/{}", total - 1, total + 1),
        raw[split..].to_vec(),
        session.clone(),
    )
    .await;
    assert_eq!(r.status(), 400);
    // A question with another total, or a range that can't be read.
    let r = put(
        format!("bytes */{}", total + 1),
        Vec::new(),
        session.clone(),
    )
    .await;
    assert_eq!(r.status(), 400);
    let r = put("bytes 0-x/9".into(), Vec::new(), session.clone()).await;
    assert_eq!(r.status(), 400);
    // A session that was never started.
    let r = put(
        format!("bytes 0-{}/{total}", total - 1),
        raw.to_vec(),
        format!("{}/upload-session/99", google.base_url()),
    )
    .await;
    assert_eq!(r.status(), 404);

    // The rest, in order: the email is added, and asking again gives it back.
    let r = put(
        format!("bytes {split}-{}/{total}", total - 1),
        raw[split..].to_vec(),
        session.clone(),
    )
    .await;
    assert_eq!(r.status(), 200);
    let added: serde_json::Value = r.json().await.unwrap();
    assert!(added["id"].is_string());
    let r = put(format!("bytes */{total}"), Vec::new(), session.clone()).await;
    assert_eq!(r.status(), 200);
    let again: serde_json::Value = r.json().await.unwrap();
    assert_eq!(again["id"], added["id"]);
}

#[tokio::test]
async fn a_demo_email_makes_an_event_over_several_days() {
    use mail_core::ai::{context::thread_text, prompts::parse_event_fields};
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let row = subject_in(&inbox(&db), "Your stay at Casa Azul").id;
    let email = thread_text(&db.conn(), row).unwrap();
    // The days are read from the email, whatever the model says.
    let answer = "Title: Stay at Casa Azul\nDay: none\nStart: 15:00";
    let day = "2026-12-26".parse().unwrap();
    let fields = parse_event_fields(answer, &email, day, day);
    assert_eq!(fields.date.as_deref(), Some("2027-05-16"));
    assert_eq!(fields.last_date.as_deref(), Some("2027-05-23"));
    assert!(fields.all_day);
}

#[tokio::test]
async fn an_event_made_from_a_demo_email_goes_on_the_demos_calendar() {
    use mail_core::email_events::{self, Hours, NewEmailEvent};
    let (google, data) = start().await;
    let db = Db::open_in_memory().unwrap();
    let added = demo::prepare(&db, &http(), &google, &data).await.unwrap();
    let row = subject_in(&inbox(&db), "Reminder: your cleaning on Thursday").id;
    let ThreadDetail {
        thread, messages, ..
    } = query::thread_detail(&db.conn(), row).unwrap();
    let message = messages.last().unwrap().id;
    let form = email_events::start(&db, message).unwrap();
    assert!(!form.guests.is_empty() && !form.notes.is_empty());
    let event = NewEmailEvent {
        message_id: message,
        title: "Cleaning".into(),
        date: "2031-03-04".into(),
        last_date: "2031-03-04".into(),
        hours: Some(Hours {
            start: "09:30".into(),
            end: "10:30".into(),
        }),
        place: "Brightside Dental".into(),
        guests: form.guests,
        invite: false,
        notes: form.notes,
        link: true,
    };
    let (_, email) = added
        .iter()
        .find(|(id, _)| *id == thread.account_id)
        .unwrap();
    let gmail = demo::client(http(), &google, email);
    let id = email_events::add(&db.conn(), &event, None).unwrap().id;
    email_events::send(&db, Ok(gmail.clone()), id)
        .await
        .unwrap();
    let shown = email_events::for_message(&db.conn(), message).unwrap();
    assert!(shown[0].can_open);
    // Where an invitation at that time finds it, begun already or not.
    let at = |time: &str| {
        let time: jiff::civil::DateTime = format!("2031-03-04T{time}").parse().unwrap();
        let zoned = time.to_zoned_datetime(jiff::tz::TimeZone::system());
        zoned.unwrap().timestamp().as_millisecond()
    };
    let gmail = &gmail;
    let found = |from: i64, to: i64| async move {
        let events = gmail.calendar_events_between(from, to).await.unwrap();
        events
            .iter()
            .any(|e| e.summary.as_deref() == Some("Cleaning"))
    };
    assert!(found(at("10:00:00"), at("10:15:00")).await);
    assert!(!found(at("10:30:00"), at("11:00:00")).await);
}
