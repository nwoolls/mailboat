//! Whether a message's remote images load.
//!
//! Remote images load by default (owner's choice, 2026-10-15), as in most
//! mail apps; Settings → Viewing can make the default "only people you've
//! written to" or "blocked" (`RemoteImages`). Known tracking pixels are
//! still stripped by the sanitizer either way. What stays blocked:
//!
//! - Spam, always: sender addresses there are often forged, and loading an
//!   image confirms the mailbox is live.
//! - Senders the user chose to block (`sender_image_prefs`, global).
//! - Trash, unless the user chose to load that sender's images.
//! - With a stricter default, senders it leaves out, unless the user chose
//!   to load their images.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::store;
use crate::error::{CoreError, Result};
use crate::model::MessageId;

/// Whether remote images load for senders without a saved choice
/// (Settings → Viewing).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteImages {
    /// Load for everyone (outside Spam and Trash).
    #[default]
    Load,
    /// Load only for people you've sent mail to, from any account.
    Correspondents,
    /// Load for no one: each sender has to be allowed.
    Block,
}

/// The decision, and why, so the reader can offer the right choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImagePolicy {
    /// Nothing special about this sender: images load.
    LoadedByDefault,
    /// The user chose to load this sender's images.
    LoadedForSender,
    /// The user chose to block this sender's images.
    BlockedForSender,
    /// The message is in Spam.
    BlockedInSpam,
    /// The message is in Trash and the sender has no saved choice.
    BlockedInTrash,
    /// Blocked by the default in Settings ("Block"), sender has no choice.
    BlockedByDefault,
    /// The default loads only for people you've written to, and you
    /// haven't written to this sender.
    BlockedNotWrittenTo,
    /// A reopened draft whose email isn't here (`draft_rule`): its images
    /// wait for Show here. Never a message's own rule.
    BlockedUntilShown,
}

impl ImagePolicy {
    pub fn allows(self) -> bool {
        matches!(self, Self::LoadedByDefault | Self::LoadedForSender)
    }
}

/// What's known about one message's sender and where it is.
#[derive(Debug, Clone, Copy, Default)]
pub struct ImageContext {
    pub in_spam: bool,
    pub in_trash: bool,
    /// The saved per-sender choice (`Some(true)` load, `Some(false)`
    /// block), if any.
    pub sender_choice: Option<bool>,
    /// You've sent mail to the sender (only asked for `Correspondents`).
    pub wrote_to_sender: bool,
}

/// Decides for one message under the default `default`.
pub fn image_policy(default: RemoteImages, c: ImageContext) -> ImagePolicy {
    if c.in_spam {
        return ImagePolicy::BlockedInSpam;
    }
    match c.sender_choice {
        Some(true) => ImagePolicy::LoadedForSender,
        Some(false) => ImagePolicy::BlockedForSender,
        None if c.in_trash => ImagePolicy::BlockedInTrash,
        None => match default {
            RemoteImages::Load => ImagePolicy::LoadedByDefault,
            RemoteImages::Correspondents if c.wrote_to_sender => ImagePolicy::LoadedByDefault,
            RemoteImages::Correspondents => ImagePolicy::BlockedNotWrittenTo,
            RemoteImages::Block => ImagePolicy::BlockedByDefault,
        },
    }
}

/// Decides for a cached message, reading everything the rule needs: its
/// sender, where it is, the saved per-sender choice and the default from
/// Settings. Returns the sender's address too, for the reader's notice.
pub fn policy_for_message(conn: &Connection, message: MessageId) -> Result<(ImagePolicy, String)> {
    let sender: String = conn
        .query_row(
            "SELECT from_email FROM messages WHERE id = ?1",
            [message],
            |r| r.get(0),
        )
        .map_err(CoreError::from)?;
    let sender_choice = store::sender_image_choice(conn, &sender)?;
    let (in_spam, in_trash) = store::message_spam_trash(conn, message)?;
    let default = crate::settings::load(conn)?.remote_images;
    // Only looked up when the default depends on it.
    let wrote_to_sender = default == RemoteImages::Correspondents
        && crate::compose::contacts::wrote_to(conn, &sender)?;
    let policy = image_policy(
        default,
        ImageContext {
            in_spam,
            in_trash,
            sender_choice,
            wrote_to_sender,
        },
    );
    Ok((policy, sender))
}

/// The sender a message's image rule is about, for the notice's wording.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageSender {
    pub email: String,
    /// Their display name, when the message gives one.
    pub name: Option<String>,
}

/// Whether remote images load for mail HTML shown outside the reader (the
/// quote in a reply or forward, a reopened draft), and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageRule {
    pub policy: ImagePolicy,
    /// The sender of the message the rule comes from; `None` when there is
    /// no such message here, and the default in Settings decided.
    pub sender: Option<ImageSender>,
}

impl ImageRule {
    pub fn allows(&self) -> bool {
        self.policy.allows()
    }
}

/// A cached message's sender's display name, if it gives one.
pub fn sender_name(conn: &Connection, message: MessageId) -> Result<Option<String>> {
    let name: Option<String> = conn.query_row(
        "SELECT from_name FROM messages WHERE id = ?1",
        [message],
        |r| r.get(0),
    )?;
    Ok(name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()))
}

/// The image rule for mail HTML that comes from `message` (the email a
/// quote or a reopened draft answers or forwards): that message's own rule,
/// as the reader applies it, so a quote from Spam or Trash, or from a
/// blocked sender, keeps them out. With no message, or one no longer
/// cached (a draft answering an email this computer doesn't keep), there's
/// no sender or folder to judge by, so the default in Settings decides,
/// as for a sender you've never chosen for and never written to.
pub fn rule_for(conn: &Connection, message: Option<MessageId>) -> Result<ImageRule> {
    if let Some(m) = message {
        match policy_for_message(conn, m) {
            Ok((policy, email)) => {
                return Ok(ImageRule {
                    policy,
                    sender: Some(ImageSender {
                        email,
                        name: sender_name(conn, m)?,
                    }),
                });
            }
            Err(CoreError::NotFound(_))
            | Err(CoreError::Db(rusqlite::Error::QueryReturnedNoRows)) => {}
            Err(e) => return Err(e),
        }
    }
    let default = crate::settings::load(conn)?.remote_images;
    Ok(ImageRule {
        policy: image_policy(default, ImageContext::default()),
        sender: None,
    })
}

/// The image rule for a reopened draft, read afresh each time: that of the
/// email it answers or forwards, found by its `In-Reply-To`
/// (`in_reply_to`). The draft may be saved in another account than that
/// email (From changed), and the email may be in several accounts, so
/// every account's copy is looked at and the strictest wins: Spam first
/// (no sender choice opens it), then any other block, then a copy that
/// loads; among equals, the draft's own account's (`account`).
///
/// With no such email here, or no `In-Reply-To` at all (a draft started
/// elsewhere, or one whose header a save dropped), nothing says whose
/// images they are, so they wait for Show here
/// ([`ImagePolicy::BlockedUntilShown`]), whatever Settings says: losing
/// track of the email can only hide images, never load them.
pub fn draft_rule(
    conn: &Connection,
    account: crate::model::AccountId,
    in_reply_to: Option<&str>,
) -> Result<ImageRule> {
    let held = ImageRule {
        policy: ImagePolicy::BlockedUntilShown,
        sender: None,
    };
    let Some(rfc822_id) = in_reply_to.map(str::trim).filter(|id| !id.is_empty()) else {
        return Ok(held);
    };
    let copies: Vec<(MessageId, i64)> = {
        let mut stmt = conn.prepare(
            "SELECT id, account_id FROM messages WHERE rfc822_message_id = ?1 ORDER BY id",
        )?;
        let rows = stmt.query_map([rfc822_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut best: Option<((u8, bool), ImageRule)> = None;
    for (message, owner) in copies {
        let rule = rule_for(conn, Some(message))?;
        let strength = match rule.policy {
            ImagePolicy::BlockedInSpam => 0,
            p if !p.allows() => 1,
            _ => 2,
        };
        // Lower sorts first: the strictest, then the draft's own account.
        let rank = (strength, owner != account.0);
        if best.as_ref().is_none_or(|(best, _)| rank < *best) {
            best = Some((rank, rule));
        }
    }
    Ok(best.map_or(held, |(_, rule)| rule))
}

/// A reopened draft's own HTML (a signature that isn't the From
/// address's), sanitized under the draft's rule (`draft_rule`).
pub fn draft_preview(
    db: &crate::db::Db,
    html: &str,
    account: crate::model::AccountId,
    in_reply_to: Option<&str>,
) -> Result<(ImageRule, crate::mail::sanitize::SafeMessage)> {
    let rule = draft_rule(&db.conn(), account, in_reply_to)?;
    let safe = crate::mail::sanitize::sanitize_html(html, rule.allows());
    Ok((rule, safe))
}

/// Mail HTML a quote shows, sanitized as the reader does, with its remote
/// images loading only as `rule_for` says. The database isn't held while
/// it is sanitized.
pub fn preview(
    db: &crate::db::Db,
    html: &str,
    from_message: Option<MessageId>,
) -> Result<(ImageRule, crate::mail::sanitize::SafeMessage)> {
    let rule = rule_for(&db.conn(), from_message)?;
    let safe = crate::mail::sanitize::sanitize_html(html, rule.allows());
    Ok((rule, safe))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image_policy(in_spam: bool, in_trash: bool, sender_choice: Option<bool>) -> ImagePolicy {
        super::image_policy(
            RemoteImages::Load,
            ImageContext {
                in_spam,
                in_trash,
                sender_choice,
                wrote_to_sender: false,
            },
        )
    }

    #[test]
    fn images_load_by_default() {
        assert_eq!(
            image_policy(false, false, None),
            ImagePolicy::LoadedByDefault
        );
        assert!(ImagePolicy::LoadedByDefault.allows());
    }

    #[test]
    fn spam_is_always_blocked_even_for_an_allowed_sender() {
        assert_eq!(
            image_policy(true, false, Some(true)),
            ImagePolicy::BlockedInSpam
        );
        assert_eq!(image_policy(true, false, None), ImagePolicy::BlockedInSpam);
        assert!(!ImagePolicy::BlockedInSpam.allows());
    }

    #[test]
    fn a_saved_sender_choice_wins_outside_spam() {
        assert_eq!(
            image_policy(false, false, Some(false)),
            ImagePolicy::BlockedForSender
        );
        assert_eq!(
            image_policy(false, true, Some(true)),
            ImagePolicy::LoadedForSender
        );
    }

    #[test]
    fn trash_blocks_unless_the_sender_is_allowed() {
        assert_eq!(image_policy(false, true, None), ImagePolicy::BlockedInTrash);
    }

    #[test]
    fn a_stricter_default_blocks_until_the_sender_is_allowed() {
        let stranger = ImageContext::default();
        let friend = ImageContext {
            wrote_to_sender: true,
            ..Default::default()
        };
        let allowed = ImageContext {
            sender_choice: Some(true),
            ..Default::default()
        };
        use RemoteImages::*;
        assert_eq!(
            super::image_policy(Block, stranger),
            ImagePolicy::BlockedByDefault
        );
        assert_eq!(
            super::image_policy(Block, friend),
            ImagePolicy::BlockedByDefault
        );
        assert_eq!(
            super::image_policy(Block, allowed),
            ImagePolicy::LoadedForSender
        );
        assert_eq!(
            super::image_policy(Correspondents, stranger),
            ImagePolicy::BlockedNotWrittenTo
        );
        assert_eq!(
            super::image_policy(Correspondents, friend),
            ImagePolicy::LoadedByDefault
        );
        assert_eq!(
            super::image_policy(Correspondents, allowed),
            ImagePolicy::LoadedForSender
        );
        // Spam stays blocked for friends too.
        let spam_friend = ImageContext {
            in_spam: true,
            ..friend
        };
        assert_eq!(
            super::image_policy(Load, spam_friend),
            ImagePolicy::BlockedInSpam
        );
    }
}
