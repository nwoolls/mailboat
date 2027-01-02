//! Events pushed from Rust to the window. Types are exported to TS.

use mail_core::mail::notify;
use mail_core::model::{AccountId, AccountSyncState};
use mail_core::sync::{SyncEvents, SyncProgress};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

/// An account's sync status changed (idle, syncing, backoff, error).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SyncStatusEvent(pub AccountSyncState);

/// Progress during a sync pass.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SyncProgressEvent(pub SyncProgress);

/// Progress asking Gmail for the list headers the Subscriptions view
/// needs, in one account; the last one has `done` equal to `total`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct SubscriptionsFillEvent(pub mail_core::subscriptions::FillProgress);

/// Cached mail for this account changed; refresh lists that include it.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MailChangedEvent {
    pub account_id: AccountId,
    /// Only drafts changed (saved, deleted or discarded), and no other mail
    /// came into the cache with them (`SavedDraft::other_mail_changed`).
    /// AI summaries and reply ideas leave drafts out, so they aren't asked
    /// again for it:
    /// asking again while a reply was typed made the summary above it
    /// blink, which moved the reply under the person's cursor.
    pub drafts_only: bool,
}

impl MailChangedEvent {
    /// Mail changed (a sync, an action, a send): every list refreshes.
    pub fn mail(account_id: AccountId) -> Self {
        Self {
            account_id,
            drafts_only: false,
        }
    }

    /// Only drafts changed.
    pub fn drafts(account_id: AccountId) -> Self {
        Self {
            account_id,
            drafts_only: true,
        }
    }
}

/// An account's From addresses (Gmail "Send mail as") changed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct IdentitiesChangedEvent {
    pub account_id: AccountId,
}

/// An account changed in Rust (e.g. the permissions its sign-in carries);
/// re-read the account list.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct AccountsChangedEvent;

/// The app → Settings… (⌘,) in the menu bar: open the Settings page.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct OpenSettingsEvent;

pub struct TauriSyncEvents {
    pub app: AppHandle,
    pub log: std::sync::Arc<crate::sync_log::SyncLog>,
    /// For reading what new mail notifications say.
    pub db: std::sync::Arc<mail_core::db::Db>,
    /// Which accounts' sign-outs have been told already.
    pub sign_outs: std::sync::Mutex<mail_core::mail::notify::SignOuts>,
}

impl TauriSyncEvents {
    /// The OS notification for a sign-out, once per sign-out (the window's
    /// notice is separate and always shows). Silent when the account may not
    /// show notifications (`notify::allowed`).
    fn notify_signed_out(&self, state: &AccountSyncState) {
        let is_new = self
            .sign_outs
            .lock()
            .unwrap()
            .is_new(state.account_id, state.status);
        if !is_new {
            return;
        }
        // A read that fails says nothing about the person's settings (the
        // defaults have notifications on), so it isn't guessed: not told,
        // and a later report may be.
        let read = {
            let conn = self.db.conn();
            let allowed = mail_core::mail::notify::allowed(&conn, state.account_id);
            let account = mail_core::db::accounts::get(&conn, state.account_id);
            allowed.and_then(|on| account.map(|a| (on, a.email)))
        };
        let Ok((allowed, email)) = read else {
            // Nothing to say it about (or no way to know whether to): not told.
            self.sign_outs.lock().unwrap().forget(state.account_id);
            return;
        };
        if !allowed {
            return;
        }
        let notice = mail_core::mail::notify::signed_out_notice(&email);
        crate::notifications::show(&self.app, vec![notice]);
    }
}

impl SyncEvents for TauriSyncEvents {
    fn status(&self, state: AccountSyncState) {
        self.notify_signed_out(&state);
        let _ = SyncStatusEvent(state).emit(&self.app);
    }
    fn progress(&self, progress: SyncProgress) {
        let _ = SyncProgressEvent(progress).emit(&self.app);
    }
    fn mail_changed(&self, account_id: AccountId) {
        let _ = MailChangedEvent::mail(account_id).emit(&self.app);
    }
    fn log(&self, account: AccountId, line: &str) {
        self.log.write(account, line);
    }
    fn new_mail(
        &self,
        account: AccountId,
        inbox: &[mail_core::model::MessageId],
        all: &[mail_core::model::MessageId],
    ) {
        // Which to notify about, by Settings → Notifications and Accounts
        // (none when that can't be read, or a silenced account could show
        // one), and the sign-in codes, which go to the window whether or not
        // notifications are on. One read of the cache for both, so an email
        // can't be waited for by one and not the other.
        let (found, needs_body, plan, label) = {
            let conn = self.db.conn();
            let (found, needs_body) =
                mail_core::mail::codes::in_messages(&conn, inbox).unwrap_or_default();
            let with_code: Vec<_> = found.iter().map(|c| c.message_id).collect();
            let plan = notify::plan(&conn, account, inbox, all, &with_code, &needs_body)
                .unwrap_or_default();
            // The account's address, when there's more than one to tell apart.
            let active = mail_core::db::accounts::active(&conn).unwrap_or_default();
            let label = (active.len() > 1)
                .then(|| active.into_iter().find(|a| a.id == account))
                .flatten()
                .map(|a| a.email);
            (found, needs_body, plan, label)
        };
        let notify::Plan { now, mut later } = plan;
        let (app, db, waiting_label) = (self.app.clone(), self.db.clone(), label.clone());
        crate::codes::arrived(&self.app, &self.db, found, needs_body, move |time_up| {
            if later.is_empty() {
                return;
            }
            // The settings may have changed during the wait.
            let ready =
                notify::settle(&db.conn(), account, &mut later, time_up).unwrap_or_default();
            show_notices(&app, &db, account, &ready, waiting_label.as_deref());
        });
        show_notices(&self.app, &self.db, account, &now, label.as_deref());
    }
    fn identities_changed(&self, account_id: AccountId) {
        let _ = IdentitiesChangedEvent { account_id }.emit(&self.app);
    }
    fn account_changed(&self, _account_id: AccountId) {
        let _ = AccountsChangedEvent.emit(&self.app);
    }
}

/// A `mailto:` link arrived; take it with `mailto_take`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct MailtoEvent;

/// A folder was asked for (Windows: the taskbar icon's menu); take it with
/// `view_request_take`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct ViewRequestEvent;

/// A command chosen in the menu bar, by its ID (`features/commands`).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct MenuCommandEvent(pub String);

/// Banners for these new messages (none for none).
fn show_notices(
    app: &AppHandle,
    db: &std::sync::Arc<mail_core::db::Db>,
    account: AccountId,
    messages: &[mail_core::model::MessageId],
    label: Option<&str>,
) {
    if messages.is_empty() {
        return;
    }
    let notices = {
        let conn = db.conn();
        let content = mail_core::settings::load(&conn)
            .unwrap_or_default()
            .notification_content;
        mail_core::mail::notify::notices(&conn, account, messages, label, content)
            .unwrap_or_default()
    };
    crate::notifications::show(app, notices);
}
