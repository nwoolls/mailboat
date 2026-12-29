//! The buttons on a new-mail notification (Archive, Mark as read, Reply):
//! what the first two do, and what a failure says. Showing notifications is
//! the desktop app's (`notifications.rs`).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use super::notify::{About, Notice};
use crate::db::{accounts, Db};
use crate::error::CoreError;
use crate::gmail::GmailClient;
use crate::model::AccountId;

/// The buttons on a notification about a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Button {
    Archive,
    MarkRead,
    Reply,
}

impl Button {
    pub const ALL: [Button; 3] = [Button::Archive, Button::MarkRead, Button::Reply];

    /// How the system names it when it's pressed.
    pub fn id(self) -> &'static str {
        match self {
            Button::Archive => "archive",
            Button::MarkRead => "markRead",
            Button::Reply => "reply",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Button::Archive => "Archive",
            Button::MarkRead => "Mark as read",
            Button::Reply => "Reply",
        }
    }

    pub fn from_id(id: &str) -> Option<Button> {
        Self::ALL.into_iter().find(|b| b.id() == id)
    }
}

/// One change at a time per account, by its Google ID. Two failing at once
/// on one conversation could each put back what the other had changed.
#[derive(Default)]
pub struct Turns(Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>);

impl Turns {
    async fn take(&self, google_sub: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let turn = {
            let mut all = self.0.lock().unwrap();
            Arc::clone(all.entry(google_sub.to_string()).or_default())
        };
        turn.lock_owned().await
    }
}

/// What pressing Archive or Mark as read came to: whose mail to read again,
/// and what to say if it failed.
pub struct Done {
    pub account: Option<AccountId>,
    pub failure: Option<Notice>,
}

/// Archives the conversation or marks it read. The caller shows `failure`
/// and tells the window about `account`.
pub async fn apply(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> crate::Result<GmailClient>,
    turns: &Turns,
    about: About,
    button: Button,
) -> Done {
    let known = about.find(&db.conn()).ok().flatten();
    let _turn = turns.take(&about.google_sub).await;
    let found = about.find(&db.conn()).ok().flatten();
    let Some((account, thread)) = found else {
        // Nothing is said when its account went while it waited, as below.
        let went = known.is_some_and(|(a, _)| accounts::get(&db.conn(), a).is_err());
        return Done {
            account: None,
            failure: (!went).then(|| failed_notice(None, button, GONE)),
        };
    };
    let applied = if button == Button::Archive {
        crate::actions::set_archived(db, gmail_for, &[thread], true).await
    } else {
        crate::actions::set_read(db, gmail_for, &[thread], true).await
    };
    let failure = match applied {
        Ok(applied) => applied.error,
        Err(e) => Some(e),
    };
    // Nothing is said once the account is gone: it was removed, or all data
    // deleted, which takes the notifications back too.
    let still = accounts::get(&db.conn(), account).ok();
    Done {
        account: still.as_ref().map(|a| a.id),
        failure: failure.zip(still).map(|(e, a)| {
            let why = if a.active { reason(&e) } else { OFF };
            failed_notice(Some(about), button, why)
        }),
    }
}

/// Why nothing happens when the cache doesn't have the conversation.
pub const GONE: &str = "It’s no longer in the app.";

const OFF: &str = "This account is off in Settings → Accounts.";

/// Why a change failed, in the app's own words only: Google's can name an
/// address or quote the email, which the person may have chosen to keep out
/// of notifications.
fn reason(e: &CoreError) -> &'static str {
    match e {
        CoreError::Network(_) => "Google can’t be reached right now.",
        CoreError::RateLimited(_) => "Google is busy. Try again in a moment.",
        CoreError::Auth(_) | CoreError::MissingMailPermission(_) => {
            "Sign in to the account again in Settings → Accounts."
        }
        CoreError::NotFound(_) => "It’s no longer in Gmail.",
        CoreError::Api { .. } => "Google didn’t accept the change.",
        _ => "Open the app to try again.",
    }
}

/// Says what couldn't be done and why. With `about` it has the same buttons,
/// so it can be tried again.
pub fn failed_notice(about: Option<About>, button: Button, why: &str) -> Notice {
    Notice {
        title: match button {
            Button::MarkRead => "Couldn’t mark the conversation as read",
            Button::Archive => "Couldn’t archive the conversation",
            Button::Reply => "Couldn’t open the reply",
        }
        .into(),
        body: why.into(),
        thread: about,
    }
}

#[cfg(test)]
mod tests {
    use super::super::notify::notices;
    use super::*;
    use crate::model::{MessageId, ThreadId};

    fn about(n: i64) -> About {
        About {
            google_sub: "sam".into(),
            gmail_thread_id: format!("g{n}"),
        }
    }

    #[test]
    fn a_button_is_known_by_its_name_and_a_click_is_none() {
        for button in Button::ALL {
            assert_eq!(Button::from_id(button.id()), Some(button));
        }
        assert_eq!(
            Button::from_id("com.apple.UNNotificationDefaultActionIdentifier"),
            None
        );
    }

    #[tokio::test]
    async fn a_button_on_a_leftover_notification_changes_nothing() {
        let db = Db::open_in_memory().unwrap();
        // The cache's only conversation isn't the one it's about.
        conversation(&db, "another");
        for button in [Button::Archive, Button::MarkRead] {
            let asked = |_| panic!("nothing is asked of Google");
            let done = apply(&db, asked, &Turns::default(), about(42), button).await;
            assert_eq!(done.account, None);
            let notice = done.failure.unwrap();
            assert_eq!(notice.body, "It’s no longer in the app.");
            assert_eq!(notice.thread, None, "nothing to try again");
        }
    }

    #[tokio::test]
    async fn archive_and_mark_as_read_change_the_conversation_in_gmail_and_here() {
        use crate::demo::{self, DemoData, FakeGoogle, Timing};
        let data = DemoData::builtin();
        let google = FakeGoogle::start(data.clone(), Timing::default())
            .await
            .unwrap();
        let db = Db::open_in_memory().unwrap();
        let http = reqwest::Client::new();
        demo::prepare(&db, &http, &google, &data).await.unwrap();
        // An unread conversation in the Inbox.
        let (message, account): (MessageId, AccountId) = db
            .conn()
            .query_row(
                "SELECT m.id, m.account_id FROM messages m
                 JOIN message_labels u ON u.message_id = m.id
                 JOIN labels lu ON lu.id = u.label_id AND lu.gmail_label_id = 'UNREAD'
                 JOIN message_labels i ON i.message_id = m.id
                 JOIN labels li ON li.id = i.label_id AND li.gmail_label_id = 'INBOX'
                 LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let everything = crate::settings::NotificationContent::Everything;
        let notice = notices(&db.conn(), account, &[message], None, everything)
            .unwrap()
            .remove(0);
        let about = notice.thread.unwrap();
        let (_, thread) = about.find(&db.conn()).unwrap().unwrap();
        let email = accounts::get(&db.conn(), account).unwrap().email;
        let gmail = demo::client(http, &google, &email);
        let turns = Turns::default();
        for (button, label) in [(Button::MarkRead, "UNREAD"), (Button::Archive, "INBOX")] {
            assert!(has(&db, thread, label));
            let done = apply(&db, |_| Ok(gmail.clone()), &turns, about.clone(), button).await;
            assert_eq!(done.failure, None);
            assert_eq!(done.account, Some(account));
            assert!(!has(&db, thread, label), "{label} here");
            let there = gmail
                .thread_metadata(&about.gmail_thread_id)
                .await
                .unwrap()
                .unwrap();
            assert!(
                !format!("{there:?}").contains(&format!("\"{label}\"")),
                "{label} in Gmail"
            );
        }
    }

    /// Gmail's client, each request of which waits to be let go and then
    /// fails with `error`.
    struct Held {
        go: tokio::sync::Semaphore,
        error: fn() -> CoreError,
    }

    #[async_trait::async_trait]
    impl crate::gmail::TokenSource for Held {
        async fn access_token(&self) -> crate::Result<String> {
            self.go.acquire().await.unwrap().forget();
            Err((self.error)())
        }
        async fn invalidate(&self) {}
    }

    fn held(error: fn() -> CoreError, let_go: usize) -> (Arc<Held>, GmailClient) {
        let held = Arc::new(Held {
            go: tokio::sync::Semaphore::new(let_go),
            error,
        });
        (held.clone(), GmailClient::new(reqwest::Client::new(), held))
    }

    #[tokio::test]
    async fn a_failure_says_why_in_the_apps_words_and_can_be_tried_again() {
        let db = Db::open_in_memory().unwrap();
        let thread = conversation(&db, "g42");
        let (_, gmail) = held(
            || CoreError::Api {
                status: 400,
                message: "sam@x.example: Lunch on Friday?".into(),
            },
            1,
        );
        let turns = Turns::default();
        let done = apply(
            &db,
            |_| Ok(gmail.clone()),
            &turns,
            about(42),
            Button::Archive,
        )
        .await;
        let notice = done.failure.unwrap();
        assert_eq!(notice.title, "Couldn’t archive the conversation");
        assert_eq!(notice.body, "Google didn’t accept the change.");
        assert_eq!(notice.thread, Some(about(42)));
        assert!(done.account.is_some(), "the window reads the mail again");
        assert!(has(&db, thread, "INBOX"), "put back");
    }

    #[tokio::test]
    async fn two_presses_that_both_fail_leave_the_conversation_as_it_was() {
        let db = Db::open_in_memory().unwrap();
        let thread = conversation(&db, "g42");
        let (google, gmail) = held(|| CoreError::Auth("ended".into()), 0);
        let turns = Turns::default();
        let press = || {
            apply(
                &db,
                |_| Ok(gmail.clone()),
                &turns,
                about(42),
                Button::Archive,
            )
        };
        let let_go = async {
            for _ in 0..2 {
                // Both presses get as far as they can first.
                for _ in 0..20 {
                    tokio::task::yield_now().await;
                }
                google.go.add_permits(1);
            }
        };
        let (first, second, ()) = tokio::join!(press(), press(), let_go);
        assert!(first.failure.is_some() && second.failure.is_some());
        assert!(has(&db, thread, "INBOX"));
    }

    #[tokio::test]
    async fn one_that_fails_after_all_data_was_deleted_says_nothing() {
        let db = Db::open_in_memory().unwrap();
        conversation(&db, "g42");
        let (google, gmail) = held(|| CoreError::Auth("ended".into()), 0);
        let turns = Turns::default();
        // The second still waits its turn when the data goes.
        let press = |button| apply(&db, |_| Ok(gmail.clone()), &turns, about(42), button);
        let wipe = async {
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
            crate::db::erase::erase_all(&mut db.conn()).unwrap();
            google.go.add_permits(1);
        };
        let (first, second, ()) =
            tokio::join!(press(Button::Archive), press(Button::MarkRead), wipe);
        for done in [first, second] {
            assert_eq!(done.failure, None);
            assert_eq!(done.account, None);
        }
    }

    /// Whether any email of the conversation has the label.
    fn has(db: &Db, thread: ThreadId, label: &str) -> bool {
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

    /// An account with one conversation.
    fn conversation(db: &Db, gmail_thread_id: &str) -> ThreadId {
        use crate::db::{accounts, store};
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
                    gmail_message_id: "m1".into(),
                    label_ids: vec!["INBOX".into(), "UNREAD".into()],
                    ..Default::default()
                }],
            },
        )
        .unwrap()
    }
}
