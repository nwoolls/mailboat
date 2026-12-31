//! AI summaries against the cache, with a stand-in for Apple's helper (a
//! shell script). Guards the multi-account rules for summaries: two
//! accounts with the same Gmail IDs keep their own.
#![cfg(unix)]

use crate::common;

use mail_core::ai::summaries::{self, SummaryKind};
use mail_core::ai::tasks::{self, Summarized, SummaryRequest};
use mail_core::ai::translations;
use mail_core::ai::usage;
use mail_core::ai::{AiProvider, Programs, Quality};
use mail_core::db::store::{self, IncomingLabel, IncomingMessage, IncomingThread, StoredBody};
use mail_core::db::{accounts, Db};
use mail_core::model::*;

fn add_account(db: &Db, sub: &str, email: &str) -> AccountId {
    let id = accounts::upsert(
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
    .id;
    let labels: Vec<IncomingLabel> = ["INBOX", "SPAM", "DRAFT"]
        .iter()
        .map(|l| IncomingLabel {
            gmail_label_id: l.to_string(),
            name: l.to_string(),
            kind: LabelKind::System,
            color_bg: None,
            color_fg: None,
            list_visibility: "labelShow".into(),
            message_visibility: "show".into(),
        })
        .collect();
    store::sync_labels(&mut db.conn(), id, &labels).unwrap();
    id
}

fn message(id: &str, date: i64, labels: &[&str]) -> IncomingMessage {
    IncomingMessage {
        gmail_message_id: id.into(),
        label_ids: labels.iter().map(|l| l.to_string()).collect(),
        internal_date: date,
        snippet: "snippet".into(),
        subject: "Plans".into(),
        from: Some(Address {
            name: Some("Sam".into()),
            email: "sam@example.com".into(),
        }),
        ..Default::default()
    }
}

/// Stores thread "t1" with the given messages; gives each a body.
fn put_thread(db: &Db, account: AccountId, messages: Vec<IncomingMessage>, body: &str) -> ThreadId {
    put_thread_named(db, account, "t1", messages, body)
}

fn put_thread_named(
    db: &Db,
    account: AccountId,
    gmail_thread_id: &str,
    messages: Vec<IncomingMessage>,
    body: &str,
) -> ThreadId {
    let thread = store::upsert_thread(
        &mut db.conn(),
        account,
        &IncomingThread {
            gmail_thread_id: gmail_thread_id.into(),
            messages,
        },
    )
    .unwrap();
    let ids: Vec<MessageId> = db
        .conn()
        .prepare("SELECT id FROM messages WHERE thread_id = ?1")
        .unwrap()
        .query_map([thread], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    for id in ids {
        store::set_body(
            &mut db.conn(),
            id,
            &StoredBody {
                html: None,
                text: Some(body.into()),
            },
            &[],
        )
        .unwrap();
    }
    thread
}

/// Answers "Alpha summary" or "Beta summary" depending on the email it's given.
fn fake_apple() -> (Programs, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("ai-helper-test-{}", fastrand::u64(..)));
    std::fs::create_dir_all(&dir).unwrap();
    let helper = dir.join("ai-helper");
    std::fs::write(
        &helper,
        "#!/bin/sh\nif grep -q alpha; then w=Alpha; else w=Beta; fi\n\
         echo \"{\\\"type\\\":\\\"done\\\",\\\"text\\\":\\\"$w summary\\\"}\"\n",
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    (
        Programs {
            apple: Some(helper),
            ..Default::default()
        },
        dir,
    )
}

fn line(thread: ThreadId) -> SummaryRequest {
    SummaryRequest {
        thread,
        kind: SummaryKind::Line,
        automatic: true,
        fresh: false,
    }
}

/// Settings → Accounts → Use this account: a summary queued before the
/// account was turned off isn't asked for, though its mail is still here.
#[tokio::test]
async fn nothing_of_an_account_that_is_off_goes_to_a_model() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    add_account(&db, "b", "b@x.example");
    let email = vec![message("m1", 1_000, &["INBOX"])];
    let t = put_thread(&db, a, email, "alpha plans for Thursday");
    let (programs, dir) = fake_apple();
    let ask = || tasks::summarize(&db, None, &programs, AiProvider::Apple, line(t), &|_| {});
    accounts::set_active(&db.conn(), a, false).unwrap();
    assert!(ask().await.is_err());
    accounts::set_active(&db.conn(), a, true).unwrap();
    assert!(matches!(ask().await.unwrap(), Summarized::Done(..)));
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn summaries_stay_with_their_account_and_go_stale_on_new_mail() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let b = add_account(&db, "b", "b@x.example");
    // Same Gmail thread and message IDs in both accounts.
    let ta = put_thread(
        &db,
        a,
        vec![message("m1", 1_000, &["INBOX"])],
        "alpha plans for Thursday",
    );
    let tb = put_thread(
        &db,
        b,
        vec![message("m1", 1_000, &["INBOX"])],
        "beta plans for Friday",
    );
    assert_ne!(ta, tb);
    let (programs, dir) = fake_apple();

    for t in [ta, tb] {
        let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, line(t), &|_| {})
            .await
            .unwrap();
        assert!(matches!(r, Summarized::Done(..)));
    }
    let lines = summaries::current_lines(&db.conn(), &[ta, tb]).unwrap();
    let text = |t: ThreadId| {
        lines
            .iter()
            .find(|s| s.thread_id == t)
            .unwrap()
            .text
            .clone()
    };
    assert_eq!(text(ta), "Alpha summary");
    assert_eq!(text(tb), "Beta summary");

    // Asking again uses the cache: no new request.
    tasks::summarize(&db, None, &programs, AiProvider::Apple, line(ta), &|_| {})
        .await
        .unwrap();
    let used = usage::report(&db.conn(), 0).unwrap();
    let apple = used
        .iter()
        .find(|u| u.provider == AiProvider::Apple)
        .unwrap();
    assert_eq!(apple.today.requests, 2);

    // New mail in account A's conversation makes only its summary stale.
    put_thread(
        &db,
        a,
        vec![
            message("m1", 1_000, &["INBOX"]),
            message("m2", 2_000, &["INBOX"]),
        ],
        "alpha again",
    );
    assert!(summaries::current(&db.conn(), ta, SummaryKind::Line)
        .unwrap()
        .is_none());
    assert!(summaries::current(&db.conn(), tb, SummaryKind::Line)
        .unwrap()
        .is_some());
    // A draft reply doesn't count as new mail.
    put_thread(
        &db,
        b,
        vec![
            message("m1", 1_000, &["INBOX"]),
            message("d1", 3_000, &["DRAFT"]),
        ],
        "beta plans for Friday",
    );
    assert!(summaries::current(&db.conn(), tb, SummaryKind::Line)
        .unwrap()
        .is_some());

    // Removing an account removes its summaries with its mail.
    accounts::remove(&db.conn(), b).unwrap();
    assert!(summaries::current_lines(&db.conn(), &[tb])
        .unwrap()
        .is_empty());
    let _ = std::fs::remove_dir_all(dir);
}

/// An emoji reaction isn't mail to summarize: the summary stands, and no
/// model reads the conversation again. This one shows it's a reaction only
/// once its body is downloaded, as one that just arrived does.
#[tokio::test]
async fn an_emoji_reaction_leaves_the_summary_as_it_is() {
    use wiremock::matchers::path;
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let email = || {
        let mut m = message("m1", 1_000, &["INBOX"]);
        m.rfc822_message_id = Some("<m1@x.example>".into());
        m
    };
    let t = put_thread(&db, a, vec![email()], "alpha plans for Thursday");
    let encode = mail_core::gmail::parse::encode_base64url;
    let part = |mime: &str, text: &str| {
        serde_json::json!({ "mimeType": mime, "headers": [], "filename": "",
            "body": { "size": text.len(), "data": encode(text.as_bytes()) } })
    };
    let emoji = r#"{"emoji":"👍","version":1}"#;
    let server = MockServer::start().await;
    Mock::given(path("/gmail/v1/users/me/messages/m2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "id": "m2", "threadId": "t1", "payload": {
                "mimeType": "multipart/alternative", "headers": [], "filename": "",
                "parts": [
                    part("text/plain", "beta reacted"),
                    part("text/vnd.google.email-reaction+json", emoji),
                ] }
        })))
        .expect(1)
        .mount(&server)
        .await;
    let (gmail, _) = common::client(&server.uri());
    let (programs, dir) = fake_apple();
    let ask = || {
        let request = line(t);
        tasks::summarize(
            &db,
            Some(&gmail),
            &programs,
            AiProvider::Apple,
            request,
            &|_| {},
        )
    };
    let requests = || -> i64 {
        let used = usage::report(&db.conn(), 0).unwrap();
        used.iter()
            .map(|p| i64::from(p.last_30_days.requests))
            .sum()
    };
    let current = || summaries::current(&db.conn(), t, SummaryKind::Line).unwrap();
    assert!(matches!(ask().await.unwrap(), Summarized::Done(..)));
    assert_eq!(requests(), 1);

    let mut reaction = message("m2", 2_000, &["INBOX"]);
    reaction.in_reply_to = Some("<m1@x.example>".into());
    let thread = IncomingThread {
        gmail_thread_id: "t1".into(),
        messages: vec![email(), reaction],
    };
    store::upsert_thread(&mut db.conn(), a, &thread).unwrap();
    // As far as is known it's an email, and the summary is out of date.
    assert!(current().is_none());
    assert!(matches!(ask().await.unwrap(), Summarized::Done(..)));
    assert_eq!(requests(), 1);
    assert!(current().is_some());
    // AI reads it on the email it answers, which is still the newest.
    let text = mail_core::ai::context::thread_text(&db.conn(), t).unwrap();
    assert_eq!(text.newest(), Some(message_id(&db, t, "m1")));
    let read = mail_core::ai::context::render(&text, 7_000);
    assert_eq!(read.matches("\nReactions: 👍 from ").count(), 1, "{read}");
    assert!(!read.contains("beta reacted"), "{read}");
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn automatic_summaries_skip_short_mail_and_spam() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let (programs, dir) = fake_apple();
    let short = put_thread(&db, a, vec![message("m1", 1_000, &["INBOX"])], "alpha: ok");
    let full = SummaryRequest {
        thread: short,
        kind: SummaryKind::Full,
        automatic: true,
        fresh: false,
    };
    let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, full, &|_| {})
        .await
        .unwrap();
    assert!(matches!(r, Summarized::NotNeeded));
    // Asked for, it's summarized anyway.
    let asked = SummaryRequest {
        automatic: false,
        ..full
    };
    let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, asked, &|_| {})
        .await
        .unwrap();
    assert!(matches!(r, Summarized::Done(s, _) if s.text == "Alpha summary"));

    let spam = put_thread(
        &db,
        a,
        vec![message("m1", 1_000, &["SPAM"])],
        &"alpha ".repeat(500),
    );
    let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, line(spam), &|_| {})
        .await
        .unwrap();
    assert!(matches!(r, Summarized::NotNeeded));
    let _ = std::fs::remove_dir_all(dir);
}

/// The chips are saved per conversation, like summaries: asked once, then
/// instant until new mail arrives.
#[tokio::test]
async fn reply_ideas_are_saved_until_new_mail() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let b = add_account(&db, "b", "b@x.example");
    let t = put_thread(
        &db,
        a,
        vec![message("m1", 1_000, &["INBOX"])],
        "alpha plans",
    );
    let tb = put_thread(&db, b, vec![message("m1", 1_000, &["INBOX"])], "beta plans");
    let (programs, dir) = fake_apple();
    let ask =
        |thread| tasks::reply_ideas(&db, None, &programs, AiProvider::Apple, thread, None, false);
    assert_eq!(ask(t).await.unwrap().0, ["Alpha summary"]);
    assert_eq!(
        ask(tb).await.unwrap().0,
        ["Beta summary"],
        "per account, same Gmail IDs"
    );
    ask(t).await.unwrap();
    let requests = |db: &Db| {
        usage::report(&db.conn(), 0)
            .unwrap()
            .into_iter()
            .find(|u| u.provider == AiProvider::Apple)
            .unwrap()
            .today
            .requests
    };
    assert_eq!(requests(&db), 2, "the second time came from the saved copy");
    // A forward's chips are separate from a reply's.
    assert!(summaries::current_ideas(&db.conn(), t, true, None)
        .unwrap()
        .is_none());
    put_thread(
        &db,
        a,
        vec![
            message("m1", 1_000, &["INBOX"]),
            message("m2", 2_000, &["INBOX"]),
        ],
        "alpha again",
    );
    assert!(summaries::current_ideas(&db.conn(), t, false, None)
        .unwrap()
        .is_none());
    let _ = std::fs::remove_dir_all(dir);
}

/// The email's ID in the conversation, by its Gmail ID.
fn message_id(db: &Db, thread: ThreadId, gmail_id: &str) -> MessageId {
    db.conn()
        .query_row(
            "SELECT id FROM messages WHERE thread_id = ?1 AND gmail_message_id = ?2",
            rusqlite::params![thread, gmail_id],
            |r| r.get(0),
        )
        .unwrap()
}

/// Replying to an email in the middle of a conversation, the writing
/// assistant and its chips read the conversation up to that email, not the
/// later ones (which would have it answer the newest email instead).
#[tokio::test]
async fn a_reply_from_the_middle_reads_up_to_the_email_answered() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let t = put_thread(
        &db,
        a,
        vec![
            message("m1", 1_000, &["INBOX"]),
            message("m2", 2_000, &["INBOX"]),
        ],
        "beta plans",
    );
    let (m1, m2) = (message_id(&db, t, "m1"), message_id(&db, t, "m2"));
    // Only the later email says "alpha", which the stand-in answers to.
    store::set_body(
        &mut db.conn(),
        m2,
        &StoredBody {
            html: None,
            text: Some("alpha plans".into()),
        },
        &[],
    )
    .unwrap();
    let (programs, dir) = fake_apple();

    let write = |replying_to| {
        let request = tasks::WriteRequest {
            thread_id: Some(t),
            replying_to,
            kind: "reply".into(),
            writer: "Maya Chen <a@x.example>".into(),
            to: "Sam <sam@example.com>".into(),
            subject: "Re: Plans".into(),
            draft: String::new(),
            chat: Vec::new(),
            has_signature: false,
            account: a,
        };
        let programs = &programs;
        let db = &db;
        async move {
            tasks::write(
                db,
                None,
                programs,
                AiProvider::Apple,
                Quality::Best,
                &request,
                &|_| {},
            )
            .await
            .unwrap()
            .0
            .text
        }
    };
    assert_eq!(
        write(Some(m1)).await,
        "Beta summary",
        "the later email left out"
    );
    assert_eq!(write(Some(m2)).await, "Alpha summary");
    assert_eq!(
        write(None).await,
        "Alpha summary",
        "no email given: all of it"
    );

    let ideas =
        |answered| tasks::reply_ideas(&db, None, &programs, AiProvider::Apple, t, answered, false);
    assert_eq!(ideas(Some(m1)).await.unwrap().0, ["Beta summary"]);
    assert_eq!(
        summaries::current_ideas(&db.conn(), t, false, Some(m1)).unwrap(),
        Some(vec!["Beta summary".to_string()]),
        "saved for the email answered"
    );
    assert!(
        summaries::current_ideas(&db.conn(), t, false, None)
            .unwrap()
            .is_none(),
        "not taken for the newest email's"
    );
    assert_eq!(ideas(None).await.unwrap().0, ["Alpha summary"]);
    assert_eq!(
        summaries::current_ideas(&db.conn(), t, false, Some(m2)).unwrap(),
        Some(vec!["Alpha summary".to_string()]),
        "the newest email named is the same as none"
    );

    // Chips saved for an email that has since left the conversation (one
    // written while it was deleted) aren't offered for it.
    summaries::store_ideas(&db.conn(), t, false, m1, &["Old idea".to_string()]).unwrap();
    db.conn()
        .execute("DELETE FROM messages WHERE id = ?1", [m1])
        .unwrap();
    assert!(
        summaries::current_ideas(&db.conn(), t, false, Some(m1))
            .unwrap()
            .is_none(),
        "an email no longer there reads as the newest"
    );
    let _ = std::fs::remove_dir_all(dir);
}

/// A conversation that is a sign-in code gets a fixed line, with no request
/// to a model (models read such an email as already done).
#[tokio::test]
async fn a_sign_in_code_gets_a_fixed_line_and_asks_no_model() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let mut code = message("m1", 1_000, &["INBOX"]);
    code.subject = "Your login code".into();
    let thread = put_thread(
        &db,
        a,
        vec![code],
        "alpha Your login code is 482913. It expires in 10 minutes.",
    );
    let (programs, dir) = fake_apple();
    let r = tasks::summarize(
        &db,
        None,
        &programs,
        AiProvider::Apple,
        line(thread),
        &|_| {},
    )
    .await
    .unwrap();
    assert!(matches!(&r, Summarized::Done(s, answer)
        if s.text == tasks::SIGN_IN_LINE && answer.text.is_empty()));
    // No request was made, so nothing was counted.
    let used = usage::report(&db.conn(), 0).unwrap();
    assert!(
        used.iter().all(|p| p.last_30_days.requests == 0),
        "{used:?}"
    );
    let _ = std::fs::remove_dir_all(dir);
}

/// Only the newest email counts, read under its own subject and not when the
/// owner wrote it: a reply under a conversation titled with the code, or the
/// owner's own message with a number in it, is summarized as usual.
#[tokio::test]
async fn a_reply_or_the_owners_own_message_is_not_a_sign_in_code() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let (programs, dir) = fake_apple();
    // The conversation is titled by the first message, which holds a code;
    // the newest message is a plain reply under its own subject.
    let mut first = message("m1", 1_000, &["INBOX"]);
    first.subject = "Your login code is 482913".into();
    let mut reply = message("m2", 2_000, &["INBOX"]);
    reply.subject = "Thanks".into();
    let t1 = put_thread_named(
        &db,
        a,
        "r1",
        vec![first, reply],
        "alpha I'm signed in, thanks.",
    );
    // The owner's own message under a code-word subject, with a number in it.
    let mut mine = message("m3", 3_000, &["INBOX"]);
    mine.subject = "Your login code".into();
    mine.from = Some(Address {
        name: None,
        email: "a@x.example".into(),
    });
    let t2 = put_thread_named(&db, a, "r2", vec![mine], "alpha Room 12045 works for me.");
    for t in [t1, t2] {
        let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, line(t), &|_| {})
            .await
            .unwrap();
        assert!(
            matches!(&r, Summarized::Done(s, _) if s.text == "Alpha summary"),
            "{t:?}"
        );
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// In Spam a code is bait: no fixed line, even when the owner asks for a
/// summary; and a fixed line cached before the conversation moved there is
/// no longer shown.
#[tokio::test]
async fn a_sign_in_code_in_spam_gets_no_fixed_line() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let (programs, dir) = fake_apple();
    let mut bait = message("m1", 1_000, &["SPAM"]);
    bait.subject = "Your login code".into();
    let spam = put_thread_named(&db, a, "s1", vec![bait], "alpha Your login code is 482913.");
    let asked = SummaryRequest {
        automatic: false,
        ..line(spam)
    };
    let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, asked, &|_| {})
        .await
        .unwrap();
    assert!(matches!(&r, Summarized::Done(s, _) if s.text == "Alpha summary"));
    // Automatic requests skip Spam altogether.
    let r = tasks::summarize(&db, None, &programs, AiProvider::Apple, line(spam), &|_| {})
        .await
        .unwrap();
    assert!(matches!(r, Summarized::Done(..) | Summarized::NotNeeded));

    // A conversation that was a code in the Inbox, then moved to Spam.
    let mut code = message("m2", 2_000, &["INBOX"]);
    code.subject = "Your login code".into();
    let moved = put_thread_named(&db, a, "s2", vec![code], "alpha Your login code is 482913.");
    tasks::summarize(
        &db,
        None,
        &programs,
        AiProvider::Apple,
        line(moved),
        &|_| {},
    )
    .await
    .unwrap();
    let shown = |thread: ThreadId| {
        summaries::current_lines(&db.conn(), &[thread])
            .unwrap()
            .first()
            .map(|s| s.text.clone())
    };
    assert_eq!(shown(moved).as_deref(), Some(tasks::SIGN_IN_LINE));
    db.conn()
        .execute(
            "INSERT INTO thread_labels (account_id, thread_id, label_id)
             SELECT ?2, ?1, id FROM labels WHERE account_id = ?2 AND gmail_label_id = 'SPAM'",
            rusqlite::params![moved, a],
        )
        .unwrap();
    assert_eq!(shown(moved), None);
    let _ = std::fs::remove_dir_all(dir);
}

/// "Keep saved summaries" off: they (and the reply ideas and translations) are forgotten at
/// launch and quit; on, which is the default, nothing is touched.
#[tokio::test]
async fn summaries_are_forgotten_only_when_the_person_chose_not_to_keep_them() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let thread = put_thread(
        &db,
        a,
        vec![message("m1", 1_000, &["INBOX"])],
        "alpha plans for Thursday",
    );
    let (programs, dir) = fake_apple();
    tasks::summarize(
        &db,
        None,
        &programs,
        AiProvider::Apple,
        line(thread),
        &|_| {},
    )
    .await
    .unwrap();
    let shown = |db: &Db| {
        summaries::current_lines(&db.conn(), &[thread])
            .unwrap()
            .len()
    };
    assert_eq!(shown(&db), 1);
    let newest = summaries::newest_message(&db.conn(), thread)
        .unwrap()
        .unwrap();
    summaries::store_ideas(
        &db.conn(),
        thread,
        false,
        newest,
        &["Sounds good".to_string()],
    )
    .unwrap();
    let ideas = |db: &Db| summaries::current_ideas(&db.conn(), thread, false, None).unwrap();
    assert_eq!(ideas(&db), Some(vec!["Sounds good".to_string()]));
    let translation = translations::SavedTranslation {
        text: "See you on Thursday".into(),
        source: Some("fr".into()),
        by: "Apple Translation".into(),
    };
    translations::store(&db.conn(), newest, &translation).unwrap();
    let translated = |db: &Db| translations::get(&db.conn(), newest).unwrap();

    // Kept by default: nothing happens.
    assert!(!summaries::forget_unless_kept(&db.conn()).unwrap());
    assert_eq!(shown(&db), 1);
    assert!(ideas(&db).is_some());
    assert_eq!(translated(&db), Some(translation));

    // Not kept: they go.
    let mut settings = mail_core::settings::load(&db.conn()).unwrap();
    settings.ai.keep_summaries = false;
    mail_core::settings::save(&db.conn(), &settings).unwrap();
    assert!(summaries::forget_unless_kept(&db.conn()).unwrap());
    assert_eq!(shown(&db), 0);
    assert_eq!(ideas(&db), None);
    assert_eq!(translated(&db), None);
    let _ = std::fs::remove_dir_all(dir);
}

/// A conversation moved to Spam while its body is still downloading is not
/// summarized automatically: the check runs again once it has been read, so
/// nothing from Spam or Trash reaches a model on its own.
#[tokio::test]
async fn a_conversation_moved_to_spam_while_it_is_read_is_not_summarized() {
    use std::sync::Arc;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    let db = Arc::new(Db::open_in_memory().unwrap());
    let a = add_account(&db, "a", "a@x.example");
    // In the Inbox, with no body downloaded yet.
    let mut m = message("m3", 1_000, &["INBOX"]);
    m.snippet = "alpha".into();
    let thread = store::upsert_thread(
        &mut db.conn(),
        a,
        &IncomingThread {
            gmail_thread_id: "t2".into(),
            messages: vec![m],
        },
    )
    .unwrap();
    // Google answers slowly, and the conversation moves to Spam meanwhile.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gmail/v1/users/me/messages/m3"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_string(common::fixture("message_m3_full.json"))
                .set_delay(std::time::Duration::from_millis(400)),
        )
        .mount(&server)
        .await;
    let (gmail, _) = common::client(&server.uri());
    let mover = {
        let db = db.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            store::set_thread_label(&mut db.conn(), thread, "SPAM", true).unwrap();
        })
    };
    let (programs, dir) = fake_apple();
    let r = tasks::summarize(
        &db,
        Some(&gmail),
        &programs,
        AiProvider::Apple,
        line(thread),
        &|_| {},
    )
    .await
    .unwrap();
    mover.await.unwrap();
    let spam = summaries::in_spam_or_trash(&db.conn(), thread).unwrap();
    assert!(
        matches!(r, Summarized::NotNeeded),
        "summarized: {}; in spam: {spam}",
        match &r {
            Summarized::Done(s, _) => s.text.clone(),
            Summarized::NotNeeded => "not needed".into(),
        }
    );
    // No request was made.
    let used = usage::report(&db.conn(), 0).unwrap();
    assert!(
        used.iter().all(|p| p.last_30_days.requests == 0),
        "{used:?}"
    );
    let _ = std::fs::remove_dir_all(dir);
}

/// A stand-in for Apple's helper that answers `proofs` for an email about
/// proofs and `other` for any other.
fn fake_apple_answering(proofs: &str, other: &str) -> (Programs, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("ai-helper-test-{}", fastrand::u64(..)));
    std::fs::create_dir_all(&dir).unwrap();
    let helper = dir.join("ai-helper");
    let done = |text: &str| format!("printf '%s\\n' '{{\"type\":\"done\",\"text\":\"{text}\"}}'");
    std::fs::write(
        &helper,
        format!(
            "#!/bin/sh\nif grep -q proofs; then {}; else {}; fi\n",
            done(proofs),
            done(other)
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
    (
        Programs {
            apple: Some(helper),
            ..Default::default()
        },
        dir,
    )
}

/// The list line as saved: tidied against the conversation's own words. A
/// number in the sender's name counts; the message's send date and time,
/// which the model also reads, don't; and a line with nothing left is saved
/// empty, so the list shows the email's first words and doesn't ask again.
#[tokio::test]
async fn a_list_line_keeps_only_what_the_conversation_says() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    // 2026-11-24 10:45 UTC.
    let mut proofs = message("m1", 1_795_517_100_000, &["INBOX"]);
    proofs.from = Some(Address {
        name: Some("Studio54".into()),
        email: "hello@studio.example".into(),
    });
    let proofs = put_thread_named(
        &db,
        a,
        "t1",
        vec![proofs],
        "The proofs are ready for Thursday.",
    );
    let lunch = put_thread_named(
        &db,
        a,
        "t2",
        vec![message("m2", 1_795_517_100_000, &["INBOX"])],
        "Lunch on Thursday?",
    );
    let (programs, dir) = fake_apple_answering(
        // A made-up date and time, a claim that something was approved
        // (the email doesn't say so), and a field label.
        "Studio54 sent the proofs for Thursday, Nov. 24, at 10:45, all approved. Status: ready",
        "Use code 999111",
    );
    for (thread, want) in [
        (proofs, "Studio54 sent the proofs for Thursday"),
        (lunch, ""),
    ] {
        let r = tasks::summarize(
            &db,
            None,
            &programs,
            AiProvider::Apple,
            line(thread),
            &|_| {},
        )
        .await
        .unwrap();
        assert!(
            matches!(&r, Summarized::Done(s, _) if s.text == want),
            "{want}"
        );
    }
    let saved = summaries::current_lines(&db.conn(), &[proofs, lunch]).unwrap();
    let texts: Vec<&str> = saved.iter().map(|s| s.text.as_str()).collect();
    assert_eq!(texts, ["Studio54 sent the proofs for Thursday", ""]);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn a_name_the_model_signs_under_the_closing_goes_when_a_signature_follows() {
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a", "a@x.example");
    let t = put_thread(&db, a, vec![message("m1", 1_000, &["INBOX"])], "plans");
    // Apple's small model signs though told not to, sometimes with its own name.
    let signed = "Booked.\\n\\nThanks,\\n\\n*foundation model*";
    let (programs, dir) = fake_apple_answering(signed, signed);
    let write = |has_signature| {
        let request = tasks::WriteRequest {
            thread_id: Some(t),
            replying_to: None,
            kind: "reply".into(),
            writer: "Maya Chen <a@x.example>".into(),
            to: "Sam <sam@example.com>".into(),
            subject: "Re: Plans".into(),
            draft: String::new(),
            chat: Vec::new(),
            has_signature,
            account: a,
        };
        let programs = &programs;
        let db = &db;
        async move {
            tasks::write(
                db,
                None,
                programs,
                AiProvider::Apple,
                Quality::Best,
                &request,
                &|_| {},
            )
            .await
            .unwrap()
            .0
        }
    };
    let signed_off = write(true).await;
    assert_eq!(
        signed_off.text, "Booked.\n\nThanks,",
        "the signature has the name"
    );
    // What Insert and Replace put in the message: the text, not the name.
    assert!(signed_off.html.contains("Booked."), "{}", signed_off.html);
    assert!(
        !signed_off.html.contains("foundation model"),
        "{}",
        signed_off.html
    );
    assert_eq!(
        write(false).await.text,
        "Booked.\n\nThanks,\n\n*foundation model*",
        "without a signature, the last line is the model's to write"
    );
    let _ = std::fs::remove_dir_all(dir);
}

/// A draft follows the writing style of the account it's written from,
/// read from that account when the request is made; another account's
/// style, or none, doesn't reach it.
#[tokio::test]
async fn a_draft_follows_the_writing_style_of_its_account() {
    let db = Db::open_in_memory().unwrap();
    let work = add_account(&db, "a", "a@x.example");
    let home = add_account(&db, "b", "b@x.example");
    // The stand-in answers "styled" when the prompt holds the word "proofs".
    accounts::set_writing_style(&db.conn(), work, "Formal, and mention the proofs.").unwrap();
    let (programs, dir) = fake_apple_answering("styled", "plain");
    let write = |account| {
        let request = tasks::WriteRequest {
            thread_id: None,
            replying_to: None,
            kind: "new message".into(),
            writer: "Maya Chen <a@x.example>".into(),
            to: "Sam <sam@example.com>".into(),
            subject: "Plans".into(),
            draft: String::new(),
            chat: Vec::new(),
            has_signature: false,
            account,
        };
        let programs = &programs;
        let db = &db;
        async move {
            tasks::write(
                db,
                None,
                programs,
                AiProvider::Apple,
                Quality::Best,
                &request,
                &|_| {},
            )
            .await
            .unwrap()
            .0
            .text
        }
    };
    assert_eq!(write(work).await, "styled");
    assert_eq!(write(home).await, "plain");
    // Cleared: the default style again.
    accounts::set_writing_style(&db.conn(), work, "").unwrap();
    assert_eq!(write(work).await, "plain");
    let _ = std::fs::remove_dir_all(dir);
}

/// A reply (or a forward's note) follows the style of the account it's
/// written from, not of the account the conversation is in (From can be
/// another of the owner's accounts).
#[tokio::test]
async fn a_reply_follows_the_style_of_its_from_account() {
    let db = Db::open_in_memory().unwrap();
    let owner = add_account(&db, "a", "a@x.example");
    let other = add_account(&db, "b", "b@x.example");
    let t = put_thread(&db, owner, vec![message("m1", 1_000, &["INBOX"])], "plans");
    accounts::set_writing_style(&db.conn(), other, "Formal, and mention the proofs.").unwrap();
    let (programs, dir) = fake_apple_answering("styled", "plain");
    let write = |account, kind: &str| {
        let request = tasks::WriteRequest {
            thread_id: Some(t),
            replying_to: None,
            kind: kind.into(),
            writer: "Maya Chen <b@x.example>".into(),
            to: "Sam <sam@example.com>".into(),
            subject: "Re: Plans".into(),
            draft: String::new(),
            chat: Vec::new(),
            has_signature: false,
            account,
        };
        let programs = &programs;
        let db = &db;
        async move {
            tasks::write(
                db,
                None,
                programs,
                AiProvider::Apple,
                Quality::Best,
                &request,
                &|_| {},
            )
            .await
            .unwrap()
            .0
            .text
        }
    };
    assert_eq!(write(other, "reply").await, "styled");
    assert_eq!(write(owner, "reply").await, "plain");
    // A forward's note is written from the account too.
    assert_eq!(write(other, "forward").await, "styled");
    let _ = std::fs::remove_dir_all(dir);
}
