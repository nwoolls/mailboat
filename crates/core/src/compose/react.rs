//! Sending one of Gmail's emoji reactions: a reply to everyone on the
//! email, with the part that holds the emoji (`mail::reaction`).
//!
//! Google asks apps not to offer one on every email
//! (developers.google.com/workspace/gmail/reactions/format, and Gmail's
//! help). `allowed` is that list, and says no to your own emails and to
//! those in Spam or the Trash too.

use std::collections::HashSet;

use serde::Serialize;
use specta::Type;

use super::bccd::mailbox;
use super::identities::{self, Identity};
use super::{known_reply_to, original, send_out, Carried, OutgoingMessage};
use crate::auth::tokens::SecretStore;
use crate::db::{query, Db};
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;
use crate::model::{Address, MessageId, ThreadId};
use crate::unsubscribe::{self, ListHeaders};

/// The most people an email may be addressed to, and the most reactions you
/// may send to one email.
const MAX_ADDRESSED: usize = 20;
const MAX_MINE: usize = 20;

/// What decides whether an email can be reacted to, from its row.
pub(crate) struct Facts<'a> {
    pub from: &'a Address,
    pub to: &'a [Address],
    pub cc: &'a [Address],
    /// `None`, as with `list`: synced before the app kept it. That doesn't
    /// rule a reaction out here, and `react` asks Gmail before sending.
    pub reply_to: Option<&'a [Address]>,
    pub list: Option<&'a ListHeaders>,
    /// It has a `Message-ID`, which a reaction must name.
    pub named: bool,
    pub sent: bool,
}

/// Whether Google's rules allow a reaction. `mine`: the account's addresses
/// (`own_mailboxes`).
pub(crate) fn allowed(mine: &[String], f: &Facts<'_>) -> bool {
    let is_me = |a: &Address| mine.contains(&mailbox(&a.email));
    let addressed = || f.to.iter().chain(f.cc);
    let people: HashSet<String> = addressed().map(|a| a.email.to_lowercase()).collect();
    let answers_elsewhere = f
        .reply_to
        .unwrap_or_default()
        .iter()
        .any(|a| mailbox(&a.email) != mailbox(&f.from.email));
    f.named
        && !f.sent
        && !is_me(f.from)
        && super::mime::valid_email(&f.from.email)
        && addressed().any(is_me)
        && people.len() <= MAX_ADDRESSED
        && !answers_elsewhere
        && !f.list.is_some_and(ListHeaders::is_from_list)
}

/// Whether another reaction from you fits on an email that has this many.
pub(crate) fn has_room(mine: usize) -> bool {
    mine < MAX_MINE
}

/// The account's addresses, as `allowed` compares them.
pub(crate) fn own_mailboxes(identities: &[Identity]) -> Vec<String> {
    identities.iter().map(|i| mailbox(&i.email)).collect()
}

/// Sends `emoji` as a reaction to an email, from the address it was sent
/// to, to its sender and everyone else on it.
pub async fn react(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    message: MessageId,
    emoji: &str,
) -> Result<Option<ThreadId>> {
    let emoji = crate::mail::reaction::known(emoji)
        .ok_or_else(|| CoreError::Invalid("That isn't one emoji.".into()))?;
    // What isn't known yet of an email synced before the app kept it.
    unsubscribe::fill(db, gmail, message).await?;
    known_reply_to(db, gmail, message).await?;
    let o = original(db, message)?;
    let (allowed, identities) = {
        let conn = db.conn();
        let thread = query::thread_detail(&conn, o.thread)?;
        let identities: Vec<Identity> = identities::list(&conn)?
            .into_iter()
            .filter(|i| i.account_id == o.account)
            .collect();
        (
            thread
                .messages
                .iter()
                .any(|m| m.id == message && m.can_react),
            identities,
        )
    };
    if !allowed {
        return Err(CoreError::Invalid(
            "This email doesn't take reactions.".into(),
        ));
    }
    let from =
        o.to.iter()
            .chain(&o.cc)
            .find_map(|a| {
                identities
                    .iter()
                    .find(|i| mailbox(&i.email) == mailbox(&a.email))
            })
            .map(|i| Address {
                name: i.name.clone(),
                email: i.email.clone(),
            })
            .ok_or_else(|| CoreError::Invalid("This email doesn't take reactions.".into()))?;
    let mine = own_mailboxes(&identities);
    let mut told = HashSet::from([o.from.email.to_lowercase()]);
    let cc =
        o.to.iter()
            .chain(&o.cc)
            .filter(|a| !mine.contains(&mailbox(&a.email)) && super::mime::valid_email(&a.email))
            .filter(|a| told.insert(a.email.to_lowercase()))
            .cloned()
            .collect();
    let subject = o.subject.trim();
    let is_reply = subject
        .get(..3)
        .is_some_and(|s| s.eq_ignore_ascii_case("re:"));
    let msg = OutgoingMessage {
        account_id: o.account,
        text: format!(
            "{} reacted with {emoji}",
            from.name
                .as_deref()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or(&from.email)
        ),
        from,
        to: vec![o.from.clone()],
        cc,
        bcc: vec![],
        subject: if is_reply {
            subject.to_string()
        } else {
            format!("Re: {subject}")
        },
        html: None,
        attachments: vec![],
        draft: None,
        forwarded: vec![],
        inline_images: vec![],
        replying_to: Some(message),
    };
    send_out(db, gmail, secrets, &msg, &Carried::default(), Some(&emoji)).await
}

/// An emoji the picker offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickerEmoji {
    pub emoji: String,
    pub name: String,
    /// More words to find it by ("tada" for 🎉).
    pub words: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickerGroup {
    pub name: String,
    pub emojis: Vec<PickerEmoji>,
}

/// Every emoji, in Unicode's order and groups, in the default skin tone.
/// Not those newer than version 15, the oldest Google has apps accept.
pub fn picker() -> Vec<PickerGroup> {
    use emojis::Group::*;
    emojis::Group::iter()
        .map(|group| PickerGroup {
            name: match group {
                SmileysAndEmotion => "Smileys and emotion",
                PeopleAndBody => "People and body",
                AnimalsAndNature => "Animals and nature",
                FoodAndDrink => "Food and drink",
                TravelAndPlaces => "Travel and places",
                Activities => "Activities",
                Objects => "Objects",
                Symbols => "Symbols",
                Flags => "Flags",
            }
            .into(),
            emojis: group
                .emojis()
                .filter(|e| e.emoji_version() <= emojis::EmojiVersion::new(15, 0))
                .map(|e| PickerEmoji {
                    emoji: e.as_str().into(),
                    name: e.name().into(),
                    words: e.shortcodes().map(|s| s.replace('_', " ")).collect(),
                })
                .collect(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(email: &str) -> Address {
        Address {
            name: None,
            email: email.into(),
        }
    }

    #[test]
    fn only_where_google_says_to_offer_one() {
        let mine = vec!["alex@x.example".to_string(), "studio@x.example".into()];
        let from = a("maya@z.example");
        let me = [a("Alex+work@X.example")];
        let own = ListHeaders::default();
        let ok = || Facts {
            from: &from,
            to: &me,
            cc: &[],
            reply_to: Some(&[]),
            list: Some(&own),
            named: true,
            sent: false,
        };
        assert!(allowed(&mine, &ok()));
        // Not known yet: asked of Gmail before it's sent.
        assert!(allowed(
            &mine,
            &Facts {
                reply_to: None,
                list: None,
                ..ok()
            }
        ));
        let same = [a("Maya@z.example")];
        assert!(allowed(
            &mine,
            &Facts {
                reply_to: Some(&same),
                ..ok()
            }
        ));
        let alias = [a("studio@x.example")];
        assert!(allowed(
            &mine,
            &Facts {
                to: &[],
                cc: &alias,
                ..ok()
            }
        ));

        let list = ListHeaders {
            automatic: true,
            ..Default::default()
        };
        assert!(!allowed(
            &mine,
            &Facts {
                list: Some(&list),
                ..ok()
            }
        ));
        let team = [a("team@z.example")];
        assert!(!allowed(&mine, &Facts { to: &team, ..ok() }), "Bcc");
        assert!(!allowed(
            &mine,
            &Facts {
                reply_to: Some(&team),
                ..ok()
            }
        ));
        assert!(!allowed(
            &mine,
            &Facts {
                named: false,
                ..ok()
            }
        ));
        assert!(!allowed(&mine, &Facts { sent: true, ..ok() }));
        assert!(!allowed(
            &mine,
            &Facts {
                from: &alias[0],
                ..ok()
            }
        ));

        let others = |n: usize| (0..n).map(|i| a(&format!("p{i}@z.example"))).collect();
        let twenty: Vec<Address> = others(19);
        assert!(allowed(
            &mine,
            &Facts {
                cc: &twenty,
                ..ok()
            }
        ));
        let more: Vec<Address> = others(20);
        assert!(!allowed(&mine, &Facts { cc: &more, ..ok() }));
    }

    #[test]
    fn the_picker_has_only_emojis_a_reaction_can_carry() {
        let groups = picker();
        assert_eq!(groups[0].name, "Smileys and emotion");
        let all: Vec<&PickerEmoji> = groups.iter().flat_map(|g| &g.emojis).collect();
        assert!(all.len() > 1500, "{}", all.len());
        assert!(all
            .iter()
            .all(|e| crate::mail::reaction::known(&e.emoji).as_deref() == Some(e.emoji.as_str())));
        let party = all.iter().find(|e| e.emoji == "🎉").unwrap();
        assert!(party.words.contains(&"tada".to_string()));
    }
}
