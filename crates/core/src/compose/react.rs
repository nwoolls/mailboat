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

use super::bccd::{at_gmail, mailbox};
use super::identities::{self, Identity};
use super::{known_reply_to, original, send_out, Carried, Original, OutgoingMessage};
use crate::auth::tokens::SecretStore;
use crate::db::{query, Db};
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;
use crate::model::{AccountId, Address, MessageId};
use crate::unsubscribe::{self, ListHeaders};

/// The most people an email may be addressed to, and the most reactions you
/// may send to one email.
const MAX_ADDRESSED: usize = 20;
const MAX_MINE: usize = 20;

/// A reaction being sent, or sent but not in the conversation yet: the
/// account, the email's Gmail ID and the emoji (`Db::reacting`).
pub(crate) type Sending = (AccountId, String, String);

/// What decides whether an email can be reacted to, from its row.
pub(crate) struct Facts<'a> {
    pub from: &'a Address,
    pub to: &'a [Address],
    pub cc: &'a [Address],
    /// `None`, as with `list`: synced before the app kept it. That doesn't
    /// rule a reaction out here, and `react` asks Gmail before sending.
    pub reply_to: Option<&'a [Address]>,
    pub list: Option<&'a ListHeaders>,
    /// It has one good `Message-ID`, which a reaction must name.
    pub named: bool,
    pub sent: bool,
}

/// The account's address that `email` is: exactly, or with a `+tag` where
/// it's known to reach the same person (the Google account's own address,
/// and Gmail's). Elsewhere the two can be different people, and a reaction
/// would show everyone someone who got the email as a Bcc.
fn identity<'a>(mine: &'a [Identity], email: &str) -> Option<&'a Identity> {
    exactly(mine, email).or_else(|| {
        mine.iter()
            .filter(|i| i.is_primary || at_gmail(&i.email))
            .find(|i| mailbox(&i.email) == mailbox(email))
    })
}

fn exactly<'a>(mine: &'a [Identity], email: &str) -> Option<&'a Identity> {
    mine.iter()
        .find(|i| i.email.eq_ignore_ascii_case(email.trim()))
}

/// Whether Google's rules allow a reaction. `mine`: the account's addresses.
pub(crate) fn allowed(mine: &[Identity], f: &Facts<'_>) -> bool {
    let is_me = |a: &Address| identity(mine, &a.email).is_some();
    let addressed = || f.to.iter().chain(f.cc);
    let people: HashSet<String> = addressed().map(|a| a.email.to_lowercase()).collect();
    let answers_elsewhere = f
        .reply_to
        .unwrap_or_default()
        .iter()
        .any(|a| !a.email.eq_ignore_ascii_case(&f.from.email));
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

/// Sends `emoji` as a reaction to an email, from the address it was sent
/// to, to its sender and everyone else on it. The same one twice from you
/// is sent once. Returns whether the conversation has it now: Gmail can take
/// it and then not be reached for the conversation, and sync brings it.
pub async fn react(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    message: MessageId,
    emoji: &str,
) -> Result<bool> {
    let emoji = crate::mail::reaction::known(emoji)
        .ok_or_else(|| CoreError::Invalid("That isn't one emoji.".into()))?;
    // What isn't known yet of an email synced before the app kept it.
    unsubscribe::fill(db, gmail, message).await?;
    known_reply_to(db, gmail, message).await?;
    // Only its body says that an email is itself a reaction.
    crate::sync::fetch_body(db, gmail, message).await?;
    // The same goes for ones you sent from somewhere else.
    let unread = sent_unread(db, message)?;
    for reply in unread {
        crate::sync::fetch_body(db, gmail, reply).await?;
    }
    let o = original(db, message)?;
    let sending: Sending = (o.account, o.gmail_message_id.clone(), emoji.clone());
    let identities = {
        let conn = db.conn();
        let thread = query::thread_detail(&conn, o.thread)?;
        let identities: Vec<Identity> = identities::list(&conn)?
            .into_iter()
            .filter(|i| i.account_id == o.account)
            .collect();
        let mut yours: HashSet<String> = thread
            .messages
            .iter()
            .filter(|m| identity(&identities, &m.from.email).is_some())
            .filter_map(|m| m.reaction.as_ref())
            .filter(|r| r.on == message)
            .map(|r| r.emoji.clone())
            .collect();
        // Checked and claimed in one step, so of two at once one is sent.
        let mut all = db.reacting();
        // A sync brought these.
        all.retain(|s| s.0 != sending.0 || s.1 != sending.1 || !yours.contains(&s.2));
        if yours.contains(&emoji) {
            return Ok(true);
        }
        if all.contains(&sending) {
            return Ok(false);
        }
        let to_this = |s: &&Sending| s.0 == sending.0 && s.1 == sending.1;
        yours.extend(all.iter().filter(to_this).map(|s| s.2.clone()));
        let offered = thread
            .messages
            .iter()
            .any(|m| m.id == message && m.can_react);
        if !offered || !has_room(yours.len()) {
            return Err(refused());
        }
        all.insert(sending.clone());
        identities
    };
    let sent = send(db, gmail, secrets, message, &o, &identities, &emoji).await;
    // One that's gone but isn't in the conversation yet stays claimed.
    if !matches!(sent, Ok(false)) {
        db.reacting().remove(&sending);
    }
    sent
}

/// The replies you sent to `message` whose body hasn't been read, so that
/// one could be a reaction.
fn sent_unread(db: &Db, message: MessageId) -> Result<Vec<MessageId>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(&format!(
        "SELECT m.id, m.in_reply_to, o.rfc822_message_id
         FROM messages o JOIN messages m ON m.thread_id = o.thread_id
         WHERE o.id = ?1 AND m.reaction IS NULL AND m.in_reply_to IS NOT NULL
           AND o.rfc822_message_id IS NOT NULL AND {}
           AND NOT EXISTS (SELECT 1 FROM message_bodies b WHERE b.message_id = m.id)",
        query::SENT_NOT_DRAFT
    ))?;
    let rows = stmt.query_map([message], |r| {
        Ok((r.get(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (id, answers, name) = row?;
        if crate::mail::reaction::answers(&answers, &name) {
            out.push(id);
        }
    }
    Ok(out)
}

fn refused() -> CoreError {
    CoreError::Invalid("This email doesn't take reactions.".into())
}

async fn send(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    message: MessageId,
    o: &Original,
    identities: &[Identity],
    emoji: &str,
) -> Result<bool> {
    let addressed = || o.to.iter().chain(&o.cc);
    let from = addressed()
        .find_map(|a| exactly(identities, &a.email))
        .or_else(|| addressed().find_map(|a| identity(identities, &a.email)))
        .map(|i| Address {
            name: i.name.clone(),
            email: i.email.clone(),
        })
        .ok_or_else(refused)?;
    let mut told = HashSet::from([o.from.email.to_lowercase()]);
    let cc = addressed()
        .filter(|a| identity(identities, &a.email).is_none() && super::mime::valid_email(&a.email))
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
    let thread = send_out(db, gmail, secrets, &msg, &Carried::default(), Some(emoji)).await?;
    Ok(thread.is_some())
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

    fn own(email: &str, is_primary: bool) -> Identity {
        Identity {
            account_id: AccountId(1),
            email: email.into(),
            name: None,
            is_primary,
            is_default: is_primary,
            signature: None,
            smtp: false,
        }
    }

    #[test]
    fn only_where_google_says_to_offer_one() {
        let mine = vec![own("alex@x.example", true), own("studio@y.example", false)];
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
        let alias = [a("Studio@y.example")];
        assert!(allowed(
            &mine,
            &Facts {
                to: &[],
                cc: &alias,
                ..ok()
            }
        ));

        // Another person, as far as is known, and you were on Bcc.
        let tagged = [a("studio+events@y.example")];
        assert!(!allowed(
            &mine,
            &Facts {
                to: &tagged,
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
        let newest = emojis::EmojiVersion::new(15, 0);
        assert!(all
            .iter()
            .all(|e| emojis::get(&e.emoji).unwrap().emoji_version() <= newest));
        assert!(emojis::iter().any(|e| e.emoji_version() > newest));
        let party = all.iter().find(|e| e.emoji == "🎉").unwrap();
        assert!(party.words.contains(&"tada".to_string()));
    }
}
