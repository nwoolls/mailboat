//! Types shared by the database, sync engine and the UI (exported to
//! TypeScript through specta). IDs here are local surrogate IDs, never Gmail
//! IDs, so they are unique across all accounts.

use serde::{Deserialize, Serialize};
use specta::Type;

macro_rules! id_type {
    ($name:ident) => {
        #[derive(
            Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, Type,
        )]
        pub struct $name(pub i64);

        impl rusqlite::ToSql for $name {
            fn to_sql(&self) -> rusqlite::Result<rusqlite::types::ToSqlOutput<'_>> {
                self.0.to_sql()
            }
        }

        impl rusqlite::types::FromSql for $name {
            fn column_result(
                v: rusqlite::types::ValueRef<'_>,
            ) -> rusqlite::types::FromSqlResult<Self> {
                i64::column_result(v).map($name)
            }
        }
    };
}

id_type!(AccountId);
id_type!(ThreadId);
id_type!(MessageId);
id_type!(LabelId);
id_type!(AttachmentId);
id_type!(DraftId);
id_type!(KeptDraftId);
id_type!(TemplateId);
id_type!(SavedSearchId);
id_type!(ContactPhotoId);
id_type!(ImportId);
id_type!(ImportItemId);
id_type!(EmailTaskId);
id_type!(EmailEventId);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: AccountId,
    pub email: String,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
    /// Hex color used to mark this account's rows in unified views.
    pub color: String,
    /// Which OAuth client config this account signed in with.
    pub oauth_client: String,
    /// Features this account's sign-in doesn't cover yet (it signed in
    /// before the app asked for them); signing in again adds them.
    pub missing_permissions: Vec<Permission>,
    /// How the AI writing assistant should write for this account, in the
    /// owner's words (Settings → AI → Writing style); empty is none.
    pub writing_style: String,
    /// The app switched route and this account hasn't signed in on the new
    /// one yet: it waits for that sign-in (docs/PAID.md → Switching route).
    pub moving: bool,
    /// Whether it shows notifications (Settings → Accounts), while they're
    /// on for new mail at all.
    pub notifications: bool,
    /// Which of its new mail notifies (Settings → Notifications).
    pub notify_about: NotifyAbout,
    /// Whether its mail is in the folders of All accounts (Settings →
    /// Accounts). Search finds it either way.
    pub in_all: bool,
    /// Whether it's in use (Settings → Accounts). One that's off keeps its
    /// sign-in and its mail on this computer, but doesn't sync, and shows
    /// nowhere but there.
    pub active: bool,
}

/// Which of an account's new mail notifies.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotifyAbout {
    /// What arrives in the Inbox (only Primary, with Inbox categories on).
    #[default]
    Inbox,
    /// Anything new except Spam and Trash (mail a rule skipped the Inbox for).
    AllNew,
    /// What arrives in the Inbox, in any category, from the people chosen
    /// (`mail::notify_people`), and sign-in codes from anyone.
    People,
}

impl NotifyAbout {
    /// As saved on the account's row.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            NotifyAbout::Inbox => "inbox",
            NotifyAbout::AllNew => "allNew",
            NotifyAbout::People => "people",
        }
    }

    pub(crate) fn parse(saved: &str) -> Option<Self> {
        [Self::Inbox, Self::AllNew, Self::People]
            .into_iter()
            .find(|c| c.as_str() == saved)
    }
}

/// Optional Google permissions, by the feature that needs them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    /// Address suggestions from Google Contacts.
    Contacts,
    /// Answering meeting invitations.
    Calendar,
    /// Rules, signatures and the vacation responder.
    GmailSettings,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    pub name: Option<String>,
    pub email: String,
}

/// Gmail system labels that unify across accounts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SystemLabel {
    Inbox,
    Unread,
    Starred,
    Important,
    Sent,
    Draft,
    Spam,
    Trash,
}

impl SystemLabel {
    pub const ALL: [SystemLabel; 8] = [
        SystemLabel::Inbox,
        SystemLabel::Unread,
        SystemLabel::Starred,
        SystemLabel::Important,
        SystemLabel::Sent,
        SystemLabel::Draft,
        SystemLabel::Spam,
        SystemLabel::Trash,
    ];

    pub fn gmail_id(self) -> &'static str {
        match self {
            SystemLabel::Inbox => "INBOX",
            SystemLabel::Unread => "UNREAD",
            SystemLabel::Starred => "STARRED",
            SystemLabel::Important => "IMPORTANT",
            SystemLabel::Sent => "SENT",
            SystemLabel::Draft => "DRAFT",
            SystemLabel::Spam => "SPAM",
            SystemLabel::Trash => "TRASH",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LabelKind {
    System,
    User,
}

impl LabelKind {
    pub fn as_str(self) -> &'static str {
        match self {
            LabelKind::System => "system",
            LabelKind::User => "user",
        }
    }

    pub fn parse(s: &str) -> Self {
        if s == "user" {
            LabelKind::User
        } else {
            LabelKind::System
        }
    }
}

/// Where a label shows in the sidebar: Gmail's `labelListVisibility`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LabelSidebar {
    /// Always (`labelShow`, Gmail's default).
    Show,
    /// Only while it has unread mail (`labelShowIfUnread`).
    ShowIfUnread,
    /// Not with the other labels (`labelHide`): in the sidebar's Hidden fold.
    Hide,
}

impl LabelSidebar {
    /// Gmail's name for it.
    pub fn as_gmail(self) -> &'static str {
        match self {
            LabelSidebar::Show => "labelShow",
            LabelSidebar::ShowIfUnread => "labelShowIfUnread",
            LabelSidebar::Hide => "labelHide",
        }
    }

    /// From Gmail's name; anything else (or none) is Gmail's default.
    pub fn from_gmail(s: &str) -> Self {
        match s {
            "labelShowIfUnread" => LabelSidebar::ShowIfUnread,
            "labelHide" => LabelSidebar::Hide,
            _ => LabelSidebar::Show,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub id: LabelId,
    pub account_id: AccountId,
    pub gmail_label_id: String,
    pub name: String,
    pub kind: LabelKind,
    pub color_bg: Option<String>,
    pub color_fg: Option<String>,
    /// Where it shows in the sidebar (Gmail's "Show in label list").
    pub sidebar: LabelSidebar,
    /// Whether it shows on conversations in the list (Gmail's "Show in
    /// message list", `messageListVisibility`).
    pub on_conversations: bool,
}

/// How many conversations under one label (system or user, in one account)
/// have unread mail. Labels with none are left out.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LabelUnread {
    pub label_id: LabelId,
    pub account_id: AccountId,
    /// `INBOX`, `UNREAD`, `DRAFT`, … or a user label's ID.
    pub gmail_label_id: String,
    pub unread: u32,
}

/// Gmail's inbox categories (its Inbox tabs). Gmail sorts each email it
/// receives into one, whether or not the tabs are on in Gmail, and marks it
/// with a `CATEGORY_*` label.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum Category {
    Primary,
    Social,
    Updates,
    Forums,
    Promotions,
}

impl Category {
    pub const ALL: [Category; 5] = [
        Category::Primary,
        Category::Social,
        Category::Updates,
        Category::Forums,
        Category::Promotions,
    ];

    pub fn gmail_id(self) -> &'static str {
        match self {
            Category::Primary => "CATEGORY_PERSONAL",
            Category::Social => "CATEGORY_SOCIAL",
            Category::Updates => "CATEGORY_UPDATES",
            Category::Forums => "CATEGORY_FORUMS",
            Category::Promotions => "CATEGORY_PROMOTIONS",
        }
    }

    /// Its name as serde spells it (`"promotions"`), which SQL hands back.
    pub fn key(self) -> &'static str {
        match self {
            Category::Primary => "primary",
            Category::Social => "social",
            Category::Updates => "updates",
            Category::Forums => "forums",
            Category::Promotions => "promotions",
        }
    }

    pub fn from_key(key: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|c| c.key() == key)
    }
}

/// Inbox conversations of one account in one category (Primary included),
/// sorted as Settings → Viewing → Inbox categories says: all of an
/// account's Inbox is Primary while its categories are off.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub account_id: AccountId,
    pub category: Category,
    pub total: u32,
    pub unread: u32,
}

/// Which accounts a query covers. A single-account view is `Only` with one ID.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", content = "ids", rename_all = "camelCase")]
pub enum AccountFilter {
    All,
    Only(Vec<AccountId>),
}

/// What a list view shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MailView {
    /// Unifies across accounts (Inbox, Starred, ...).
    System { label: SystemLabel },
    /// A user label belongs to exactly one account.
    #[serde(rename_all = "camelCase")]
    UserLabel { label_id: LabelId },
    /// Every thread except Spam and Trash (unifies across accounts).
    AllMail,
    /// All Mail minus the Inbox. Gmail has no "archived" label: archived
    /// just means not in INBOX.
    Archive,
    /// Conversations that need the person's reply (`nudges`).
    ToReply,
    /// Conversations waiting on someone else's reply (`nudges`).
    Waiting,
    /// One category of the Inbox (Settings → Viewing → Inbox categories),
    /// unified across accounts. An account whose categories are off, or
    /// that doesn't show this one, counts its Inbox mail as Primary.
    InboxCategory { category: Category },
    /// Full-text search, of the cache and Gmail. Spam and Trash are left
    /// out, as in Gmail, unless `with_spam_trash` (Settings → Viewing).
    #[serde(rename_all = "camelCase")]
    Search {
        text: String,
        #[serde(default)]
        with_spam_trash: bool,
    },
    /// A saved search (`crate::saved_searches`), by its ID: its text is read
    /// from its row, so saving a change doesn't change the view. When every
    /// part of the text is one the cache can answer
    /// (`db::local_search::parse`), the cache answers it, so archiving a
    /// conversation takes it off the list at once; otherwise it's a search,
    /// as `Search`. One that no longer exists lists nothing.
    SavedSearch { id: SavedSearchId },
    /// The same for text not saved yet: what a saved search being edited
    /// will show.
    SavedSearchDraft { query: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListCursor {
    pub last_message_at: i64,
    pub thread_id: ThreadId,
    /// A search's group of the last row (`query::search_rank`): a search
    /// is ordered by it first. `None` for every other view.
    #[serde(default)]
    pub rank: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    pub accounts: AccountFilter,
    pub view: MailView,
    pub cursor: Option<ListCursor>,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: ThreadId,
    pub account_id: AccountId,
    pub subject: String,
    pub snippet: String,
    /// Distinct senders in the thread, in the order they first wrote.
    pub senders: Vec<ThreadSender>,
    /// Unix milliseconds of the newest message.
    pub last_message_at: i64,
    pub message_count: u32,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    /// Has the INBOX label (so "archive" applies; otherwise "move to Inbox").
    pub in_inbox: bool,
    /// Wholly in the Trash (so "restore" applies; otherwise "trash").
    pub in_trash: bool,
    /// User labels on the thread (all of the thread's own account).
    pub label_ids: Vec<LabelId>,
    /// Nothing but an unsent draft: opening it goes to the composer.
    pub only_draft: bool,
    /// In Spam (so "Not spam" applies; otherwise "Report spam").
    pub in_spam: bool,
    /// Holds an email you sent (Gmail's SENT label), so "Send again" applies.
    pub in_sent: bool,
    /// A sign-in code in its newest mail, if it arrived in the last day
    /// (`mail::codes`), shown on the row to copy.
    pub sign_in_code: Option<String>,
    /// Muted (`mute`): carries the app's mute label in its account.
    pub muted: bool,
    /// Has Gmail's IMPORTANT label on any of its emails.
    pub important: bool,
    /// Needs the person's reply, or waits on someone else's (`nudges`).
    /// Only the app's own lists and reader fill it in (`nudges::mark`).
    pub nudge: Option<crate::nudges::Nudge>,
}

/// Someone who wrote in a conversation, for its list row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSender {
    pub name: Option<String>,
    pub email: String,
    /// At least one of their messages in it is unread.
    #[serde(default)]
    pub unread: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPage {
    pub threads: Vec<ThreadSummary>,
    pub next_cursor: Option<ListCursor>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageMeta {
    pub id: MessageId,
    pub account_id: AccountId,
    pub thread_id: ThreadId,
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    /// Only an email you sent has one (Gmail keeps Bcc on your own sent
    /// copy). `None` when it isn't known yet: a sent email synced before
    /// sync asked for Bcc, which `message_bcc` fills in.
    pub bcc: Option<Vec<Address>>,
    pub subject: String,
    pub snippet: String,
    /// Unix milliseconds.
    pub internal_date: i64,
    pub unread: bool,
    pub starred: bool,
    pub has_attachments: bool,
    /// An unsent draft (Gmail lists drafts inside their conversation).
    pub draft: bool,
    /// In the Trash on its own, or with its conversation.
    pub trashed: bool,
    /// In the Inbox (what Undo after moving it to the Trash puts back).
    pub in_inbox: bool,
    /// Its own user labels (the conversation's are all its emails' together).
    pub label_ids: Vec<LabelId>,
    /// Whether it offers Unsubscribe from its mailing list.
    pub unsubscribe: crate::unsubscribe::Unsubscribe,
    /// When it's one of Gmail's emoji reactions to an email that's here too.
    /// Still listed as an email: the reader alone shows it on the other one.
    pub reaction: Option<Reaction>,
    /// Whether you can react to it with an emoji (`compose::react`).
    pub can_react: bool,
}

/// An emoji put on another email of the conversation (Gmail's reactions).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    pub emoji: String,
    /// The email it answers.
    pub on: MessageId,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ThreadDetail {
    pub thread: ThreadSummary,
    pub messages: Vec<MessageMeta>,
    /// User labels on this thread (all belong to the thread's account).
    pub labels: Vec<Label>,
}

/// Per-account sync status, shown in the sidebar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SyncStatus {
    Idle,
    Syncing,
    Backoff,
    AuthError,
    Error,
}

impl SyncStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            SyncStatus::Idle => "idle",
            SyncStatus::Syncing => "syncing",
            SyncStatus::Backoff => "backoff",
            SyncStatus::AuthError => "authError",
            SyncStatus::Error => "error",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "syncing" => SyncStatus::Syncing,
            "backoff" => SyncStatus::Backoff,
            "authError" => SyncStatus::AuthError,
            "error" => SyncStatus::Error,
            _ => SyncStatus::Idle,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountSyncState {
    pub account_id: AccountId,
    pub status: SyncStatus,
    pub error_kind: Option<String>,
    pub error_message: Option<String>,
    pub last_sync_at: Option<i64>,
}

/// A file attached to a received message. Inline images the email shows
/// itself (`cid:`) aren't listed as attachments.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: AttachmentId,
    pub message_id: MessageId,
    pub filename: String,
    pub mime_type: String,
    /// Bytes, as Gmail reports it.
    pub size: u64,
}
