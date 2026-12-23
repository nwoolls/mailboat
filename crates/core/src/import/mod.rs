//! Importing an Apple Mail export into a Gmail account (`messages.import`).
//!
//! The person picks an export ([`export::find`] lists its mailboxes, and
//! [`preview`] counts their emails), chooses mailboxes and options, and the
//! import runs in the background ([`run::run`]): each email goes to Gmail
//! with the label of its mailbox, dated by its own `Date` header.
//!
//! Every email's place in the export and its state are kept in the cache
//! (`store`), so an import that stops (the app quits, the Mac sleeps, the
//! connection drops) goes on from where it was. A record of each email
//! imported into each account (`imported_emails`, a fingerprint of the
//! email and the ID Gmail gave it) means an email is never added twice: a
//! second copy, in another mailbox or a later import, only gets its labels
//! added to the email Gmail already has. Each email goes up through a
//! resumable upload whose address is kept, so after a quit or a broken
//! connection the import asks Gmail how that upload ended rather than
//! sending the email again.
//!
//! What's kept is the export's path, its mailbox names and the place of
//! each email in it, not the emails: subjects and senders are read from the
//! export when shown. The import's records go when the person closes its
//! report; the fingerprints stay with the account (and go with it).

pub mod export;
pub mod mbox;
pub mod run;
pub mod sender;
mod store;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::model::{AccountId, ImportId, ImportItemId};

pub use store::{
    active, dismiss, import_with_stand_in, interrupted, item_account, pause_unfinished, progress,
    save_email, skipped, skipped_email, summary,
};

/// The largest email Gmail takes (150 MB, Google's limit for
/// `messages.import`). A larger one is listed as skipped.
pub const MAX_EMAIL: u64 = 150 * 1024 * 1024;

/// One mailbox of an export, counted (`preview`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreviewMailbox {
    /// Its name and the names of the folders it's in, outermost first, as
    /// the export names them (this is how the import refers to it).
    pub path: Vec<String>,
    /// The name to show: as the person gave it in Mail (`A/C` for Mail's
    /// `A÷C`), without a part's number.
    pub name: String,
    pub emails: u32,
    pub bytes: u64,
    /// Emails over [`MAX_EMAIL`], which will be skipped.
    pub too_large: u32,
    /// The Gmail label its emails would get with each label style (none
    /// for the top Inbox), so the screen shows the names the import uses.
    pub nested_label: Option<String>,
    pub flat_label: Option<String>,
    /// Which part it is (2, 3, …) of a mailbox Mail split into parts; its
    /// emails go where the first part's go.
    pub part: Option<u32>,
    /// It's the export's top Inbox (or a part of it): its emails go to
    /// Gmail's Inbox, or are archived, instead of getting a label.
    pub top_inbox: bool,
}

/// What an export holds, before anything is imported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreview {
    /// The name of what was picked, for the screen.
    pub name: String,
    pub mailboxes: Vec<PreviewMailbox>,
    /// Mailboxes Mail is still exporting, left out.
    pub still_exporting: u32,
    /// Other exports saved in the same folder as a single picked mailbox.
    pub beside: Option<Beside>,
}

/// Exports saved next to the one picked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Beside {
    /// The folder holding them all, to pick instead.
    pub folder: String,
    /// How many others are there.
    pub count: u32,
}

/// How mailboxes become Gmail labels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LabelStyle {
    /// By path: `Clients/Fernhill`, which Gmail shows under `Clients`.
    Nested,
    /// The mailbox's own name: `Fernhill`.
    Flat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    pub labels: LabelStyle,
    /// The emails in a top mailbox named Inbox go to Gmail's Inbox; when
    /// off, they're archived (in All Mail with no label).
    pub top_to_inbox: bool,
    /// Imported emails are marked read; when off, they arrive unread.
    pub mark_read: bool,
}

/// An import to start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewImport {
    pub account_id: AccountId,
    /// What was picked: an export folder or an mbox file.
    pub source: String,
    /// The mailboxes chosen, by path (as `PreviewMailbox::path`).
    pub mailboxes: Vec<Vec<String>>,
    pub options: ImportOptions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImportState {
    /// Reading the export to find each email.
    Preparing,
    Running,
    Paused,
    /// Stopped by the person before the end.
    Stopped,
    Done,
}

/// Why an import paused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PauseReason {
    /// The person paused it.
    Asked,
    /// The export isn't where it was (moved, renamed, a drive unplugged).
    SourceMissing,
    /// The account must sign in again (or Gmail refused the app access).
    SignIn,
    /// Gmail refused to make a mailbox's label; the detail is its answer.
    LabelRefused,
}

/// Why an email wasn't imported.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    /// Over [`MAX_EMAIL`].
    TooLarge,
    /// Gmail refused it; the detail is Gmail's answer.
    Refused,
    /// It has no `From` header, which Gmail needs ([`sender`]). The person
    /// can have it imported with a stand-in sender.
    NoSender,
    /// It has no bytes at all.
    Empty,
}

/// One mailbox's part of an import.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MailboxProgress {
    pub path: Vec<String>,
    /// The Gmail label its emails get (none for an Inbox at the top).
    pub label: Option<String>,
    pub emails: u32,
    pub done: u32,
    pub skipped: u32,
}

/// The email being sent, for the screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CurrentEmail {
    pub subject: Option<String>,
    pub from: Option<String>,
    /// Its `Date` header, in milliseconds.
    pub date: Option<i64>,
    pub bytes: u64,
    pub sent: u64,
}

/// Where an import stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub id: ImportId,
    pub account_id: AccountId,
    /// The name of what was picked.
    pub source_name: String,
    pub state: ImportState,
    pub pause_reason: Option<PauseReason>,
    /// What Gmail said, when it refused a label.
    pub pause_detail: Option<String>,
    /// Gmail can't be reached: it tries again by itself.
    pub waiting: bool,
    pub emails: u32,
    pub done: u32,
    pub skipped: u32,
    /// How many emails the done ones are in Gmail: fewer when some were
    /// copies of one another (the same email, which Gmail keeps once).
    /// Counted once the import has ended; until then, and in a test run,
    /// the same as `done`.
    pub in_gmail: u32,
    /// The bytes of every email that will be sent (too large ones left out).
    pub bytes: u64,
    /// The bytes sent so far, the email being sent included.
    pub bytes_done: u64,
    pub current: Option<CurrentEmail>,
    pub mailboxes: Vec<MailboxProgress>,
    /// While preparing: how much of the export has been read.
    pub prepared_bytes: u64,
    /// Every email of the export has been found and counted. Until then a
    /// mailbox's counts are only what was found so far (one not reached
    /// yet has none), paused or not.
    pub prepared: bool,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    /// A test run: nothing is sent to Gmail (`run::test_run_from_env`).
    pub test_run: bool,
}

/// An email that wasn't imported, for the report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkippedEmail {
    pub id: ImportItemId,
    pub mailbox: Vec<String>,
    pub subject: Option<String>,
    pub from: Option<String>,
    pub date: Option<i64>,
    pub bytes: u64,
    pub reason: SkipReason,
    /// Gmail's answer, when it refused the email.
    pub detail: Option<String>,
}

/// Gmail's own label names, which a user label can't take.
const RESERVED: &[&str] = &[
    "inbox",
    "sent",
    "sent mail",
    "drafts",
    "draft",
    "spam",
    "trash",
    "bin",
    "starred",
    "important",
    "unread",
    "chat",
    "chats",
    "all mail",
    "scheduled",
    "snoozed",
    "category_personal",
    "category_social",
    "category_promotions",
    "category_updates",
    "category_forums",
];

/// Whether a mailbox is the export's top Inbox, whose emails go to Gmail's
/// Inbox (or are archived) instead of getting a label.
pub fn is_top_inbox(path: &[String]) -> bool {
    path.len() == 1 && path[0].eq_ignore_ascii_case("inbox")
}

/// The Gmail label a mailbox's emails get. The export's top Inbox isn't
/// part of the names (it only made the folders show in the exporting app),
/// so `Inbox/Clients/Fernhill` is `Clients/Fernhill` nested or `Fernhill`
/// flat, and the Inbox itself has none. A name Gmail keeps for itself
/// (`Sent`) gets " (imported)" added.
pub fn label_for(path: &[String], style: LabelStyle) -> Option<String> {
    let names: Vec<&str> = match path.split_first() {
        Some((top, rest)) if top.eq_ignore_ascii_case("inbox") => {
            rest.iter().map(|s| s.trim()).collect()
        }
        _ => path.iter().map(|s| s.trim()).collect(),
    };
    let names: Vec<&str> = names.into_iter().filter(|n| !n.is_empty()).collect();
    if names.is_empty() {
        return None;
    }
    let name = match style {
        LabelStyle::Nested => names
            .iter()
            .map(|n| unreserved(n))
            .collect::<Vec<_>>()
            .join("/"),
        LabelStyle::Flat => unreserved(names.last().copied().unwrap_or_default()),
    };
    Some(name)
}

fn unreserved(name: &str) -> String {
    // A "/" inside a name would read as nesting.
    let name = name.replace('/', "-");
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(&name)) {
        format!("{name} (imported)")
    } else {
        name
    }
}

/// `Clients/Fernhill/2024` → `Clients`, `Clients/Fernhill`: the labels to
/// make first so Gmail shows the nesting.
pub fn parents(label: &str) -> Vec<String> {
    let parts: Vec<&str> = label.split('/').collect();
    (1..parts.len()).map(|n| parts[..n].join("/")).collect()
}

/// Counts the emails in each mailbox of `source` (reading every byte, but
/// fingerprinting nothing), for the screen that chooses what to import.
pub fn preview(source: &std::path::Path) -> crate::error::Result<ExportPreview> {
    let found = export::find_all(source)?;
    let mut mailboxes = Vec::with_capacity(found.mailboxes.len());
    for mailbox in found.mailboxes {
        let emails = mbox::scan(&mailbox.file, false, |_| true)?;
        // As the import names them (`store::create`).
        let label = |style| label_for(&mailbox.label_path, style);
        mailboxes.push(PreviewMailbox {
            nested_label: label(LabelStyle::Nested),
            flat_label: label(LabelStyle::Flat),
            emails: emails.len() as u32,
            bytes: emails.iter().map(|e| e.span.len).sum(),
            too_large: emails.iter().filter(|e| e.span.len > MAX_EMAIL).count() as u32,
            part: mailbox.part,
            top_inbox: is_top_inbox(&mailbox.label_path),
            name: mailbox.label_path.last().cloned().unwrap_or_default(),
            path: mailbox.path,
        });
    }
    Ok(ExportPreview {
        name: mbox::file_name(source),
        mailboxes,
        still_exporting: found.still_exporting,
        beside: found.beside.map(|(folder, count)| Beside {
            folder: folder.to_string_lossy().into_owned(),
            count,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(path: &str) -> Vec<String> {
        path.split('/').map(String::from).collect()
    }

    #[test]
    fn a_slash_in_a_mailboxs_name_does_not_nest_its_label() {
        // Mail's `A÷C.mbox`, put back to `A/C` by `export`.
        let path = vec!["Inbox".to_string(), "Sent 1/1/22".to_string()];
        assert_eq!(
            label_for(&path, LabelStyle::Nested).as_deref(),
            Some("Sent 1-1-22")
        );
    }

    #[test]
    fn labels_leave_out_the_top_inbox() {
        assert_eq!(label_for(&p("Inbox"), LabelStyle::Nested), None);
        assert_eq!(
            label_for(&p("Inbox/Clients/Fernhill"), LabelStyle::Nested).as_deref(),
            Some("Clients/Fernhill")
        );
        assert_eq!(
            label_for(&p("Inbox/Clients/Fernhill"), LabelStyle::Flat).as_deref(),
            Some("Fernhill")
        );
        assert_eq!(
            label_for(&p("Archive/2020"), LabelStyle::Nested).as_deref(),
            Some("Archive/2020")
        );
    }

    #[test]
    fn gmails_own_names_get_a_suffix() {
        assert_eq!(
            label_for(&p("Inbox/Sent"), LabelStyle::Flat).as_deref(),
            Some("Sent (imported)")
        );
        assert_eq!(
            label_for(&p("Inbox/Projects/Trash"), LabelStyle::Nested).as_deref(),
            Some("Projects/Trash (imported)")
        );
    }

    #[test]
    fn nested_labels_list_their_parents() {
        assert_eq!(
            parents("Clients/Fernhill/2024"),
            ["Clients", "Clients/Fernhill"]
        );
        assert!(parents("Receipts").is_empty());
    }

    #[test]
    fn the_top_inbox_is_only_the_one_at_the_top() {
        assert!(is_top_inbox(&p("Inbox")));
        assert!(is_top_inbox(&p("INBOX")));
        assert!(!is_top_inbox(&p("Clients/Inbox")));
    }
}
