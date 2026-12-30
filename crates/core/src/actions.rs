//! User actions on mail: read/unread, archive, star, labels and trash.
//!
//! Every action follows the same pattern:
//! 1. Resolve each thread's owning account. A selection spanning accounts
//!    is split, and each part uses only its own account's Gmail client.
//! 2. Apply the change to the local cache first, so the UI updates at once.
//! 3. Tell Gmail. If Gmail refuses, put that thread back as it was.
//!
//! Gmail takes each conversation on its own, so it can take some and refuse
//! others. An action on conversations reports both (`Applied`), so Undo
//! can put back the ones that changed; it fails only when none did.
//!
//! One change at a time per conversation, whether it comes from the window,
//! a notification or an AI app (`Turns`): a change Gmail refuses puts the
//! labels back as it found them, so it must not find another's still
//! unanswered. Every action takes its conversations' turns before it reads
//! their labels and keeps them until Gmail has answered.
//!
//! The same goes for one email in a conversation (its own menu in the
//! reader): the `*_messages` functions change only the emails named, and
//! their conversation's row is worked out again from all its emails.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use rusqlite::Connection;
use tokio::sync::OwnedMutexGuard;

use crate::db::{query, store, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::Message;
use crate::gmail::GmailClient;
use crate::model::{AccountId, LabelId, LabelKind, MessageId, ThreadId};

const UNREAD: &str = "UNREAD";
const INBOX: &str = "INBOX";
const STARRED: &str = "STARRED";
const IMPORTANT: &str = "IMPORTANT";
const TRASH: &str = "TRASH";
const SPAM: &str = "SPAM";

/// Whose turn it is to change each conversation. Part of `Db`, so everything
/// that changes the same cache shares it.
#[derive(Default)]
pub(crate) struct Turns(Mutex<HashMap<ThreadId, Arc<tokio::sync::Mutex<()>>>>);

impl Turns {
    /// Waits for the changes under way to these conversations, and keeps
    /// others waiting until the answer is dropped. An action takes all of
    /// its turns here, at once: they're taken in order, so two that share
    /// conversations can't each wait for the other. Never called while
    /// holding turns, or with the database locked.
    pub(crate) async fn take(
        &self,
        threads: impl IntoIterator<Item = ThreadId>,
    ) -> Vec<OwnedMutexGuard<()>> {
        let threads: BTreeSet<ThreadId> = threads.into_iter().collect();
        let locks: Vec<_> = {
            let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
            // Those nobody holds or waits for any more.
            all.retain(|_, lock| Arc::strong_count(lock) > 1);
            threads
                .into_iter()
                .map(|t| Arc::clone(all.entry(t).or_default()))
                .collect()
        };
        let mut turns = Vec::with_capacity(locks.len());
        for lock in locks {
            turns.push(lock.lock_owned().await);
        }
        turns
    }

    /// `take` for conversations looked up in the cache. A sync can move an
    /// email to another conversation during the wait, so they're looked up
    /// again after it, and new ones start the wait over.
    async fn take_found(
        &self,
        find: impl Fn() -> Result<BTreeSet<ThreadId>>,
    ) -> Result<Vec<OwnedMutexGuard<()>>> {
        loop {
            let threads = find()?;
            let turns = self.take(threads.iter().copied()).await;
            if find()?.is_subset(&threads) {
                return Ok(turns);
            }
        }
    }

    /// The turns of the conversations these emails are in. An email a sync
    /// removed has none.
    async fn take_for(&self, db: &Db, messages: &[MessageId]) -> Result<Vec<OwnedMutexGuard<()>>> {
        self.take_found(|| {
            let conn = db.conn();
            let mut threads = BTreeSet::new();
            for &message in messages {
                match store::message_ref(&conn, message) {
                    Ok((_, thread, _)) => {
                        threads.insert(thread);
                    }
                    Err(CoreError::NotFound(_)) => {}
                    Err(e) => return Err(e),
                }
            }
            Ok(threads)
        })
        .await
    }

    /// How many hold the conversation's turn or wait for it.
    #[cfg(test)]
    pub(crate) fn queued(&self, thread: ThreadId) -> usize {
        let all = self.0.lock().unwrap();
        all.get(&thread)
            .map_or(0, |lock| Arc::strong_count(lock) - 1)
    }
}

/// Waits until no change to the conversation is under way, for a caller that
/// decides from its labels what to ask for: one still unanswered shows here
/// already, and may be put back.
pub async fn settled(db: &Db, thread: ThreadId) {
    db.turns.take([thread]).await;
}

/// Which Gmail call carries the change.
#[derive(Debug, Clone)]
enum Remote {
    /// `threads.modify` with the plan's labels.
    Modify,
    /// `threads.trash` (Gmail adds TRASH itself).
    Trash,
    /// `threads.untrash` (Gmail removes TRASH itself).
    Untrash,
    /// Gmail's Move to for threads wholly in the Trash: `threads.untrash`
    /// first (it doesn't bring INBOX back), then `threads.modify` with the
    /// plan's other labels.
    UntrashThenModify,
}

/// The label change for one account's threads, as Gmail label IDs.
#[derive(Debug, Default)]
struct AccountPlan {
    threads: Vec<(ThreadId, String)>,
    add: Vec<String>,
    remove: Vec<String>,
    /// A thread this holds for is as asked already: it's left alone, and
    /// nothing is sent for it. Read in `apply`, under the change's own lock.
    already: Option<fn(&ThreadBefore) -> bool>,
}

/// What a conversation's row said just before an action changed it, so Undo
/// puts back where it was. A conversation's changes go one after another
/// (`Turns`), so an earlier one has gone through or been put back by then;
/// the row on screen can be ahead of that, or behind.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadBefore {
    pub thread: ThreadId,
    pub unread: bool,
    pub starred: bool,
    pub important: bool,
    pub in_inbox: bool,
    pub in_trash: bool,
    pub in_spam: bool,
    pub muted: bool,
}

/// The conversation as it is now, for an action about to change it.
fn thread_before(conn: &Connection, thread: ThreadId) -> Result<ThreadBefore> {
    let row = query::thread_row(conn, thread)?;
    Ok(ThreadBefore {
        thread,
        unread: row.unread,
        starred: row.starred,
        important: row.important,
        in_inbox: row.in_inbox,
        in_trash: row.in_trash,
        in_spam: row.in_spam,
        muted: row.muted,
    })
}

/// What an action on conversations did. A conversation Gmail refused is
/// put back as it was; the rest keep their new state.
#[derive(Debug, Default)]
pub struct Applied {
    /// The accounts with a conversation changed.
    pub accounts: Vec<AccountId>,
    /// The conversations Gmail took.
    pub changed: Vec<ThreadId>,
    /// The conversations Gmail refused (or whose account couldn't be
    /// reached).
    pub refused: Vec<ThreadId>,
    /// Why the first of them was refused.
    pub error: Option<CoreError>,
    /// Each conversation as it was before, the refused ones too.
    pub before: Vec<ThreadBefore>,
    /// The changed conversations' emails as Gmail's answers list them.
    answers: BTreeMap<ThreadId, Vec<Message>>,
}

impl Applied {
    /// Adds another part of the same action.
    fn merge(&mut self, other: Applied) {
        for account in other.accounts {
            if !self.accounts.contains(&account) {
                self.accounts.push(account);
            }
        }
        self.accounts.sort();
        self.changed.extend(other.changed);
        self.refused.extend(other.refused);
        self.before.extend(other.before);
        self.answers.extend(other.answers);
        if self.error.is_none() {
            self.error = other.error;
        }
    }

    /// The label changes (`label_changes`) of the conversations that went
    /// through: only those have anything for Undo to put back.
    fn kept(&self, labels: Vec<LabelChanged>) -> Vec<LabelChanged> {
        labels
            .into_iter()
            .filter(|c| self.changed.contains(&c.thread))
            .collect()
    }

    /// The action's result: an error when Gmail refused and nothing
    /// changed, else what changed, with any refusal alongside.
    fn finish(self) -> Result<Applied> {
        match self.error {
            Some(e) if self.changed.is_empty() => Err(e),
            _ => Ok(self),
        }
    }
}

/// Groups local threads by owning account, with their Gmail IDs.
fn by_account(
    db: &Db,
    threads: &[ThreadId],
) -> Result<BTreeMap<AccountId, Vec<(ThreadId, String)>>> {
    let conn = db.conn();
    let mut groups: BTreeMap<AccountId, Vec<(ThreadId, String)>> = BTreeMap::new();
    for &thread in threads {
        let (account, gmail_id) = store::thread_gmail_ref(&conn, thread)?;
        let group = groups.entry(account).or_default();
        if !group.iter().any(|(t, _)| *t == thread) {
            group.push((thread, gmail_id));
        }
    }
    Ok(groups)
}

/// The same system-label change for every account.
fn system_plan(
    db: &Db,
    threads: &[ThreadId],
    add: &[&str],
    remove: &[&str],
) -> Result<BTreeMap<AccountId, AccountPlan>> {
    Ok(by_account(db, threads)?
        .into_iter()
        .map(|(account, threads)| {
            let plan = AccountPlan {
                threads,
                add: add.iter().map(|s| s.to_string()).collect(),
                remove: remove.iter().map(|s| s.to_string()).collect(),
                already: None,
            };
            (account, plan)
        })
        .collect())
}

/// Applies a plan: locally first, then per account to Gmail. Threads Gmail
/// refuses are restored locally; the others keep their new state. Reports
/// both; an error here is a local one. An account can have several plans
/// (Move to, whose labels to take off differ by thread).
async fn apply(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    plans: impl IntoIterator<Item = (AccountId, AccountPlan)>,
    remote: Remote,
) -> Result<Applied> {
    let plans: Vec<(AccountId, AccountPlan)> = plans.into_iter().collect();
    // Puts a saved label back. A thread a sync removed meanwhile has nothing
    // to put back, and the others still go on (code review).
    let put_back = |snapshot: &store::LabelSnapshot| -> Result<()> {
        let restored = store::restore_label_snapshot(&mut db.conn(), snapshot);
        match restored {
            Ok(()) | Err(CoreError::NotFound(_)) => Ok(()),
            Err(e) => Err(e),
        }
    };
    // Optimistic local change, remembering how to undo it. Each thread's is
    // made under one lock, so a sync can't change the thread between what's
    // noted and what's changed; never held across the Gmail calls below.
    let mut applied = Applied::default();
    let mut snapshots: BTreeMap<ThreadId, Vec<store::LabelSnapshot>> = BTreeMap::new();
    for (_, plan) in &plans {
        for (thread, _) in &plan.threads {
            let mut saved = Vec::new();
            let prepared = (|| -> Result<bool> {
                let mut conn = db.conn();
                let before = thread_before(&conn, *thread)?;
                let already = plan.already.is_some_and(|already| already(&before));
                applied.before.push(before);
                if already {
                    return Ok(false);
                }
                for label in plan.add.iter().chain(&plan.remove) {
                    saved.push(store::label_snapshot(&conn, *thread, label)?);
                }
                for label in &plan.add {
                    store::set_thread_label(&mut conn, *thread, label, true)?;
                }
                for label in &plan.remove {
                    store::set_thread_label(&mut conn, *thread, label, false)?;
                }
                Ok(true)
            })();
            match prepared {
                Ok(true) => {
                    snapshots.insert(*thread, saved);
                }
                Ok(false) => applied.changed.push(*thread),
                // Removed by a sync since it was planned (code review): what
                // changed is put back, it isn't sent, and it counts as
                // refused; the others still go.
                Err(e @ CoreError::NotFound(_)) => {
                    for snapshot in &saved {
                        put_back(snapshot)?;
                    }
                    applied.refused.push(*thread);
                    applied.error.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
        }
    }
    // Puts a thread's labels back as they were: all of them, or all but the
    // one named.
    let restore = |thread: &ThreadId, except: Option<&str>| -> Result<()> {
        for snapshot in &snapshots[thread] {
            if except.is_none_or(|label| snapshot.gmail_label_id != label) {
                put_back(snapshot)?;
            }
        }
        Ok(())
    };

    // These calls' answers aren't read.
    let none = |()| Vec::new();
    for (account, plan) in &plans {
        let account = *account;
        // The user is waiting on this, so it skips ahead of background sync.
        let gmail = match gmail_for(account) {
            Ok(g) => g.interactive(),
            Err(e) => {
                for (thread, _) in &plan.threads {
                    if snapshots.contains_key(thread) {
                        restore(thread, None)?;
                        applied.refused.push(*thread);
                    }
                }
                applied.error.get_or_insert(e);
                continue;
            }
        };
        let add: Vec<&str> = plan.add.iter().map(String::as_str).collect();
        let remove: Vec<&str> = plan.remove.iter().map(String::as_str).collect();
        for (thread, gmail_id) in &plan.threads {
            if !snapshots.contains_key(thread) {
                continue;
            }
            // On failure, which labels go back: all of them, or all but
            // TRASH when the untrash went through and only the change after
            // it failed (the thread is out of the Trash in Gmail too).
            let (result, except) = match &remote {
                Remote::Modify => (gmail.modify_thread(gmail_id, &add, &remove).await, None),
                Remote::Trash => (gmail.trash_thread(gmail_id).await.map(none), None),
                Remote::Untrash => (gmail.untrash_thread(gmail_id).await.map(none), None),
                Remote::UntrashThenModify => match gmail.untrash_thread(gmail_id).await {
                    Err(e) => (Err(e), None),
                    Ok(()) => {
                        let rest: Vec<&str> =
                            remove.iter().copied().filter(|l| *l != TRASH).collect();
                        (
                            gmail.modify_thread(gmail_id, &add, &rest).await,
                            Some(TRASH),
                        )
                    }
                },
            };
            // A refused change after the untrash went through counts as refused:
            // the conversation is left in All Mail, as a refusal leaves it.
            match result {
                Ok(emails) => {
                    applied.answers.insert(*thread, emails);
                    applied.changed.push(*thread);
                    if !applied.accounts.contains(&account) {
                        applied.accounts.push(account);
                    }
                }
                Err(e) => {
                    restore(thread, except)?;
                    applied.refused.push(*thread);
                    applied.error.get_or_insert(e);
                }
            }
        }
    }
    Ok(applied)
}

/// Marks threads read or unread.
pub async fn set_read(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    read: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let plans = if read {
        system_plan(db, threads, &[], &[UNREAD])?
    } else {
        system_plan(db, threads, &[UNREAD], &[])?
    };
    apply(db, gmail_for, plans, Remote::Modify).await?.finish()
}

/// Archives threads (takes them out of the Inbox), or moves them back.
/// Gmail has no archived label: archived just means not in INBOX.
pub async fn set_archived(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    archived: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    if archived {
        let plans = system_plan(db, threads, &[], &[INBOX])?;
        return apply(db, gmail_for, plans, Remote::Modify).await?.finish();
    }
    // Move to Inbox: a thread in the Trash comes out of it too, as Gmail's
    // move does (owner's choice, 2026-11-12); untrash alone would leave it
    // in All Mail only. "In the Trash" means every message, as the list's
    // `inTrash` does, so Undo (back to the Trash) matches; a thread with
    // only some messages trashed gets the plain move, and those stay
    // trashed (code review).
    let (trashed, rest): (Vec<ThreadId>, Vec<ThreadId>) = {
        let wholly = wholly_in_trash(db, threads)?;
        threads.iter().partition(|t| wholly.contains(t))
    };
    // Both parts planned before either is sent, so a conversation a sync
    // removes meanwhile can't stop the second after the first went through.
    let mut parts = Vec::new();
    for (part, remove, remote) in [
        (trashed, &[TRASH][..], Remote::UntrashThenModify),
        (rest, &[][..], Remote::Modify),
    ] {
        if !part.is_empty() {
            parts.push((system_plan(db, &part, &[INBOX], remove)?, remote));
        }
    }
    let mut applied = Applied::default();
    for (plans, remote) in parts {
        applied.merge(apply(db, &gmail_for, plans, remote).await?);
    }
    applied.finish()
}

/// The threads whose every message is in the Trash.
fn wholly_in_trash(db: &Db, threads: &[ThreadId]) -> Result<BTreeSet<ThreadId>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT EXISTS (SELECT 1 FROM messages WHERE thread_id = ?1)
           AND NOT EXISTS (SELECT 1 FROM messages m
             WHERE m.thread_id = ?1 AND NOT EXISTS (
               SELECT 1 FROM message_labels ml
               JOIN labels l ON l.id = ml.label_id
               WHERE ml.message_id = m.id AND l.gmail_label_id = 'TRASH'))",
    )?;
    let mut trashed = BTreeSet::new();
    for &thread in threads {
        let wholly: bool = stmt.query_row([thread], |r| r.get(0))?;
        if wholly {
            trashed.insert(thread);
        }
    }
    Ok(trashed)
}

/// Stars or unstars threads (every message, as `threads.modify` does).
pub async fn set_starred(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    starred: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let plans = if starred {
        system_plan(db, threads, &[STARRED], &[])?
    } else {
        system_plan(db, threads, &[], &[STARRED])?
    };
    apply(db, gmail_for, plans, Remote::Modify).await?.finish()
}

/// Marks threads important, or not (every message, as `set_starred` does).
/// Gmail also learns from it which mail to mark on its own. One already so
/// (important when any of its messages is, as its row says) is left alone,
/// so Undo, which goes by `ThreadBefore`, has nothing to put back there.
pub async fn set_important(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    important: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let mut plans = if important {
        system_plan(db, threads, &[IMPORTANT], &[])?
    } else {
        system_plan(db, threads, &[], &[IMPORTANT])?
    };
    for plan in plans.values_mut() {
        plan.already = Some(if important {
            |t| t.important
        } else {
            |t| !t.important
        });
    }
    apply(db, gmail_for, plans, Remote::Modify).await?.finish()
}

/// Moves threads to the Trash, or takes them out. Gmail empties the Trash
/// itself after 30 days; deleting forever needs a broader scope than
/// the app asks for. The cached copy mirrors what Gmail does: trashing
/// drops INBOX, and taking a thread out of the Trash doesn't bring it
/// back, so it is in All Mail only (checked in Gmail, 2026-11-12).
pub async fn set_trashed(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    trashed: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    if trashed {
        let plans = system_plan(db, threads, &[TRASH], &[INBOX])?;
        apply(db, gmail_for, plans, Remote::Trash).await?.finish()
    } else {
        let plans = system_plan(db, threads, &[], &[TRASH])?;
        apply(db, gmail_for, plans, Remote::Untrash).await?.finish()
    }
}

/// The answer for threads that are already as asked, with nothing to send.
/// One a sync removed meanwhile counts as refused, as in `apply`.
fn already_so(db: &Db, threads: impl Iterator<Item = ThreadId>) -> Result<Applied> {
    let mut applied = Applied::default();
    for thread in threads {
        let before = thread_before(&db.conn(), thread);
        match before {
            Ok(before) => {
                applied.before.push(before);
                applied.changed.push(thread);
            }
            Err(e @ CoreError::NotFound(_)) => {
                applied.refused.push(thread);
                applied.error.get_or_insert(e);
            }
            Err(e) => return Err(e),
        }
    }
    Ok(applied)
}

/// Mutes conversations, or unmutes them (`mute`). Muting puts the app's
/// mute label on them, made in each account the first time, and archives
/// them, as Gmail's Mute does; unmuting only takes the label off, leaving
/// them where they are, as Gmail's does. Routed per account.
pub async fn set_muted(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    muted: bool,
) -> Result<Applied> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let mut applied = Applied::default();
    let mut plans: BTreeMap<AccountId, AccountPlan> = BTreeMap::new();
    for (account, threads) in by_account(db, threads)? {
        let label = if muted {
            match gmail_for(account) {
                Ok(gmail) => crate::mute::ensure_label(db, &gmail.interactive(), account)
                    .await
                    .map(Some),
                Err(e) => Err(e),
            }
        } else {
            crate::mute::label_gmail_id(&db.conn(), account)
        };
        let plan = match label {
            Ok(Some(label)) if muted => AccountPlan {
                threads,
                add: vec![label],
                remove: vec![INBOX.to_string()],
                already: None,
            },
            Ok(Some(label)) => AccountPlan {
                threads,
                add: Vec::new(),
                remove: vec![label],
                already: None,
            },
            // No mute label in the account: nothing there is muted.
            Ok(None) => {
                applied.merge(already_so(db, threads.iter().map(|(t, _)| *t))?);
                continue;
            }
            Err(e) => {
                applied.refused.extend(threads.iter().map(|(t, _)| *t));
                applied.error.get_or_insert(e);
                continue;
            }
        };
        plans.insert(account, plan);
    }
    applied.merge(apply(db, gmail_for, plans, Remote::Modify).await?);
    applied.finish()
}

/// Adds and removes user labels. A user label belongs to one account, so
/// each label only applies to that account's threads in the selection; a
/// label whose account has no thread in the selection is an error (it
/// would otherwise silently do nothing). Answers with the emails it
/// changed, for Undo.
pub async fn change_labels(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    add: &[LabelId],
    remove: &[LabelId],
) -> Result<(Applied, Vec<LabelChanged>)> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let groups = by_account(db, threads)?;
    let mut plans: BTreeMap<AccountId, AccountPlan> = BTreeMap::new();
    for (labels, adding) in [(add, true), (remove, false)] {
        for &label in labels {
            let (account, gmail_label_id, kind) = store::label_ref(&db.conn(), label)?;
            if kind != LabelKind::User {
                return Err(CoreError::Invalid(format!(
                    "label {} is a system label",
                    label.0
                )));
            }
            let Some(account_threads) = groups.get(&account) else {
                return Err(CoreError::Invalid(format!(
                    "label {} belongs to an account with no selected conversation",
                    label.0
                )));
            };
            let plan = plans.entry(account).or_insert_with(|| AccountPlan {
                threads: account_threads.clone(),
                ..AccountPlan::default()
            });
            if adding {
                plan.add.push(gmail_label_id);
            } else {
                plan.remove.push(gmail_label_id);
            }
        }
    }
    let changes = label_changes(db, threads, add, remove)?;
    let applied = apply(db, gmail_for, plans, Remote::Modify)
        .await?
        .finish()?;
    let changes = applied.kept(changes);
    Ok((applied, changes))
}

/// The emails of one conversation whose label a change adds or removes:
/// for an added label, those that didn't have it; for a removed one, those
/// that did. Undo puts back exactly these, so an email that had the label
/// before keeps it. Drafts are left out: Gmail gives them only DRAFT, and
/// would refuse a user label on one.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LabelChanged {
    pub thread: ThreadId,
    pub label: LabelId,
    pub added: bool,
    pub messages: Vec<MessageId>,
    /// An added label was already on another email of the conversation, so
    /// the conversation keeps it after Undo.
    pub already_on: bool,
}

/// What `change_labels` with these arguments would change, read from the
/// cache before it runs. `change_labels` calls it with the conversations'
/// turns taken, so another change can't make it wrong. A label only touches its own account's
/// conversations, and a conversation with no email to change is left out.
pub fn label_changes(
    db: &Db,
    threads: &[ThreadId],
    add: &[LabelId],
    remove: &[LabelId],
) -> Result<Vec<LabelChanged>> {
    let groups = by_account(db, threads)?;
    let mut changes = Vec::new();
    for (labels, added) in [(add, true), (remove, false)] {
        for &label in labels {
            let (account, gmail_label_id, _) = store::label_ref(&db.conn(), label)?;
            let Some(account_threads) = groups.get(&account) else {
                continue;
            };
            for (thread, _) in account_threads {
                let had = store::label_snapshot(&db.conn(), *thread, &gmail_label_id)?
                    .messages_with_label;
                let emails = store::thread_message_ids(&db.conn(), *thread)?;
                let (with, without): (Vec<MessageId>, Vec<MessageId>) =
                    emails.into_iter().partition(|m| had.contains(m));
                let (messages, already_on) = if added {
                    (without, !with.is_empty())
                } else {
                    (with, false)
                };
                if !messages.is_empty() {
                    changes.push(LabelChanged {
                        thread: *thread,
                        label,
                        added,
                        messages,
                        already_on,
                    });
                }
            }
        }
    }
    Ok(changes)
}

/// An email Move to or Report spam changed, and the labels it gained and lost (user labels,
/// and INBOX, SPAM or TRASH), so Undo can put back exactly those. Labels go
/// by their Gmail IDs, within the account: the cache can give a deleted
/// label's own ID to a new one before Undo is pressed.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MovedEmail {
    pub account: AccountId,
    pub thread: ThreadId,
    pub gmail_message_id: String,
    pub added: Vec<String>,
    pub removed: Vec<String>,
}

/// Move to: gives conversations one user label in place of every label they
/// had, the Inbox included, as Gmail's Move to does (checked by the owner in
/// Gmail, 2026-12-24). It also takes them out of Spam, and out of the Trash
/// when they are wholly there, as Move to Inbox does. The app's mute label
/// stays: Mute is a state of the conversation, not a place it's filed.
///
/// The label belongs to one account, so every conversation must be in it.
/// Answers with what each email gained and lost, for `undo_move`.
pub async fn move_to_label(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    label: LabelId,
) -> Result<(Applied, Vec<MovedEmail>)> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    let (account, to, kind) = store::label_ref(&db.conn(), label)?;
    let mute = crate::mute::label_gmail_id(&db.conn(), account)?;
    if kind != LabelKind::User || mute.as_ref() == Some(&to) {
        return Err(CoreError::Invalid(format!(
            "label {} isn't one to move to",
            label.0
        )));
    }
    let groups = by_account(db, threads)?;
    if groups.keys().any(|a| *a != account) {
        return Err(CoreError::Invalid(format!(
            "label {} belongs to another account than a selected conversation",
            label.0
        )));
    }
    let trashed = wholly_in_trash(db, threads)?;
    // One plan a conversation: only the labels it has are taken off. Those
    // in the Trash go through another call, so they're sent apart.
    let mut out_of_trash = Vec::new();
    let mut rest = Vec::new();
    let mut moved = Vec::new();
    // Every email of each conversation the cache has, drafts included.
    let mut known: BTreeMap<ThreadId, BTreeSet<String>> = BTreeMap::new();
    for (thread, gmail_id) in groups.into_values().flatten() {
        let wholly_trashed = trashed.contains(&thread);
        let goes = |l: &store::EmailLabel| {
            l.gmail_label_id != to
                && match l.kind {
                    LabelKind::User => mute.as_ref() != Some(&l.gmail_label_id),
                    LabelKind::System => {
                        matches!(l.gmail_label_id.as_str(), INBOX | SPAM)
                            || (wholly_trashed && l.gmail_label_id == TRASH)
                    }
                }
        };
        let emails = store::thread_email_labels(&db.conn(), thread)?;
        let mut remove = BTreeSet::new();
        for email in emails {
            known
                .entry(thread)
                .or_default()
                .insert(email.gmail_message_id.clone());
            // Gmail gives a draft no label but its own.
            if email.draft {
                continue;
            }
            let has = email.labels.iter().any(|l| l.gmail_label_id == to);
            let removed: Vec<String> = email
                .labels
                .into_iter()
                .filter(goes)
                .map(|l| l.gmail_label_id)
                .collect();
            remove.extend(removed.iter().cloned());
            if !has || !removed.is_empty() {
                moved.push(MovedEmail {
                    account,
                    thread,
                    gmail_message_id: email.gmail_message_id,
                    added: if has { Vec::new() } else { vec![to.clone()] },
                    removed,
                });
            }
        }
        // The Inbox always: a reply the cache hasn't seen may be there.
        remove.insert(INBOX.to_string());
        let plan = AccountPlan {
            threads: vec![(thread, gmail_id)],
            add: vec![to.clone()],
            remove: remove.into_iter().collect(),
            already: None,
        };
        if wholly_trashed {
            out_of_trash.push((account, plan));
        } else {
            rest.push((account, plan));
        }
    }
    let mut applied = apply(db, &gmail_for, rest, Remote::Modify).await?;
    applied.merge(apply(db, &gmail_for, out_of_trash, Remote::UntrashThenModify).await?);
    let applied = applied.finish()?;
    moved.retain(|m| applied.changed.contains(&m.thread));
    // A reply that reached Gmail before the move but not the cache moved
    // too, so without this Undo would leave it out of the Inbox, unseen.
    // What it had isn't known; new mail is in the Inbox. In a conversation
    // that came out of Spam or the Trash it may have been there too, so there
    // it stays where it was moved.
    let hidden: BTreeSet<ThreadId> = moved
        .iter()
        .filter(|m| m.removed.iter().any(|l| l == SPAM || l == TRASH))
        .map(|m| m.thread)
        .collect();
    for (&thread, emails) in &applied.answers {
        if hidden.contains(&thread) {
            continue;
        }
        for email in emails {
            let has = |l: &str| email.label_ids.iter().any(|x| x == l);
            let seen = known.get(&thread).is_some_and(|k| k.contains(&email.id));
            if seen || !has(&to) {
                continue;
            }
            let from_inbox = !["SENT", SPAM, TRASH].into_iter().any(has);
            moved.push(MovedEmail {
                account,
                thread,
                gmail_message_id: email.id.clone(),
                added: vec![to.clone()],
                removed: if from_inbox {
                    vec![INBOX.to_string()]
                } else {
                    Vec::new()
                },
            });
        }
    }
    Ok((applied, moved))
}

/// Undo of `move_to_label` and of a spam report (`set_spam`): each email
/// gets back the labels it lost and loses the one it gained. Emails that changed alike go together; every
/// one is tried, and the first error comes back. A label deleted since is
/// left out.
pub async fn undo_move(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    moved: &[MovedEmail],
) -> Result<()> {
    // By email too: a conversation read again from scratch has a new ID here.
    let find = || {
        let conn = db.conn();
        let mut threads: BTreeSet<ThreadId> = moved.iter().map(|m| m.thread).collect();
        for m in moved {
            if let Some(id) = store::message_by_gmail_id(&conn, m.account, &m.gmail_message_id)? {
                threads.insert(store::message_ref(&conn, id)?.1);
            }
        }
        Ok(threads)
    };
    let _turns = db.turns.take_found(find).await?;
    type Change = (AccountId, Vec<String>, Vec<String>);
    let mut alike: BTreeMap<Change, Vec<(MessageId, String)>> = BTreeMap::new();
    // Emails the cache doesn't have (yet): changed in Gmail alone.
    let mut uncached: Vec<(Change, String)> = Vec::new();
    {
        let conn = db.conn();
        let still = |account, labels: &[String]| -> Result<Vec<String>> {
            let mut kept = Vec::new();
            for l in labels {
                if !store::label_deleted(&conn, account, l)? {
                    kept.push(l.clone());
                }
            }
            Ok(kept)
        };
        for m in moved {
            let add = still(m.account, &m.removed)?;
            let remove = still(m.account, &m.added)?;
            if add.is_empty() && remove.is_empty() {
                continue;
            }
            let change = (m.account, add, remove);
            match store::message_by_gmail_id(&conn, m.account, &m.gmail_message_id)? {
                Some(id) => alike
                    .entry(change)
                    .or_default()
                    .push((id, m.gmail_message_id.clone())),
                None => uncached.push((change, m.gmail_message_id.clone())),
            }
        }
    }
    let mut first_error = None;
    for ((account, add, remove), messages) in alike {
        let plan = MessagePlan {
            messages,
            add,
            remove,
        };
        let plans = BTreeMap::from([(account, plan)]);
        if let Err(e) = apply_messages(db, &gmail_for, plans, Remote::Modify).await {
            first_error.get_or_insert(e);
        }
    }
    for ((account, add, remove), id) in uncached {
        let add: Vec<&str> = add.iter().map(String::as_str).collect();
        let remove: Vec<&str> = remove.iter().map(String::as_str).collect();
        let result = match gmail_for(account) {
            Ok(gmail) => gmail.interactive().modify_message(&id, &add, &remove).await,
            Err(e) => Err(e),
        };
        match result {
            // Deleted in Gmail since: nothing to put back.
            Ok(()) | Err(CoreError::NotFound(_)) => {}
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// What "Empty Spam" did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EmptiedSpam {
    /// Messages moved from Spam to Trash, every account.
    pub moved: u32,
    /// Accounts that couldn't be emptied (signed out, offline…).
    pub failed: u32,
}

/// Gmail's limit for `messages.batchModify`.
const BATCH_MODIFY_MAX: usize = 1000;

/// Empties each account's Spam into Trash (Gmail deletes Trash after 30
/// days). The app has `gmail.modify`, which can't delete for good. Every
/// message in Gmail's Spam goes, not only those cached. Each account is
/// done with its own client; one failing doesn't stop the others, and the
/// error comes back only if every account failed.
pub async fn empty_spam(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    accounts: &[AccountId],
) -> Result<EmptiedSpam> {
    let mut done = EmptiedSpam {
        moved: 0,
        failed: 0,
    };
    let mut first_error = None;
    for &account in accounts {
        match empty_account_spam(db, &gmail_for, account).await {
            Ok(n) => done.moved += n,
            Err(e) => {
                done.failed += 1;
                first_error.get_or_insert(e);
            }
        }
    }
    match first_error {
        Some(e) if done.failed as usize == accounts.len() => Err(e),
        _ => Ok(done),
    }
}

async fn empty_account_spam(
    db: &Db,
    gmail_for: &impl Fn(AccountId) -> Result<GmailClient>,
    account: AccountId,
) -> Result<u32> {
    let gmail = gmail_for(account)?.interactive();
    let mut ids: Vec<String> = Vec::new();
    let mut page_token: Option<String> = None;
    loop {
        let page = gmail
            .label_message_ids(SPAM, page_token.as_deref(), 500)
            .await?;
        ids.extend(page.messages.into_iter().map(|m| m.id));
        page_token = page.next_page_token;
        if page_token.is_none() {
            break;
        }
    }
    for chunk in ids.chunks(BATCH_MODIFY_MAX) {
        gmail
            .batch_modify_messages(chunk, &[TRASH.to_string()], &[SPAM.to_string()])
            .await?;
    }
    // The cache follows at once (sync would catch up anyway).
    store::spam_to_trash(&mut db.conn(), account)?;
    Ok(u32::try_from(ids.len()).unwrap_or(u32::MAX))
}

/// Reports threads as spam (out of the Inbox, into Spam, as Gmail does) or
/// as not spam (back to the Inbox). Routed per account like the others.
///
/// A report answers with what each email gained and lost, for `undo_move`:
/// Not spam alone would put an archived conversation in the Inbox, and take
/// out of Spam emails that were there before. Drafts are listed too, since
/// Gmail marks them Spam with the rest of their conversation.
pub async fn set_spam(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    threads: &[ThreadId],
    spam: bool,
) -> Result<(Applied, Vec<MovedEmail>)> {
    let _turns = db.turns.take(threads.iter().copied()).await;
    if !spam {
        let plans = system_plan(db, threads, &[INBOX], &[SPAM])?;
        let applied = apply(db, gmail_for, plans, Remote::Modify).await?;
        return Ok((applied.finish()?, Vec::new()));
    }
    let plans = system_plan(db, threads, &[SPAM], &[INBOX])?;
    let mut moved = Vec::new();
    let mut accounts: BTreeMap<ThreadId, AccountId> = BTreeMap::new();
    let mut known: BTreeSet<(ThreadId, String)> = BTreeSet::new();
    let mut had_spam: BTreeSet<ThreadId> = BTreeSet::new();
    for (&account, plan) in &plans {
        for &(thread, _) in &plan.threads {
            accounts.insert(thread, account);
            let emails = store::thread_email_labels(&db.conn(), thread)?;
            for email in emails {
                let has = |l: &str| email.labels.iter().any(|x| x.gmail_label_id == l);
                known.insert((thread, email.gmail_message_id.clone()));
                let (in_spam, in_inbox) = (has(SPAM), has(INBOX));
                if in_spam {
                    had_spam.insert(thread);
                }
                if !in_spam || in_inbox {
                    moved.push(reported(
                        account,
                        thread,
                        email.gmail_message_id,
                        !in_spam,
                        in_inbox,
                    ));
                }
            }
        }
    }
    let applied = apply(db, gmail_for, plans, Remote::Modify)
        .await?
        .finish()?;
    moved.retain(|m| applied.changed.contains(&m.thread));
    // A reply the cache hadn't seen was reported too. As for Move to, it
    // was in the Inbox unless it was sent, a draft or in the Trash, and in a
    // conversation with emails already in Spam it stays there.
    for (&thread, emails) in &applied.answers {
        if had_spam.contains(&thread) {
            continue;
        }
        for email in emails {
            let has = |l: &str| email.label_ids.iter().any(|x| x == l);
            if !has(SPAM) || known.contains(&(thread, email.id.clone())) {
                continue;
            }
            let from_inbox = !["SENT", "DRAFT", TRASH].into_iter().any(has);
            let id = email.id.clone();
            moved.push(reported(accounts[&thread], thread, id, true, from_inbox));
        }
    }
    Ok((applied, moved))
}

/// An email reported as spam: whether that put it in Spam, and whether it
/// took it out of the Inbox.
fn reported(
    account: AccountId,
    thread: ThreadId,
    gmail_message_id: String,
    to_spam: bool,
    from_inbox: bool,
) -> MovedEmail {
    let label = |on: bool, l: &str| if on { vec![l.to_string()] } else { Vec::new() };
    MovedEmail {
        account,
        thread,
        gmail_message_id,
        added: label(to_spam, SPAM),
        removed: label(from_inbox, INBOX),
    }
}

// ---- One email at a time ----

/// The label change for one account's emails, as Gmail label IDs.
#[derive(Debug, Default)]
struct MessagePlan {
    messages: Vec<(MessageId, String)>,
    add: Vec<String>,
    remove: Vec<String>,
}

/// Groups local messages by owning account, with their Gmail IDs. An
/// email a sync has removed is left out, so the others still change; if
/// none is left, that's the error (code review).
fn messages_by_account(
    db: &Db,
    messages: &[MessageId],
) -> Result<BTreeMap<AccountId, Vec<(MessageId, String)>>> {
    let conn = db.conn();
    let mut groups: BTreeMap<AccountId, Vec<(MessageId, String)>> = BTreeMap::new();
    let mut gone = None;
    for &message in messages {
        let (account, _, gmail_id) = match store::message_ref(&conn, message) {
            Ok(found) => found,
            Err(e @ CoreError::NotFound(_)) => {
                gone.get_or_insert(e);
                continue;
            }
            Err(e) => return Err(e),
        };
        let group = groups.entry(account).or_default();
        if !group.iter().any(|(m, _)| *m == message) {
            group.push((message, gmail_id));
        }
    }
    match gone {
        Some(e) if groups.is_empty() => Err(e),
        _ => Ok(groups),
    }
}

/// The same system-label change for every account's emails.
fn system_message_plan(
    db: &Db,
    messages: &[MessageId],
    add: &[&str],
    remove: &[&str],
) -> Result<BTreeMap<AccountId, MessagePlan>> {
    Ok(messages_by_account(db, messages)?
        .into_iter()
        .map(|(account, messages)| {
            let plan = MessagePlan {
                messages,
                add: add.iter().map(|s| s.to_string()).collect(),
                remove: remove.iter().map(|s| s.to_string()).collect(),
            };
            (account, plan)
        })
        .collect())
}

/// `apply` for emails: locally first, then each email to Gmail; an email
/// Gmail refuses is put back as it was, and the first error returned.
async fn apply_messages(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    plans: BTreeMap<AccountId, MessagePlan>,
    remote: Remote,
) -> Result<Vec<AccountId>> {
    // Whether each email had each label before, to put back on failure.
    // The lock is taken per statement, never across the Gmail calls.
    let mut before: BTreeMap<MessageId, Vec<(String, bool)>> = BTreeMap::new();
    // Puts an email's labels back as they were (all, or all but `except`). An
    // email a sync removed meanwhile has nothing to put back (code review).
    let restore_from =
        |before: &[(String, bool)], message: MessageId, except: Option<&str>| -> Result<()> {
            for (label, had) in before {
                if except.is_none_or(|e| label != e) {
                    let put = store::restore_message_label(&mut db.conn(), message, label, *had);
                    match put {
                        Ok(()) | Err(CoreError::NotFound(_)) => {}
                        Err(e) => return Err(e),
                    }
                }
            }
            Ok(())
        };
    for plan in plans.values() {
        for (message, _) in &plan.messages {
            let mut had = Vec::new();
            let changed = (|| -> Result<()> {
                for label in plan.add.iter().chain(&plan.remove) {
                    let has = store::message_has_label(&db.conn(), *message, label)?;
                    had.push((label.clone(), has));
                }
                for label in &plan.add {
                    store::set_message_label(&mut db.conn(), *message, label, true)?;
                }
                for label in &plan.remove {
                    store::set_message_label(&mut db.conn(), *message, label, false)?;
                }
                Ok(())
            })();
            match changed {
                Ok(()) => {
                    before.insert(*message, had);
                }
                // Removed by a sync since it was planned: what was changed
                // is put back, it isn't sent, and the others still are.
                Err(CoreError::NotFound(_)) => restore_from(&had, *message, None)?,
                Err(e) => return Err(e),
            }
        }
    }
    let restore = |message: &MessageId, except: Option<&str>| -> Result<()> {
        restore_from(&before[message], *message, except)
    };

    let mut first_error: Option<CoreError> = None;
    for (&account, plan) in &plans {
        let gmail = match gmail_for(account) {
            Ok(g) => g.interactive(),
            Err(e) => {
                for (message, _) in &plan.messages {
                    if before.contains_key(message) {
                        restore(message, None)?;
                    }
                }
                first_error.get_or_insert(e);
                continue;
            }
        };
        let add: Vec<&str> = plan.add.iter().map(String::as_str).collect();
        let remove: Vec<&str> = plan.remove.iter().map(String::as_str).collect();
        for (message, gmail_id) in &plan.messages {
            if !before.contains_key(message) {
                continue;
            }
            let (result, except) = match &remote {
                Remote::Modify => (gmail.modify_message(gmail_id, &add, &remove).await, None),
                Remote::Trash => (gmail.trash_message(gmail_id).await, None),
                Remote::Untrash => (gmail.untrash_message(gmail_id).await, None),
                Remote::UntrashThenModify => match gmail.untrash_message(gmail_id).await {
                    Err(e) => (Err(e), None),
                    Ok(()) => {
                        let rest: Vec<&str> =
                            remove.iter().copied().filter(|l| *l != TRASH).collect();
                        (
                            gmail.modify_message(gmail_id, &add, &rest).await,
                            Some(TRASH),
                        )
                    }
                },
            };
            if let Err(e) = result {
                restore(message, except)?;
                first_error.get_or_insert(e);
            }
        }
    }
    match first_error {
        Some(e) => Err(e),
        None => Ok(changed_accounts(&plans, &before)),
    }
}

/// The accounts with an email changed here: one whose every email a sync
/// removed after the plan was made changed nothing.
fn changed_accounts<T>(
    plans: &BTreeMap<AccountId, MessagePlan>,
    changed: &BTreeMap<MessageId, T>,
) -> Vec<AccountId> {
    plans
        .iter()
        .filter(|(_, plan)| plan.messages.iter().any(|(m, _)| changed.contains_key(m)))
        .map(|(&account, _)| account)
        .collect()
}

/// Marks emails read or unread ("Mark unread from here" names the email
/// and the ones after it).
pub async fn set_messages_read(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    messages: &[MessageId],
    read: bool,
) -> Result<Vec<AccountId>> {
    let _turns = db.turns.take_for(db, messages).await?;
    let plans = if read {
        system_message_plan(db, messages, &[], &[UNREAD])?
    } else {
        system_message_plan(db, messages, &[UNREAD], &[])?
    };
    apply_messages(db, gmail_for, plans, Remote::Modify).await
}

/// Moves emails to the Trash, or takes them out. The cached copy mirrors
/// a conversation's: trashing drops INBOX. Taking one out puts it back in
/// the Inbox only with `to_inbox` (Undo, for an email that was there),
/// as untrash alone doesn't.
pub async fn set_messages_trashed(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    messages: &[MessageId],
    trashed: bool,
    to_inbox: bool,
) -> Result<Vec<AccountId>> {
    let _turns = db.turns.take_for(db, messages).await?;
    if trashed {
        let plans = system_message_plan(db, messages, &[TRASH], &[INBOX])?;
        apply_messages(db, gmail_for, plans, Remote::Trash).await
    } else if to_inbox {
        let plans = system_message_plan(db, messages, &[INBOX], &[TRASH])?;
        apply_messages(db, gmail_for, plans, Remote::UntrashThenModify).await
    } else {
        let plans = system_message_plan(db, messages, &[], &[TRASH])?;
        apply_messages(db, gmail_for, plans, Remote::Untrash).await
    }
}

/// Adds and removes user labels on emails. As for conversations, a label
/// applies only to its own account's emails, and one whose account has
/// none of them is an error.
pub async fn change_message_labels(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    messages: &[MessageId],
    add: &[LabelId],
    remove: &[LabelId],
) -> Result<Vec<AccountId>> {
    let _turns = db.turns.take_for(db, messages).await?;
    let groups = messages_by_account(db, messages)?;
    let mut plans: BTreeMap<AccountId, MessagePlan> = BTreeMap::new();
    for (labels, adding) in [(add, true), (remove, false)] {
        for &label in labels {
            let (account, gmail_label_id, kind) = store::label_ref(&db.conn(), label)?;
            if kind != LabelKind::User {
                return Err(CoreError::Invalid(format!(
                    "label {} is a system label",
                    label.0
                )));
            }
            let Some(account_messages) = groups.get(&account) else {
                return Err(CoreError::Invalid(format!(
                    "label {} belongs to an account with no selected email",
                    label.0
                )));
            };
            let plan = plans.entry(account).or_insert_with(|| MessagePlan {
                messages: account_messages.clone(),
                ..MessagePlan::default()
            });
            if adding {
                plan.add.push(gmail_label_id);
            } else {
                plan.remove.push(gmail_label_id);
            }
        }
    }
    apply_messages(db, gmail_for, plans, Remote::Modify).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::held::{conversation, has, held, Held};
    use std::time::Duration;

    #[test]
    fn undo_keeps_the_label_changes_of_conversations_that_went_through() {
        let change = |thread: i64| LabelChanged {
            thread: ThreadId(thread),
            label: LabelId(9),
            added: true,
            messages: vec![MessageId(thread * 10)],
            already_on: false,
        };
        let applied = Applied {
            changed: vec![ThreadId(1)],
            refused: vec![ThreadId(2)],
            ..Applied::default()
        };
        assert_eq!(applied.kept(vec![change(1), change(2)]), vec![change(1)]);
    }

    #[test]
    fn a_thread_gone_from_the_cache_does_not_stop_the_others_already_so() {
        let db = Db::open_in_memory().unwrap();
        db.conn()
            .execute_batch(
                "INSERT INTO accounts (id, google_sub, email, color, oauth_client, created_at)
                 VALUES (1, 's1', 'maya@x.example', '#fff', 'c', 0);
                 INSERT INTO threads (id, account_id, gmail_thread_id) VALUES (1, 1, 't1');",
            )
            .unwrap();
        let applied = already_so(&db, [ThreadId(9), ThreadId(1)].into_iter()).unwrap();
        assert_eq!(applied.changed, vec![ThreadId(1)]);
        assert_eq!(applied.refused, vec![ThreadId(9)]);
        assert!(matches!(applied.error, Some(CoreError::NotFound(_))));
        assert_eq!(applied.before.len(), 1);
    }

    #[test]
    fn an_account_whose_emails_all_vanished_did_not_change() {
        let plan = |ids: &[i64]| MessagePlan {
            messages: ids
                .iter()
                .map(|&i| (MessageId(i), format!("g{i}")))
                .collect(),
            ..MessagePlan::default()
        };
        let plans = BTreeMap::from([
            (AccountId(1), plan(&[1, 2])),
            (AccountId(2), plan(&[3])),
            (AccountId(3), plan(&[4, 5])),
        ]);
        // Account 2's only email and account 3's first were removed by a
        // sync before they changed.
        let changed = BTreeMap::from([(MessageId(1), ()), (MessageId(2), ()), (MessageId(5), ())]);
        assert_eq!(
            changed_accounts(&plans, &changed),
            vec![AccountId(1), AccountId(3)]
        );
    }

    const REFUSED: fn() -> CoreError = || CoreError::Auth("ended".into());

    /// A wait that never ends fails the test rather than hanging it.
    async fn ends<T>(work: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(20), work)
            .await
            .expect("waits forever")
    }

    async fn until(what: impl Fn() -> bool) {
        ends(async {
            while !what() {
                tokio::task::yield_now().await;
            }
        })
        .await;
    }

    #[tokio::test]
    async fn turns_taken_in_opposite_orders_do_not_wait_for_each_other() {
        let turns = Turns::default();
        let (one, two) = (ThreadId(1), ThreadId(2));
        let held = (turns.take([one]).await, turns.take([two]).await);
        // Both wait before either conversation is free. Without one order for
        // all, each would then get one of the two and wait for the other.
        let free = async {
            until(|| turns.queued(one) == 3 && turns.queued(two) == 3).await;
            drop(held);
        };
        ends(async {
            // Each lets go when it's done, as an action does.
            let turns = &turns;
            let change = |threads: [ThreadId; 2]| async move { drop(turns.take(threads).await) };
            tokio::join!(change([one, two]), change([two, one]), free);
        })
        .await;
    }

    #[tokio::test]
    async fn a_conversation_named_twice_is_taken_once_and_forgotten_after() {
        let turns = Turns::default();
        let one = ThreadId(1);
        let taken = ends(turns.take([one, one])).await;
        assert_eq!(taken.len(), 1);
        drop(taken);
        let _other = turns.take([ThreadId(2)]).await;
        assert_eq!(turns.0.lock().unwrap().len(), 1);
    }

    fn email_of(db: &Db, thread: ThreadId) -> MessageId {
        store::thread_message_ids(&db.conn(), thread).unwrap()[0]
    }

    /// An email's action waits for the conversation it was in. If a sync moves
    /// the email meanwhile, the action must wait for the new one too.
    #[tokio::test]
    async fn an_email_moved_during_the_wait_waits_for_its_new_conversation() {
        let db = Db::open_in_memory().unwrap();
        let (from, to) = (conversation(&db, "g1"), conversation(&db, "g2"));
        let email = email_of(&db, from);
        let moved = [MovedEmail {
            account: store::message_ref(&db.conn(), email).unwrap().0,
            thread: from,
            gmail_message_id: "m-g1".into(),
            added: vec![],
            removed: vec![STARRED.into()],
        }];
        for undo in [false, true] {
            db.conn()
                .execute(
                    "UPDATE messages SET thread_id = ?1 WHERE id = ?2",
                    rusqlite::params![from, email],
                )
                .unwrap();
            let (google, gmail) = held(REFUSED, 1);
            let old = db.turns.take([from]).await;
            let new = db.turns.take([to]).await;
            let action = async {
                let gmail_for = |_| Ok(gmail.clone());
                if undo {
                    undo_move(&db, gmail_for, &moved).await.is_err()
                } else {
                    let ids = [email];
                    set_messages_read(&db, gmail_for, &ids, true).await.is_err()
                }
            };
            let sync = async {
                until(|| db.turns.queued(from) == 2).await;
                db.conn()
                    .execute(
                        "UPDATE messages SET thread_id = ?1 WHERE id = ?2",
                        rusqlite::params![to, email],
                    )
                    .unwrap();
                drop(old);
                until(|| db.turns.queued(to) == 2 || google.asked() > 0).await;
                assert_eq!(google.asked(), 0, "waits for the new conversation");
                drop(new);
            };
            let (refused, ()) = ends(async { tokio::join!(action, sync) }).await;
            assert!(refused, "Gmail was asked, and refused");
        }
    }

    #[tokio::test]
    async fn a_change_waits_until_the_one_before_is_put_back() {
        let db = Db::open_in_memory().unwrap();
        let thread = conversation(&db, "g1");
        let (google, gmail): (Arc<Held>, GmailClient) = held(REFUSED, 0);
        let gmail_for = |_| Ok(gmail.clone());
        let threads = [thread];
        let window = set_archived(&db, gmail_for, &threads, true);
        let other = set_trashed(&db, gmail_for, &threads, true);
        let let_go = async {
            until(|| google.asked() == 1 && db.turns.queued(thread) == 2).await;
            google.let_go(2);
        };
        let (a, b, ()) = ends(async { tokio::join!(window, other, let_go) }).await;
        assert!(a.is_err() && b.is_err());
        assert!(has(&db, thread, INBOX) && !has(&db, thread, TRASH));
    }
}
