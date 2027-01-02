//! App-wide settings that Rust acts on, from the Settings page. Settings
//! only the window uses (like transparency) stay in the web view's storage,
//! so they apply before the first paint.
//!
//! Stored as one JSON value; a setting missing from it (added in a later
//! version) takes its default.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ai::{AiProvider, Quality};
use crate::error::{CoreError, Result};
use crate::mail::images::RemoteImages;
use crate::model::AccountId;

const KEY: &str = "app";
/// Whether the app has said it's still running after its window closed: a
/// key of its own, as "Restore default settings" shouldn't make it say so
/// again.
const TOLD_RUNNING_KEY: &str = "toldStillRunning";

/// Light or dark, or following macOS (the default).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

/// How emails that can follow the theme are shown, for senders without a
/// choice of their own (the reader's "Original colors" / "Adapted colors",
/// which wins): adapted to the theme (the default), or in their original
/// colors on a white card.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EmailColors {
    #[default]
    Adapted,
    Original,
}

/// Which releases the updater offers: only finished ones (the default), or
/// test versions ("betas") too, which come first and may have bugs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

/// What the number on the Dock icon counts, named after the folders it
/// matches: unread in All Inboxes (the default), everything in Unread, or
/// nothing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DockBadge {
    #[default]
    Inbox,
    /// Saved as "allUnread" before it was renamed to match the folder.
    #[serde(alias = "allUnread")]
    Unread,
    Off,
}

/// Which new mail notified in every account, before each account had its own
/// choice (`model::NotifyAbout`). Never add a value: an older version would
/// fail to read it, and take every setting back to its default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotifyFor {
    #[default]
    Inbox,
    AllNew,
}

/// What a new-mail notification shows (DASA 1.10.2: sensitive data on
/// screen). The default shows everything; the others keep the sender, or
/// everything, off the screen and out of Notification Center.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum NotificationContent {
    /// The sender, the subject, and a sign-in code if the email has one.
    #[default]
    Everything,
    /// The sender only.
    Sender,
    /// Only that there is new mail.
    Nothing,
}

/// A stretch of each day without notifications, in minutes after local
/// midnight. `start` after `end` runs overnight (22:00 to 07:00).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct QuietHours {
    pub on: bool,
    pub start: u16,
    pub end: u16,
}

impl Default for QuietHours {
    fn default() -> Self {
        Self {
            on: false,
            start: 22 * 60,
            end: 7 * 60,
        }
    }
}

impl QuietHours {
    /// Whether `minute` (after local midnight) is inside them.
    pub fn covers(&self, minute: u16) -> bool {
        if !self.on || self.start == self.end {
            return false;
        }
        if self.start < self.end {
            (self.start..self.end).contains(&minute)
        } else {
            minute >= self.start || minute < self.end
        }
    }

    /// Whether it's quiet now, by this Mac's clock.
    pub fn covers_now(&self) -> bool {
        let now = jiff::ZonedDateTime::now();
        self.covers((i32::from(now.hour()) * 60 + i32::from(now.minute())) as u16)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    /// Show a macOS notification when new mail arrives in an Inbox.
    pub new_mail_notifications: bool,
    /// Not used any more: each account has its own (`accounts::notify_about`,
    /// which started from this). Kept as it was for an older version that
    /// someone goes back to.
    pub notify_for: NotifyFor,
    /// What a notification shows.
    pub notification_content: NotificationContent,
    /// When notifications stay quiet.
    pub quiet_hours: QuietHours,
    /// Set on the window from Rust, so the glass, the page and emails'
    /// own dark styles all follow it, from the first paint.
    pub theme: Theme,
    /// How emails are colored, for senders without a choice of their own.
    pub email_colors: EmailColors,
    /// Which of the app icon choices shows in the Dock, by name (e.g.
    /// "C10-orange"); `None` is the icon the app is built with.
    pub app_icon: Option<String>,
    /// The unread count on the Dock icon, across every account.
    pub dock_badge: DockBadge,
    /// Whether remote images load for senders without a saved choice.
    pub remote_images: RemoteImages,
    /// Download remote images when mail arrives, as Apple Mail's "Protect
    /// Mail Activity" does (`mail::prefetch`).
    pub image_prefetch: bool,
    /// The most the downloaded images may take, in MB.
    pub image_cache_mb: u32,
    /// Summaries and writing help (Settings → AI).
    pub ai: AiSettings,
    /// What AI apps (Claude Desktop, Claude Code) may do with each
    /// account's mail through the app's MCP server. Nothing by default.
    pub mcp: McpSettings,
    /// Look for a new version at launch and about once a day. It only
    /// looks and tells: installing is always the person's click.
    pub auto_check_updates: bool,
    /// Whether test versions are offered as updates too. Choosing Stable
    /// again never goes back to an older version: it only waits for a
    /// finished release newer than the one installed.
    pub update_channel: UpdateChannel,
    /// Show the version's What's new page, from the app's website, the
    /// first time the app starts after an update (`whats_new::due_at_start`).
    pub show_whats_new: bool,
    /// Gmail's categories as Inbox tabs, per account (Settings → Viewing).
    /// Off for an account until chosen: Gmail doesn't tell other apps
    /// whether its tabs are on, and sorts mail into categories either way.
    pub inbox_categories: Vec<InboxCategories>,
    /// The task app connected in Settings → Integrations, where "Create a
    /// task" puts tasks. Its sign-in is in the keychain (`todoist`).
    pub task_app: Option<TaskApp>,
    /// Mail that needs a reply and mail waiting on one (`nudges`).
    pub nudges: NudgeSettings,
    /// Closing the window keeps the app running, with an icon in the
    /// notification area. Only on Windows: macOS always does, in the Dock,
    /// and on Linux closing the window quits.
    pub keep_running: bool,
}

/// Which conversations the To Reply and Waiting views look for (`nudges`).
/// One that's off is hidden, and its mail isn't read for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NudgeSettings {
    pub reply: bool,
    pub waiting: bool,
}

impl Default for NudgeSettings {
    fn default() -> Self {
        Self {
            reply: true,
            waiting: true,
        }
    }
}

/// An app that emails can be turned into tasks in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum TaskApp {
    Todoist,
}

impl TaskApp {
    pub fn name(self) -> &'static str {
        match self {
            TaskApp::Todoist => "Todoist",
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            TaskApp::Todoist => "todoist",
        }
    }
}

/// One account's Inbox categories. While `on`, its Inbox shows Primary
/// apart from the categories in `shown`; mail of a category not shown stays
/// in Primary, as Gmail does with a tab that's turned off. `shown` is kept
/// while off, so turning it back on brings back the same picks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxCategories {
    pub account_id: AccountId,
    pub on: bool,
    /// Never Primary, which always shows.
    pub shown: Vec<crate::model::Category>,
}

impl AppSettings {
    /// The categories each account shows apart from Primary, for the
    /// queries: only accounts with categories on and something picked.
    pub fn category_split(&self) -> crate::db::query::CategorySplit {
        crate::db::query::CategorySplit::new(
            self.inbox_categories
                .iter()
                .filter(|c| c.on)
                .map(|c| (c.account_id, c.shown.clone())),
        )
    }
}

/// Which accounts AI apps may use through the MCP server (`crate::mcp`),
/// by surrogate ID. Reading, creating drafts, labeling and archiving are
/// separate choices; each of the others needs reading too. Nothing is ever
/// sent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct McpSettings {
    pub read: Vec<AccountId>,
    pub drafts: Vec<AccountId>,
    /// Adding and removing the account's own labels on a conversation.
    pub labels: Vec<AccountId>,
    /// Taking a conversation out of the Inbox.
    pub archive: Vec<AccountId>,
}

impl McpSettings {
    pub fn can_read(&self, account: AccountId) -> bool {
        self.read.contains(&account)
    }

    pub fn can_draft(&self, account: AccountId) -> bool {
        self.can_read(account) && self.drafts.contains(&account)
    }

    pub fn can_label(&self, account: AccountId) -> bool {
        self.can_read(account) && self.labels.contains(&account)
    }

    pub fn can_archive(&self, account: AccountId) -> bool {
        self.can_read(account) && self.archive.contains(&account)
    }
}

/// When the summary above an opened conversation appears.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ReaderSummary {
    Off,
    /// A Summarize button; nothing is sent until it's pressed.
    Button,
    /// By itself, for conversations long enough to need one.
    #[default]
    Auto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSettings {
    /// Claude and ChatGPT once connected (signed in through their own
    /// tools). Apple Intelligence needs no connecting.
    pub connected: Vec<AiProvider>,
    /// Who writes the one-line summaries in the list; `None` is off
    /// (the email's own first words show, as before).
    pub list_summaries: Option<AiProvider>,
    pub reader_summary: ReaderSummary,
    pub reader_provider: AiProvider,
    /// Who helps write replies and new mail.
    pub writing_provider: AiProvider,
    /// Which Claude model writes (Haiku, Sonnet, Opus); for ChatGPT, how
    /// hard it thinks (always "best", medium, now that the model is chosen).
    pub writing_quality: Quality,
    /// Which ChatGPT model writes (a Codex catalog slug); `None` is
    /// Codex's default.
    pub chatgpt_model: Option<String>,
    /// Keep saved summaries (the default): each is reused until new mail
    /// arrives in its conversation, and stays on this computer until it is
    /// written again or cleared. Off: they are forgotten when the app quits
    /// and at the next launch (`ai::summaries::forget_unless_kept`), so one
    /// lives only as long as the app stays open.
    pub keep_summaries: bool,
    /// Who suggests a task's title, date and notes from the email it's made
    /// from; `None` is off (the form keeps its own defaults).
    pub fill_provider: Option<AiProvider>,
}

impl Default for AiSettings {
    /// Apple Intelligence for everything, as it keeps mail on the Mac.
    /// Elsewhere list summaries and filling in tasks start off: they'd send
    /// mail to a cloud provider just by scrolling, or by opening a form, and
    /// that provider has to be chosen.
    fn default() -> Self {
        Self {
            connected: Vec::new(),
            list_summaries: cfg!(target_os = "macos").then_some(AiProvider::Apple),
            reader_summary: ReaderSummary::Auto,
            reader_provider: AiProvider::Apple,
            writing_provider: AiProvider::Apple,
            writing_quality: Quality::Best,
            chatgpt_model: None,
            keep_summaries: true,
            fill_provider: cfg!(target_os = "macos").then_some(AiProvider::Apple),
        }
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            new_mail_notifications: true,
            notify_for: NotifyFor::Inbox,
            notification_content: NotificationContent::Everything,
            quiet_hours: QuietHours::default(),
            theme: Theme::System,
            email_colors: EmailColors::Adapted,
            app_icon: None,
            dock_badge: DockBadge::Inbox,
            remote_images: RemoteImages::Load,
            image_prefetch: true,
            image_cache_mb: 500,
            ai: AiSettings::default(),
            mcp: McpSettings::default(),
            auto_check_updates: true,
            update_channel: UpdateChannel::Stable,
            show_whats_new: true,
            inbox_categories: Vec::new(),
            task_app: None,
            nudges: NudgeSettings::default(),
            keep_running: false,
        }
    }
}

/// Every setting back to its default ("Restore default settings"), except
/// which AI providers and task app are connected: those are sign-ins, not
/// preferences.
pub fn defaults_from(current: &AppSettings) -> AppSettings {
    AppSettings {
        task_app: current.task_app,
        ai: AiSettings {
            connected: current.ai.connected.clone(),
            ..AiSettings::default()
        },
        ..AppSettings::default()
    }
}

/// The saved settings, or the defaults if none were saved (or they can't
/// be read, which shouldn't happen: they're only written by `save`).
pub fn load(conn: &Connection) -> Result<AppSettings> {
    let json: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            [KEY],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default())
}

pub fn save(conn: &Connection, settings: &AppSettings) -> Result<()> {
    let json = serde_json::to_string(settings)
        .map_err(|e| CoreError::Other(format!("save settings: {e}")))?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        params![KEY, json],
    )?;
    Ok(())
}

/// Whether this is the first time the window closed with the app running
/// on (`AppSettings::keep_running`), when the app says where it went. True
/// only once.
pub fn first_close(conn: &Connection) -> Result<bool> {
    let added = conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, '1') ON CONFLICT (key) DO NOTHING",
        [TOLD_RUNNING_KEY],
    )?;
    Ok(added > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The browser tests' copy of the default settings
    /// (`tests/browser/settingsDefaults.json`, what the Settings pages are
    /// shown with there), kept equal to these. Running this test writes the
    /// file; it fails when the file had to change, so the change is
    /// committed. The browser tests show the app as on a Mac, so the file
    /// holds the Mac's defaults whichever system runs this (list summaries
    /// and filling in tasks start off elsewhere).
    #[test]
    fn the_browser_tests_have_the_default_settings() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tests/browser/settingsDefaults.json");
        let before = std::fs::read_to_string(&path).unwrap_or_default();
        let mut mac = AppSettings::default();
        mac.ai.list_summaries = Some(AiProvider::Apple);
        mac.ai.fill_provider = Some(AiProvider::Apple);
        let after = serde_json::to_string_pretty(&mac).unwrap() + "\n";
        if before != after {
            std::fs::write(&path, &after).unwrap();
        }
        assert!(
            before == after,
            "tests/browser/settingsDefaults.json was out of date and has been rewritten; commit it"
        );
    }
    use crate::db::Db;

    /// Every setting is decided to be, or not to be, about privacy
    /// (what leaves the computer, or how long it is kept). The ones that are
    /// are covered by a line on Settings → Privacy
    /// (`src/features/settings/model/privacy.ts`), which can be a general one:
    /// it needn't name the setting. A new setting fails this test until it is
    /// listed in one of the two lists below, so adding one means deciding.
    /// Nested settings are named `group.field`, at any depth.
    const ON_THE_PRIVACY_PAGE: &[&str] = &[
        "notificationContent",
        "remoteImages",
        "imagePrefetch",
        "imageCacheMb",
        "autoCheckUpdates",
        "updateChannel",
        "showWhatsNew",
        "ai.listSummaries",
        "ai.readerSummary",
        "ai.readerProvider",
        "ai.writingProvider",
        "ai.keepSummaries",
        "ai.fillProvider",
        "taskApp",
        "mcp.read",
        "mcp.drafts",
    ];
    const NOT_ABOUT_PRIVACY: &[&str] = &[
        "newMailNotifications",
        "notifyFor",
        "quietHours.on",
        "quietHours.start",
        "quietHours.end",
        "theme",
        "emailColors",
        "appIcon",
        "dockBadge",
        "ai.connected",
        "ai.writingQuality",
        "ai.chatgptModel",
        // How the Inbox is split into Gmail's categories: what's shown, the
        // badge and notifications. Nothing leaves the computer for it.
        "inboxCategories",
        // What AI apps may change in an account they already read: labels
        // and the Inbox, which Gmail is told as for any action. Nothing
        // more of the mail goes to the AI app for it.
        "mcp.labels",
        "mcp.archive",
        // Worked out on the computer from mail it already has.
        "nudges.reply",
        "nudges.waiting",
        // The app goes on doing what it does while its window is open.
        "keepRunning",
    ];

    #[test]
    fn every_setting_is_decided_to_be_on_the_privacy_page_or_not() {
        // Every field, however deeply nested (`quietHours.start`, `ai.readerSummary`).
        // Nothing here is skipped when serialized (no `skip_serializing_if`), so
        // the default's JSON shows them all; a field that was would need adding
        // by hand.
        fn leaves(prefix: &str, value: &serde_json::Value, out: &mut Vec<String>) {
            match value.as_object() {
                Some(fields) => {
                    for (key, inner) in fields {
                        let name = if prefix.is_empty() {
                            key.clone()
                        } else {
                            format!("{prefix}.{key}")
                        };
                        leaves(&name, inner, out);
                    }
                }
                None => out.push(prefix.to_string()),
            }
        }
        let json = serde_json::to_value(AppSettings::default()).unwrap();
        let mut keys: Vec<String> = Vec::new();
        leaves("", &json, &mut keys);
        keys.sort();
        let mut decided: Vec<String> = ON_THE_PRIVACY_PAGE
            .iter()
            .chain(NOT_ABOUT_PRIVACY)
            .map(|k| k.to_string())
            .collect();
        decided.sort();
        // A setting is in one list, once: a key in both (or twice) is no decision.
        let twice: Vec<_> = decided.windows(2).filter(|w| w[0] == w[1]).collect();
        assert!(twice.is_empty(), "Listed more than once: {twice:?}");
        let unlisted: Vec<_> = keys.iter().filter(|k| !decided.contains(k)).collect();
        let stale: Vec<_> = decided.iter().filter(|k| !keys.contains(k)).collect();
        assert!(
            unlisted.is_empty() && stale.is_empty(),
            "Settings and the Privacy page's lists disagree. Not listed: {unlisted:?}. \
             Listed but gone: {stale:?}. Add a new setting to ON_THE_PRIVACY_PAGE (and \
             check that a line in `privacy.ts` covers it) if it decides what leaves the computer or how \
             long data is kept, else to NOT_ABOUT_PRIVACY."
        );
    }

    #[test]
    fn the_app_says_only_once_that_it_is_still_running() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        assert!(first_close(&conn).unwrap());
        assert!(!first_close(&conn).unwrap());
        save(&conn, &defaults_from(&load(&conn).unwrap())).unwrap();
        assert!(!first_close(&conn).unwrap());
    }

    #[test]
    fn defaults_until_saved_then_what_was_saved() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        assert_eq!(load(&conn).unwrap(), AppSettings::default());
        assert!(load(&conn).unwrap().new_mail_notifications);
        let off = AppSettings {
            new_mail_notifications: false,
            notify_for: NotifyFor::AllNew,
            notification_content: NotificationContent::Nothing,
            quiet_hours: QuietHours {
                on: true,
                start: 60,
                end: 120,
            },
            theme: Theme::Dark,
            email_colors: EmailColors::Original,
            app_icon: Some("C10-orange".into()),
            dock_badge: DockBadge::Off,
            remote_images: RemoteImages::Correspondents,
            image_prefetch: false,
            image_cache_mb: 1000,
            auto_check_updates: false,
            update_channel: UpdateChannel::Beta,
            show_whats_new: false,
            ai: AiSettings {
                connected: vec![AiProvider::Claude],
                list_summaries: None,
                reader_summary: ReaderSummary::Button,
                reader_provider: AiProvider::Claude,
                writing_provider: AiProvider::ChatGpt,
                writing_quality: Quality::Strongest,
                chatgpt_model: Some("gpt-6-astra".into()),
                keep_summaries: false,
                fill_provider: Some(AiProvider::Claude),
            },
            mcp: McpSettings {
                read: vec![AccountId(1), AccountId(2)],
                drafts: vec![AccountId(2)],
                labels: vec![AccountId(1)],
                archive: vec![AccountId(2)],
            },
            inbox_categories: vec![InboxCategories {
                account_id: AccountId(2),
                on: true,
                shown: vec![crate::model::Category::Promotions],
            }],
            task_app: Some(TaskApp::Todoist),
            nudges: NudgeSettings {
                reply: false,
                waiting: false,
            },
            keep_running: true,
        };
        save(&conn, &off).unwrap();
        save(&conn, &off).unwrap();
        assert_eq!(load(&conn).unwrap(), off);
    }

    #[test]
    fn settings_missing_from_storage_take_their_default() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('app', '{\"theme\":\"light\"}')",
            [],
        )
        .unwrap();
        let loaded = load(&conn).unwrap();
        assert_eq!(loaded.theme, Theme::Light);
        assert_eq!(loaded.email_colors, EmailColors::Adapted);
        assert!(loaded.new_mail_notifications);
        assert_eq!(loaded.notification_content, NotificationContent::Everything);
        assert_eq!(loaded.app_icon, None);
        assert_eq!(loaded.remote_images, RemoteImages::Load);
        assert!(loaded.image_prefetch);
        assert_eq!(loaded.image_cache_mb, 500);
        // Apple Intelligence exists only on macOS; elsewhere nothing is on.
        assert_eq!(
            loaded.ai.list_summaries,
            cfg!(target_os = "macos").then_some(AiProvider::Apple)
        );
        assert_eq!(loaded.notify_for, NotifyFor::Inbox);
        assert!(!loaded.quiet_hours.on);
        // Settings saved before the switch existed look for updates, as new ones do.
        assert!(loaded.auto_check_updates);
        assert_eq!(loaded.update_channel, UpdateChannel::Stable);
        // Settings saved before the switch existed keep their summaries.
        assert!(loaded.ai.keep_summaries);
        conn.execute(
            "UPDATE app_settings SET value = '{\"ai\":{\"connected\":[]}}' WHERE key = 'app'",
            [],
        )
        .unwrap();
        assert!(load(&conn).unwrap().ai.keep_summaries);
    }

    #[test]
    fn restoring_defaults_keeps_connections_only() {
        let changed = AppSettings {
            task_app: Some(TaskApp::Todoist),
            new_mail_notifications: false,
            theme: Theme::Dark,
            dock_badge: DockBadge::Off,
            ai: AiSettings {
                connected: vec![AiProvider::Claude],
                writing_provider: AiProvider::Claude,
                ..AiSettings::default()
            },
            ..AppSettings::default()
        };
        let restored = defaults_from(&changed);
        assert_eq!(restored.ai.connected, vec![AiProvider::Claude]);
        assert_eq!(
            restored,
            AppSettings {
                task_app: Some(TaskApp::Todoist),
                ai: AiSettings {
                    connected: vec![AiProvider::Claude],
                    ..AiSettings::default()
                },
                ..AppSettings::default()
            }
        );
    }

    #[test]
    fn quiet_hours_within_a_day_and_overnight() {
        let day = QuietHours {
            on: true,
            start: 9 * 60,
            end: 17 * 60,
        };
        assert!(!day.covers(9 * 60 - 1));
        assert!(day.covers(9 * 60));
        assert!(day.covers(16 * 60 + 59));
        assert!(!day.covers(17 * 60));
        let night = QuietHours::default();
        assert!(!night.covers(23 * 60), "off until switched on");
        let night = QuietHours { on: true, ..night };
        assert!(night.covers(23 * 60));
        assert!(night.covers(0));
        assert!(night.covers(6 * 60 + 59));
        assert!(!night.covers(7 * 60));
        assert!(!night.covers(12 * 60));
        let empty = QuietHours {
            on: true,
            start: 600,
            end: 600,
        };
        assert!(!empty.covers(600));
    }

    #[test]
    fn dock_badge_saved_under_its_old_name_still_loads() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn();
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('app', '{\"dockBadge\":\"allUnread\"}')",
            [],
        )
        .unwrap();
        assert_eq!(load(&conn).unwrap().dock_badge, DockBadge::Unread);
    }
}
