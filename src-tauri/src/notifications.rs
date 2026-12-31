//! New-mail notifications. On macOS they go through the system's own
//! notification center (`UNUserNotificationCenter`) rather than the
//! notification plugin, because only that tells the app when one is clicked:
//! the click then opens its conversation (`NotificationOpenedEvent`).
//! On Linux they go to the freedesktop notification service directly, over
//! one D-Bus connection, for the same reason: the plugin doesn't pass a
//! click on there either. On Windows they go to its toasts directly: the
//! plugin forgets a toast once it leaves the screen, and one kept in the
//! notification center would have buttons that do nothing. When the Mac
//! app isn't running from an app bundle (macOS refuses the notification
//! center then), the plugin shows them.
//!
//! One about a conversation has buttons (`Button`): Archive and Mark as
//! read work without opening the window, and Reply opens it.

use std::sync::Mutex;

use mail_core::db::Db;
use mail_core::mail::notify::{About, Notice};
use mail_core::mail::notify_actions::{apply, failed_notice, Button, Done, GONE};
use mail_core::model::ThreadId;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::events::MailChangedEvent;
use crate::state::AppState;

/// A new-mail notification was clicked, or its Reply button; take it with
/// `notification_opened_take`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct NotificationOpenedEvent;

/// What a pressed notification asks the window to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationOpened {
    pub thread_id: ThreadId,
    /// Its Reply button: with a reply started.
    pub reply: bool,
    /// Higher for a later press.
    pub order: u32,
}

/// The latest notification pressed that the window hasn't taken yet. It
/// waits here, as one can start the app (macOS), before the window listens.
#[derive(Default)]
pub struct Opened(Mutex<Waiting>);

#[derive(Default)]
struct Waiting {
    /// How many were pressed so far.
    presses: u32,
    latest: Option<(About, bool)>,
}

impl Opened {
    fn press(&self, about: About, reply: bool) {
        let mut waiting = self.0.lock().unwrap();
        waiting.presses += 1;
        waiting.latest = Some((about, reply));
    }

    /// The conversation to show; none once taken, or when the cache doesn't
    /// have it. Then Reply says why nothing opened (the notice).
    fn take(&self, db: &Db) -> mail_core::Result<(Option<NotificationOpened>, Option<Notice>)> {
        let (order, pressed) = {
            let mut waiting = self.0.lock().unwrap();
            (waiting.presses, waiting.latest.take())
        };
        let Some((about, reply)) = pressed else {
            return Ok((None, None));
        };
        let Some((_, thread_id)) = about.find(&db.conn())? else {
            let notice = reply.then(|| failed_notice(None, Button::Reply, GONE));
            return Ok((None, notice));
        };
        let opened = NotificationOpened {
            thread_id,
            reply,
            order,
        };
        Ok((Some(opened), None))
    }
}

/// What the window shows for the notification pressed last, if it hasn't
/// taken it yet.
pub fn take_opened(app: &AppHandle, db: &Db) -> mail_core::Result<Option<NotificationOpened>> {
    let (opened, notice) = app.state::<Opened>().take(db)?;
    if let Some(notice) = notice {
        show(app, vec![notice]);
    }
    Ok(opened)
}

/// A notification was clicked (`button` is `None`) or one of its buttons
/// pressed. `show_window` brings the app forward, for those that need it.
/// The summary of several emails (no `about`) only does that.
fn pressed(
    app: &AppHandle,
    about: Option<About>,
    button: Option<Button>,
    show_window: impl FnOnce(),
) {
    match (button, about) {
        (Some(button @ (Button::Archive | Button::MarkRead)), Some(about)) => {
            act(app, about, button)
        }
        (button, about) => {
            show_window();
            if let Some(about) = about {
                let reply = button == Some(Button::Reply);
                app.state::<Opened>().press(about, reply);
                let _ = NotificationOpenedEvent.emit(app);
            }
        }
    }
}

/// Archives a conversation or marks it read. The window can be closed, so
/// one that fails says so in a notification of its own.
fn act(app: &AppHandle, about: About, button: Button) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let done = match app.try_state::<AppState>() {
            Some(state) => apply(&state.db, |a| state.gmail_for(a), about, button).await,
            None => Done {
                account: None,
                failure: Some(failed_notice(
                    None,
                    button,
                    "The app couldn’t open its mail.",
                )),
            },
        };
        if let Some(account) = done.account {
            // After a failure too: the lists may have shown the change.
            let _ = MailChangedEvent::mail(account).emit(&app);
        }
        if let Some(notice) = done.failure {
            show(&app, vec![notice]);
        }
    });
}

/// Each notification's identifier carries its conversation, so a click
/// can find it again: `mail:<n>:<the account's Google ID>:<Gmail's thread ID>`, or
/// `mail:<n>` for the summary. macOS only: Linux numbers them itself, and
/// a toast on Windows keeps its own handler. (Up to 0.6 they were
/// `thread:<n>:<row>`; one of those left on screen only opens the app.)
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn identifier(seq: u64, about: Option<&About>) -> String {
    match about {
        Some(a) => format!("mail:{seq}:{}:{}", a.google_sub, a.gmail_thread_id),
        None => format!("mail:{seq}"),
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn about_of(identifier: &str) -> Option<About> {
    let (_, about) = identifier.strip_prefix("mail:")?.split_once(':')?;
    // From the end: a demo account's ID has a colon of its own.
    let (google_sub, gmail_thread_id) = about.rsplit_once(':')?;
    Some(About {
        google_sub: google_sub.to_string(),
        gmail_thread_id: gmail_thread_id.to_string(),
    })
}

/// A made-up conversation.
#[cfg(test)]
fn about(n: i64) -> About {
    About {
        google_sub: "sam".into(),
        gmail_thread_id: format!("g{n}"),
    }
}

/// Sets up click handling and asks macOS for permission (it asks the
/// person once). Call at startup.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::install(app);
    #[cfg(target_os = "linux")]
    linux::install(app);
    #[cfg(windows)]
    toasts::install(app);
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    let _ = app;
}

/// Removes the notifications already delivered (and any waiting): they can
/// hold senders, subjects and sign-in codes. macOS and Linux only.
pub fn clear_all() {
    #[cfg(target_os = "macos")]
    if mac::available() {
        mac::clear_all();
    }
    #[cfg(target_os = "linux")]
    linux::clear_all();
}

/// Shows these notifications.
pub fn show(app: &AppHandle, notices: Vec<Notice>) {
    #[cfg(target_os = "macos")]
    if mac::available() {
        for n in notices {
            mac::show(&n);
        }
        return;
    }
    #[cfg(target_os = "linux")]
    for n in notices {
        linux::show(app, n);
    }
    #[cfg(windows)]
    toasts::show(app, notices);
    #[cfg(not(any(target_os = "linux", windows)))]
    {
        use tauri_plugin_notification::NotificationExt;
        for n in notices {
            let _ = app
                .notification()
                .builder()
                .title(n.title)
                .body(n.body)
                .show();
        }
    }
}

/// Windows' toasts. Pressing one works while the app runs, also once the
/// toast has moved to the notification center (which takes `install`).
#[cfg(windows)]
mod toasts {
    use std::ffi::c_void;

    use mail_core::mail::notify::Notice;
    use tauri::AppHandle;
    use tauri_winrt_notification::{Duration, Toast};
    use windows::core::{implement, IUnknown, Interface, Ref, Result, BOOL, GUID, PCWSTR};
    use windows::Win32::Foundation::CLASS_E_NOAGGREGATION;
    use windows::Win32::System::Com::{
        CoInitializeEx, CoRegisterClassObject, IClassFactory, IClassFactory_Impl,
        CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, REGCLS_MULTIPLEUSE,
    };
    use windows::Win32::UI::Notifications::{
        INotificationActivationCallback, INotificationActivationCallback_Impl,
        NOTIFICATION_USER_INPUT_DATA,
    };

    use super::{pressed, Button};

    /// The name Windows shows the toast under: the installed app's (its
    /// installer registers it), or PowerShell's for a build run from its
    /// `target` folder, which Windows doesn't know. As the notification
    /// plugin does.
    fn app_id(app: &AppHandle) -> String {
        let built_here = std::env::current_exe().ok().is_some_and(|exe| {
            exe.parent()
                .is_some_and(|dir| dir.ends_with("target/debug") || dir.ends_with("target/release"))
        });
        if built_here {
            Toast::POWERSHELL_APP_ID.to_string()
        } else {
            app.config().identifier.clone()
        }
    }

    /// The activator's ID: random, and only this app's.
    const ACTIVATOR: GUID = GUID::from_u128(0x1a38b1dc_7aa1_4b28_9801_bc95a9b82acc);

    /// What Windows calls when a toast is pressed. It has nothing to do:
    /// Windows then also tells the toast itself, whose own handler (`show`)
    /// knows its conversation. But without an activator, Windows drops a
    /// press on a toast in the notification center (not one on its buttons),
    /// and the toast never hears of it.
    #[implement(INotificationActivationCallback)]
    struct Activator;

    impl INotificationActivationCallback_Impl for Activator_Impl {
        fn Activate(
            &self,
            _app_id: &PCWSTR,
            _args: &PCWSTR,
            _inputs: *const NOTIFICATION_USER_INPUT_DATA,
            _count: u32,
        ) -> Result<()> {
            Ok(())
        }
    }

    /// Makes the activator when Windows asks for one.
    #[implement(IClassFactory)]
    struct Factory;

    impl IClassFactory_Impl for Factory_Impl {
        fn CreateInstance(
            &self,
            outer: Ref<IUnknown>,
            iid: *const GUID,
            object: *mut *mut c_void,
        ) -> Result<()> {
            if outer.is_some() {
                return Err(CLASS_E_NOAGGREGATION.into());
            }
            let activator: IUnknown = Activator.into();
            // SAFETY: COM passes a valid `iid` and a place for the object,
            // and `query` sets that place, to null if it fails.
            unsafe { activator.query(iid, object).ok() }
        }

        fn LockServer(&self, _lock: BOOL) -> Result<()> {
            Ok(())
        }
    }

    /// Registers the activator while the app runs. Call on the main thread,
    /// whose message loop takes Windows' calls. Best effort: without it, a
    /// press in the notification center does nothing.
    pub fn install(app: &AppHandle) {
        let id = app_id(app);
        // PowerShell's toasts aren't the app's to answer.
        if id != Toast::POWERSHELL_APP_ID {
            let _ = register(&id);
        }
    }

    fn register(id: &str) -> Result<()> {
        let factory: IClassFactory = Factory.into();
        // SAFETY: the main thread's COM is set up here, or was already, the
        // same way, for its windows; it stays up as long as the app. COM
        // keeps its own reference to the factory.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            CoRegisterClassObject(
                &ACTIVATOR,
                &factory,
                CLSCTX_LOCAL_SERVER,
                REGCLS_MULTIPLEUSE,
            )?;
        }
        // Where Windows looks up an app's activator. The uninstaller deletes
        // the key (windows/installer.nsh).
        windows_registry::CURRENT_USER
            .create(format!(r"Software\Classes\AppUserModelId\{id}"))?
            .set_string("CustomActivator", format!("{{{ACTIVATOR:?}}}"))
    }

    pub fn show(app: &AppHandle, notices: Vec<Notice>) {
        let app = app.clone();
        // Showing one waits a moment, so not on the caller's thread.
        std::thread::spawn(move || {
            let id = app_id(&app);
            for notice in notices {
                let mut toast = Toast::new(&id)
                    .title(&notice.title)
                    .text1(&notice.body)
                    .duration(Duration::Short)
                    // Silent, as the notification plugin shows them.
                    .sound(None);
                if notice.thread.is_some() {
                    for button in Button::ALL {
                        toast = toast.add_button(button.label(), button.id());
                    }
                }
                let app = app.clone();
                let toast = toast.on_activated(move |action| {
                    let button = action.as_deref().and_then(Button::from_id);
                    pressed(&app, notice.thread.clone(), button, || {
                        crate::keep_running::show_window(&app)
                    });
                    Ok(())
                });
                let _ = toast.show();
            }
        });
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::OnceLock;

    use block2::{DynBlock, RcBlock};
    use mail_core::mail::notify::Notice;
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, ClassType};
    use objc2_foundation::{NSArray, NSBundle, NSError, NSSet, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction,
        UNNotificationActionOptions, UNNotificationCategory, UNNotificationCategoryOptions,
        UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
        UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use tauri::AppHandle;

    use super::{about_of, identifier, pressed, Button};

    /// The kind of notification that has the buttons.
    const CONVERSATION: &str = "conversation";

    /// For the delegate, which macOS calls with no way to pass state.
    static APP: OnceLock<AppHandle> = OnceLock::new();
    static SEQ: AtomicU64 = AtomicU64::new(0);

    define_class!(
        // SAFETY: NSObject has no subclassing requirements, and the class
        // keeps no state of its own.
        #[unsafe(super(NSObject))]
        #[name = "AppNotificationDelegate"]
        struct Delegate;

        // SAFETY: an NSObject subclass meets NSObjectProtocol.
        unsafe impl NSObjectProtocol for Delegate {}

        // SAFETY: the two methods below have the protocol's selectors and
        // argument types, and call each completion handler once, as the
        // protocol requires.
        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            /// Show it even while the app is in front, as Mail does.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                done.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            /// Clicked, or one of its buttons pressed.
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                response: &UNNotificationResponse,
                done: &DynBlock<dyn Fn()>,
            ) {
                let id = response.notification().request().identifier().to_string();
                // A click has an identifier of Apple's, which isn't a button's.
                let button = Button::from_id(&response.actionIdentifier().to_string());
                if let Some(app) = APP.get() {
                    pressed(app, about_of(&id), button, || {
                        crate::keep_running::show_window(app)
                    });
                }
                done.call(());
            }
        }
    );

    /// macOS only allows the notification center to apps in a bundle (it
    /// throws otherwise); the dev build is wrapped in one by
    /// `scripts/dev-run.sh`, a bare `cargo run` isn't.
    pub fn available() -> bool {
        let bundle = NSBundle::mainBundle();
        bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
    }

    pub fn install(app: &AppHandle) {
        if !available() {
            return;
        }
        let _ = APP.set(app.clone());
        let center = UNUserNotificationCenter::currentNotificationCenter();
        // SAFETY: `new` on an NSObject subclass with no ivars.
        let delegate: Retained<Delegate> = unsafe { msg_send![Delegate::class(), new] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // The center holds its delegate weakly; this one lives as long as
        // the app.
        std::mem::forget(delegate);
        center.setNotificationCategories(&NSSet::from_retained_slice(&[buttons()]));
        // `Badge` is what lets the Dock show the unread count
        // (`badge.rs`): since macOS 12 the Dock ignores an app's badge
        // unless it asked for it here, and `set_badge_count` still says
        // Ok. Someone who answered an earlier request without it isn't
        // asked again; the system adds the option to what they chose.
        // Tauri runs `setup` on the main thread right before
        // `RunEvent::Ready`, so asking here is as early as it can be.
        // Once macOS answers, the count is set again, in case it was set
        // before the badge was allowed.
        let asked = RcBlock::new(|_granted: Bool, _error: *mut NSError| {
            crate::badge::resend();
        });
        center.requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert
                | UNAuthorizationOptions::Sound
                | UNAuthorizationOptions::Badge,
            &asked,
        );
    }

    /// The buttons under a conversation's notification. Those that change
    /// mail ask for the password when pressed on a locked Mac; Reply brings
    /// the app forward, which unlocks it too.
    fn buttons() -> Retained<UNNotificationCategory> {
        let actions = Button::ALL.map(|button| {
            UNNotificationAction::actionWithIdentifier_title_options(
                &NSString::from_str(button.id()),
                &NSString::from_str(button.label()),
                match button {
                    Button::Reply => UNNotificationActionOptions::Foreground,
                    _ => UNNotificationActionOptions::AuthenticationRequired,
                },
            )
        });
        UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
            &NSString::from_str(CONVERSATION),
            &NSArray::from_retained_slice(&actions),
            &NSArray::new(),
            UNNotificationCategoryOptions::empty(),
        )
    }

    pub fn clear_all() {
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.removeAllDeliveredNotifications();
        center.removeAllPendingNotificationRequests();
    }

    pub fn show(notice: &Notice) {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&notice.title));
        content.setBody(&NSString::from_str(&notice.body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        if notice.thread.is_some() {
            content.setCategoryIdentifier(&NSString::from_str(CONVERSATION));
        }
        let id = identifier(SEQ.fetch_add(1, Ordering::Relaxed), notice.thread.as_ref());
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&id),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    }
}

/// Linux's record of the notifications shown, apart from D-Bus so it is
/// tested on every system. Each is kept under the unique bus name of the
/// service that numbered it and that number: unique names are never used
/// twice, so a restarted service (which numbers afresh) can't be mistaken
/// for the old one, whatever order the bus's messages arrive in.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod linux_state {
    use std::collections::{HashMap, VecDeque};

    use mail_core::mail::notify::About;

    /// How many shown notifications are remembered. A service that never
    /// says one was closed would otherwise grow the list for as long as
    /// the app runs; the oldest posted is forgotten first.
    pub const REMEMBERED: usize = 256;

    /// A notification: the service that numbered it, and its number.
    pub type Key = (String, u32);

    #[derive(Default)]
    pub struct Shown {
        conversations: HashMap<Key, Option<About>>,
        order: VecDeque<Key>,
        /// Pushed out of the list while possibly still shown, and not yet
        /// taken back: no longer clickable, but taken back with the rest.
        stale: VecDeque<Key>,
    }

    /// A notification's body escaped for a service that reads markup in it
    /// (`body-markup`): an email's subject or text could otherwise change how
    /// the notification looks.
    pub fn escape_markup(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        for c in text.chars() {
            match c {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&#39;"),
                c => out.push(c),
            }
        }
        out
    }

    impl Shown {
        /// The service `owner` numbered a notification `id`. Returns the
        /// ones pushed out of the list to make room, which the caller closes
        /// (a notification forgotten while still shown couldn't be taken
        /// back).
        pub fn posted(&mut self, owner: &str, id: u32, thread: Option<About>) -> Vec<Key> {
            let key = (owner.to_string(), id);
            if self.conversations.insert(key.clone(), thread).is_none() {
                self.order.push_back(key);
            }
            let mut evicted = Vec::new();
            while self.order.len() > REMEMBERED {
                if let Some(oldest) = self.order.pop_front() {
                    self.conversations.remove(&oldest);
                    self.stale.push_back(oldest.clone());
                    evicted.push(oldest);
                }
            }
            while self.stale.len() > REMEMBERED {
                self.stale.pop_front();
            }
            evicted
        }

        /// A notification shown after a take-back it was queued before:
        /// listed only to be taken back (not clickable), so it pushes no
        /// shown one out of the list.
        pub fn left_over(&mut self, owner: &str, id: u32) {
            let key = (owner.to_string(), id);
            if !self.stale.contains(&key) {
                self.stale.push_back(key);
            }
            while self.stale.len() > REMEMBERED {
                self.stale.pop_front();
            }
        }

        /// The conversation of a notification, if it's the app's.
        pub fn conversation(&self, owner: &str, id: u32) -> Option<Option<About>> {
            self.conversations.get(&(owner.to_string(), id)).cloned()
        }

        pub fn closed(&mut self, owner: &str, id: u32) {
            let key = (owner.to_string(), id);
            if self.conversations.remove(&key).is_some() {
                self.order.retain(|k| k != &key);
            }
            self.stale.retain(|k| k != &key);
        }

        /// A service left the bus: its notifications went with it.
        pub fn gone(&mut self, owner: &str) {
            self.conversations.retain(|(o, _), _| o != owner);
            self.order.retain(|(o, _)| o != owner);
            self.stale.retain(|(o, _)| o != owner);
        }

        /// The clickable ones, oldest first.
        #[cfg(test)]
        pub fn keys(&self) -> Vec<Key> {
            self.order.iter().cloned().collect()
        }

        /// Everything to take back: the clickable ones and those pushed out
        /// of the list but not yet closed.
        pub fn to_take_back(&self) -> Vec<Key> {
            self.stale
                .iter()
                .chain(self.order.iter())
                .cloned()
                .collect()
        }
    }

    #[cfg(test)]
    mod tests {
        use super::super::about;
        use super::{Shown, REMEMBERED};

        #[test]
        fn a_body_is_escaped_for_a_service_that_reads_markup() {
            assert_eq!(
                super::escape_markup(r#"<b>Win</b> & "more" isn't"#),
                "&lt;b&gt;Win&lt;/b&gt; &amp; &quot;more&quot; isn&#39;t"
            );
            assert_eq!(super::escape_markup("Lunch?"), "Lunch?");
        }

        #[test]
        fn a_restarted_service_numbering_afresh_is_never_taken_for_the_old_one() {
            let mut s = Shown::default();
            s.posted(":1.10", 1, Some(about(42)));
            // The service restarts as :1.20 and numbers from 1 again, and the
            // bus's notice that :1.10 left comes after, or never.
            s.posted(":1.20", 1, Some(about(7)));
            assert_eq!(s.conversation(":1.10", 1), Some(Some(about(42))));
            assert_eq!(s.conversation(":1.20", 1), Some(Some(about(7))));
            s.gone(":1.10");
            assert_eq!(s.conversation(":1.10", 1), None);
            assert_eq!(s.conversation(":1.20", 1), Some(Some(about(7))));
            // A notice about a service the app never posted to changes nothing.
            s.gone(":1.99");
            assert_eq!(s.keys(), [(":1.20".to_string(), 1)]);
        }

        #[test]
        fn closed_ones_are_forgotten_and_the_list_has_a_limit() {
            let mut s = Shown::default();
            let mut evicted = Vec::new();
            for id in 1..=(REMEMBERED as u32 + 10) {
                evicted.extend(s.posted(":1.10", id, None));
            }
            // Those pushed out are handed back, to be closed, and stay to be
            // taken back until they are (a close the service refused).
            assert_eq!(
                evicted,
                (1..=10)
                    .map(|id| (":1.10".to_string(), id))
                    .collect::<Vec<_>>()
            );
            assert_eq!(s.conversation(":1.10", 1), None);
            assert_eq!(s.to_take_back().len(), REMEMBERED + 10);
            s.closed(":1.10", 1);
            assert_eq!(s.to_take_back().len(), REMEMBERED + 9);
            assert_eq!(s.keys().len(), REMEMBERED);
            assert_eq!(s.keys()[0], (":1.10".to_string(), 11));
            s.closed(":1.10", 11);
            assert_eq!(s.conversation(":1.10", 11), None);
            assert_eq!(s.keys().len(), REMEMBERED - 1);
        }

        /// Review: a notification shown after a take-back it was queued
        /// before is only taken back, so it never pushes a shown one out.
        #[test]
        fn a_left_over_one_is_only_taken_back() {
            let mut s = Shown::default();
            for id in 1..=REMEMBERED as u32 {
                assert!(s.posted(":1.10", id, None).is_empty());
            }
            s.left_over(":1.20", 7);
            s.left_over(":1.20", 7);
            assert_eq!(s.keys().len(), REMEMBERED);
            assert_eq!(s.keys()[0], (":1.10".to_string(), 1));
            assert_eq!(s.conversation(":1.20", 7), None);
            assert_eq!(s.to_take_back().len(), REMEMBERED + 1);
            s.closed(":1.20", 7);
            assert_eq!(s.to_take_back().len(), REMEMBERED);
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};

    use mail_core::mail::notify::{About, Notice};
    use tauri::{AppHandle, Manager};
    use zbus::blocking::{Connection, MessageIterator};
    use zbus::message::Type;
    use zbus::zvariant::Value;
    use zbus::{MatchRule, Message};

    use super::linux_state::{Key, Shown};
    use super::{pressed, Button};

    const NAME: &str = "org.freedesktop.Notifications";
    const PATH: &str = "/org/freedesktop/Notifications";

    /// How long taking them all back may hold up its caller (Delete all
    /// data). What isn't done by then is still done, by the worker, once
    /// the service answers.
    pub const CLEAR_DEADLINE: Duration = Duration::from_secs(10);

    /// How many posts may wait while the service is slow to answer; more
    /// are dropped rather than piling up.
    const QUEUED: usize = 32;

    /// How often the worker looks for a take-back while no post is waiting.
    const TICK: Duration = Duration::from_millis(50);

    /// How long the worker waits for one answer before going on without
    /// it. The call stays open, and its answer is still used when it comes.
    const CALL_LIMIT: Duration = Duration::from_secs(5);

    /// The bus itself, which says who holds the service's name.
    const BUS: &str = "org.freedesktop.DBus";

    /// How many activation tokens are kept for clicks still to come: a
    /// service sends one only for a click, so more means some never came.
    const TOKENS_KEPT: usize = 16;

    /// A notification to post, with the take-back round it was queued in:
    /// one queued before a take-back is never shown.
    #[derive(Clone)]
    struct Post {
        notice: Notice,
        round: u64,
    }

    /// Take-backs asked for (`asked`) and done (`done`, with a condition
    /// to wait on). Kept apart from the post queue, so a full queue can't
    /// keep a take-back from being asked for.
    #[derive(Default)]
    struct Rounds {
        asked: AtomicU64,
        done: Mutex<u64>,
        changed: Condvar,
    }

    /// The app's one connection to the notification service. Every call
    /// goes through one worker, in order, so a service that is slow to
    /// answer never holds up the app. The worker waits `CALL_LIMIT` at most
    /// for an answer; a service that hasn't answered yet gets no other call
    /// until it does, so one that never answers holds up only itself, and
    /// one that takes the name from it is used at once. An answer that
    /// comes late is still recorded, and its notification taken back if a
    /// take-back was asked for meanwhile. One connection for everything, as
    /// a service may take a close only from the connection that posted the
    /// notification (GNOME checks).
    pub struct Service {
        connection: Connection,
        /// The worker's and listeners' list, kept here for the tests.
        #[cfg_attr(not(test), allow(dead_code))]
        shown: Arc<Mutex<Shown>>,
        posts: SyncSender<Post>,
        rounds: Arc<Rounds>,
        alive: Arc<AtomicBool>,
    }

    impl Service {
        /// Starts listening on `connection`: `on_click` gets the
        /// conversation of a notification of this app's that was clicked
        /// (the "default" action, which GNOME, KDE and most others send for
        /// a click on it), the button if one was pressed instead, and the
        /// activation token the service sent with it, if any: on Wayland a
        /// window comes forward only with one.
        pub fn connect(
            connection: Connection,
            on_click: impl Fn(Option<About>, Option<Button>, Option<String>) + Send + 'static,
        ) -> zbus::Result<Service> {
            Self::start(connection, on_click, None, CALL_LIMIT)
        }

        /// As `connect`, waiting `limit` at most for each answer.
        #[cfg(test)]
        pub(crate) fn connect_within(
            connection: Connection,
            on_click: impl Fn(Option<About>, Option<Button>, Option<String>) + Send + 'static,
            limit: Duration,
        ) -> zbus::Result<Service> {
            Self::start(connection, on_click, None, limit)
        }

        /// As `connect`, with `hold` called before each Notify, after the
        /// service has been asked who it is: a test holds the post there
        /// while the service changes hands.
        #[cfg(test)]
        pub(crate) fn connect_holding(
            connection: Connection,
            on_click: impl Fn(Option<About>, Option<Button>, Option<String>) + Send + 'static,
            hold: Hold,
        ) -> zbus::Result<Service> {
            Self::start(connection, on_click, Some(hold), CALL_LIMIT)
        }

        fn start(
            connection: Connection,
            on_click: impl Fn(Option<About>, Option<Button>, Option<String>) + Send + 'static,
            hold: Option<Hold>,
            limit: Duration,
        ) -> zbus::Result<Service> {
            let signals = MessageIterator::for_match_rule(
                MatchRule::builder()
                    .msg_type(Type::Signal)
                    .interface(NAME)?
                    .path(PATH)?
                    .build(),
                &connection,
                None,
            )?;
            // A connection leaving the bus: its unique name loses its owner.
            // A service that only hands the well-known name on keeps its
            // connection, and its notifications can still be clicked and
            // taken back, so that alone changes nothing.
            let departures = MessageIterator::for_match_rule(
                MatchRule::builder()
                    .msg_type(Type::Signal)
                    .sender("org.freedesktop.DBus")?
                    .interface("org.freedesktop.DBus")?
                    .member("NameOwnerChanged")?
                    .arg(2, "")?
                    .build(),
                &connection,
                None,
            )?;
            let shown = Arc::new(Mutex::new(Shown::default()));
            let alive = Arc::new(AtomicBool::new(true));
            let rounds = Arc::new(Rounds::default());

            // Clicks and closes, in the order the service sent them, matched
            // by the sender's unique name and the notification's number.
            let listening = Arc::clone(&shown);
            let living = Arc::clone(&alive);
            std::thread::spawn(move || {
                // Activation tokens for the app's own notifications, by
                // sender and number: the service sends one before the
                // `ActionInvoked` it goes with (not always right before).
                // Kept until that notification is clicked or closed, and a
                // few at most.
                let mut tokens: HashMap<(String, u32), String> = HashMap::new();
                for message in signals {
                    let Ok(message) = message else { break };
                    let header = message.header();
                    let Some(sender) = header.sender().map(|s| s.to_string()) else {
                        continue;
                    };
                    match header.member().map(|m| m.as_str()) {
                        Some("ActionInvoked") => {
                            let Ok((id, action)) = message.body().deserialize::<(u32, String)>()
                            else {
                                continue;
                            };
                            let token = tokens.remove(&(sender.clone(), id));
                            let thread = listening.lock().unwrap().conversation(&sender, id);
                            let button = Button::from_id(&action);
                            if let Some(thread) = thread {
                                if action == "default" || (button.is_some() && thread.is_some()) {
                                    on_click(thread, button, token);
                                }
                            }
                        }
                        Some("ActivationToken") => {
                            if let Ok((id, value)) = message.body().deserialize::<(u32, String)>() {
                                let ours = listening
                                    .lock()
                                    .unwrap()
                                    .conversation(&sender, id)
                                    .is_some();
                                if ours {
                                    if tokens.len() >= TOKENS_KEPT {
                                        tokens.clear();
                                    }
                                    tokens.insert((sender, id), value);
                                }
                            }
                        }
                        Some("NotificationClosed") => {
                            if let Ok((id, _reason)) = message.body().deserialize::<(u32, u32)>() {
                                tokens.remove(&(sender.clone(), id));
                                listening.lock().unwrap().closed(&sender, id);
                            }
                        }
                        _ => {}
                    }
                }
                living.store(false, Ordering::Release);
            });

            let listening = Arc::clone(&shown);
            let living = Arc::clone(&alive);
            std::thread::spawn(move || {
                for message in departures {
                    let Ok(message) = message else { break };
                    if let Ok((name, _old, _new)) =
                        message.body().deserialize::<(String, String, String)>()
                    {
                        if name.starts_with(':') {
                            listening.lock().unwrap().gone(&name);
                        }
                    }
                }
                living.store(false, Ordering::Release);
            });

            let (posts, queue) = mpsc::sync_channel(QUEUED);
            let worker = Worker {
                connection: connection.clone(),
                shown: Arc::clone(&shown),
                rounds: Arc::clone(&rounds),
                alive: Arc::clone(&alive),
                hold,
                limit,
                late: RefCell::new(Vec::new()),
                owed: RefCell::new(Vec::new()),
            };
            std::thread::spawn(move || worker.run(queue));

            Ok(Service {
                connection,
                shown,
                posts,
                rounds,
                alive,
            })
        }

        pub fn alive(&self) -> bool {
            self.alive.load(Ordering::Acquire)
        }

        /// Closes the connection: the listeners and the worker end, and the
        /// next notification connects again.
        pub fn retire(&self) {
            self.alive.store(false, Ordering::Release);
            let _ = self.connection.clone().close();
        }

        /// Queues one to be shown. Never waits on the service.
        pub fn post(&self, notice: Notice) {
            let round = self.rounds.asked.load(Ordering::Acquire);
            let _ = self.posts.try_send(Post { notice, round });
        }

        /// Takes back every notification shown, and any queued or still
        /// being posted, waiting at most `deadline`; the worker does the
        /// rest when the service answers. Asked for apart from the post
        /// queue, so it is never lost to a full one.
        pub fn clear_all(&self, deadline: Duration) {
            let round = self.ask_take_back();
            self.wait_taken_back(round, deadline);
        }

        /// Asks for a take-back without waiting: its round.
        pub fn ask_take_back(&self) -> u64 {
            self.rounds.asked.fetch_add(1, Ordering::AcqRel) + 1
        }

        /// Waits at most `deadline` for take-back `round` (at once when the
        /// worker has ended).
        pub fn wait_taken_back(&self, round: u64, deadline: Duration) {
            let started = Instant::now();
            let mut done = self.rounds.done.lock().unwrap();
            while *done < round {
                let left = deadline.saturating_sub(started.elapsed());
                if left.is_zero() {
                    return;
                }
                done = self.rounds.changed.wait_timeout(done, left).unwrap().0;
            }
        }

        #[cfg(test)]
        pub fn shown_keys(&self) -> Vec<(String, u32)> {
            let mut keys = self.shown.lock().unwrap().keys();
            keys.sort();
            keys
        }

        #[cfg(test)]
        pub fn shown(&self) -> Vec<u32> {
            self.shown_keys().into_iter().map(|k| k.1).collect()
        }
    }

    /// Whether a call's error is the bus itself saying the destination
    /// isn't on it (any more): then nothing was delivered, so it can be sent
    /// again elsewhere. The same error from the service is its own answer,
    /// after it may have shown the notification, so it's never resent
    /// (eleventh review).
    pub fn bus_says_gone(sender: Option<&str>, error: &str) -> bool {
        sender == Some("org.freedesktop.DBus")
            && matches!(
                error,
                "org.freedesktop.DBus.Error.ServiceUnknown"
                    | "org.freedesktop.DBus.Error.NameHasNoOwner"
            )
    }

    /// The service and number a Notify's answer gives.
    fn numbered(reply: &zbus::Result<Message>) -> Option<Key> {
        let reply = reply.as_ref().ok()?;
        let owner = reply.header().sender()?.to_string();
        let id = reply.body().deserialize::<u32>().ok()?;
        Some((owner, id))
    }

    /// The error for a call whose thread ended without an answer.
    fn no_answer() -> zbus::Error {
        zbus::Error::Failure("the call ended without an answer".into())
    }

    /// Called by the worker before each Notify (tests only).
    type Hold = Box<dyn Fn() + Send>;

    /// One call, made on a thread of its own so the worker can stop
    /// waiting for it.
    type Call = Box<dyn FnOnce(&Connection) -> zbus::Result<Message> + Send>;

    /// What a call's answer is for, when it comes late.
    enum Then {
        /// Nothing to record (who holds the name, what the service reads).
        Nothing,
        /// A post sent to `to`, on attempt `attempt`.
        Shown {
            post: Post,
            to: String,
            attempt: u32,
        },
        /// A notification being taken back.
        Closed { owner: String, id: u32 },
    }

    /// A call the worker stopped waiting for, still open.
    struct Pending {
        /// Who it went to: no other call goes there until it's answered.
        to: String,
        answer: Receiver<zbus::Result<Message>>,
        then: Then,
    }

    enum Answer {
        Now(zbus::Result<Message>),
        /// Not answered within the limit; kept in `late`.
        Late,
        /// Not sent: the destination hasn't answered an earlier call.
        Busy,
    }

    /// Who to post to, asked before each post.
    enum Asked {
        To(String, bool),
        /// The service hasn't answered (this or an earlier call).
        Busy,
        /// The connection is gone.
        Gone,
    }

    /// The thread that makes every call, one at a time.
    struct Worker {
        connection: Connection,
        shown: Arc<Mutex<Shown>>,
        rounds: Arc<Rounds>,
        alive: Arc<AtomicBool>,
        hold: Option<Hold>,
        /// How long to wait for one answer.
        limit: Duration,
        /// Calls not answered within `limit`.
        late: RefCell<Vec<Pending>>,
        /// Notifications a take-back skipped because their service hadn't
        /// answered an earlier call: closed once it has.
        owed: RefCell<Vec<Key>>,
    }

    impl Worker {
        fn run(self, queue: Receiver<Post>) {
            while self.alive.load(Ordering::Acquire) {
                self.settle();
                self.take_back_if_asked();
                match queue.recv_timeout(TICK) {
                    Ok(post) => {
                        // A take-back asked for while waiting is done first,
                        // so it can't close a post queued after it (seventh
                        // review); then a post queued before it is dropped.
                        self.take_back_if_asked();
                        if post.round < self.rounds.asked.load(Ordering::Acquire) {
                            continue;
                        }
                        self.post(&post);
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
            // Ended (the connection is gone): no take-back will be done, so
            // anyone waiting for one, or asking later, returns at once.
            *self.rounds.done.lock().unwrap() = u64::MAX;
            self.rounds.changed.notify_all();
        }

        /// Whether a call to `to` is still open.
        fn waiting_on(&self, to: &str) -> bool {
            self.late.borrow().iter().any(|p| p.to == to)
        }

        /// Makes a call to `to` and waits `limit` at most for its answer;
        /// `then` says what the answer is for if it comes later. Nothing is
        /// sent while an earlier call to `to` is open, so a service that
        /// never answers holds one call of the app's, not one per post.
        fn call(&self, to: &str, then: Then, call: Call) -> Answer {
            if self.waiting_on(to) {
                return Answer::Busy;
            }
            let (answered, answer) = mpsc::channel();
            let connection = self.connection.clone();
            std::thread::spawn(move || {
                let _ = answered.send(call(&connection));
            });
            match answer.recv_timeout(self.limit) {
                Ok(reply) => Answer::Now(reply),
                Err(RecvTimeoutError::Timeout) => {
                    self.late.borrow_mut().push(Pending {
                        to: to.to_string(),
                        answer,
                        then,
                    });
                    Answer::Late
                }
                // The call's thread ended without an answer.
                Err(RecvTimeoutError::Disconnected) => Answer::Now(Err(no_answer())),
            }
        }

        /// Uses the answers that came late, then takes back what a
        /// take-back skipped for a service that has answered since.
        fn settle(&self) {
            if self.late.borrow().is_empty() && self.owed.borrow().is_empty() {
                return;
            }
            let pending = std::mem::take(&mut *self.late.borrow_mut());
            let mut answered = Vec::new();
            for p in pending {
                match p.answer.try_recv() {
                    Ok(reply) => answered.push((reply, p.then)),
                    Err(mpsc::TryRecvError::Empty) => self.late.borrow_mut().push(p),
                    Err(mpsc::TryRecvError::Disconnected) => {
                        answered.push((Err(no_answer()), p.then))
                    }
                }
            }
            for (reply, then) in answered {
                match then {
                    Then::Nothing => {
                        if let Err(e) = reply {
                            self.lost(&e);
                        }
                    }
                    Then::Shown { post, to, attempt } => {
                        if self.resend(&to, attempt, &reply) {
                            // As in `post`: the bus says the service left
                            // before the post reached it, so it goes to the
                            // name's new owner, unless a take-back came since.
                            self.post_from(&post, attempt + 1);
                        } else {
                            self.shown_by(reply, &post);
                        }
                    }
                    Then::Closed { owner, id } => {
                        self.closed(&owner, id, reply);
                    }
                }
            }
            let owed = std::mem::take(&mut *self.owed.borrow_mut());
            let listed = self.shown.lock().unwrap().to_take_back();
            for (owner, id) in owed {
                if listed.contains(&(owner.clone(), id)) && !self.close(&owner, id) {
                    return;
                }
            }
        }

        /// A call error other than the service's own answer means the
        /// connection is gone: close it, so everything on it ends.
        fn lost(&self, e: &zbus::Error) -> bool {
            if matches!(e, zbus::Error::MethodError(..)) {
                return false;
            }
            self.alive.store(false, Ordering::Release);
            let _ = self.connection.clone().close();
            true
        }

        /// Which connection holds the service's name now, and whether it
        /// reads markup in a body (`body-markup`), asked before each post:
        /// the name can pass to another service while the app's connection
        /// lives on, and the post then goes to the connection that answered,
        /// so its body is written for the service that shows it. Without an
        /// answer the body is escaped (a plain service then shows `&amp;`,
        /// which is better than markup read from an email) and goes to the
        /// holder asked. The bus is asked first who holds the name, and the
        /// question goes to that holder, so a service that hasn't answered
        /// an earlier call isn't asked again; with no holder (or no answer
        /// from the bus in time), it goes to the name, which can start a
        /// service.
        fn service(&self) -> Asked {
            let holder = self.call(
                BUS,
                Then::Nothing,
                Box::new(|c| {
                    c.call_method(
                        Some(BUS),
                        "/org/freedesktop/DBus",
                        Some(BUS),
                        "GetNameOwner",
                        &(NAME,),
                    )
                }),
            );
            let holder = match holder {
                Answer::Now(Ok(reply)) => reply
                    .body()
                    .deserialize::<String>()
                    .unwrap_or_else(|_| NAME.to_string()),
                Answer::Now(Err(e)) if self.lost(&e) => return Asked::Gone,
                // No holder (the name can start a service), or the bus is
                // slow to say: asked through the name.
                Answer::Now(Err(_)) | Answer::Late | Answer::Busy => NAME.to_string(),
            };
            // Asked of the holder itself, so the call is counted against the
            // service that gets it.
            let to = holder.clone();
            let caps = self.call(
                &holder,
                Then::Nothing,
                Box::new(move |c| {
                    c.call_method(Some(to.as_str()), PATH, Some(NAME), "GetCapabilities", &())
                }),
            );
            match caps {
                Answer::Now(Ok(reply)) => {
                    let owner = reply.header().sender().map(|s| s.to_string());
                    let caps = reply.body().deserialize::<Vec<String>>().ok();
                    match (owner, caps) {
                        (Some(owner), Some(caps)) => {
                            Asked::To(owner, caps.iter().any(|c| c == "body-markup"))
                        }
                        _ => Asked::To(holder, true),
                    }
                }
                Answer::Now(Err(e)) if self.lost(&e) => Asked::Gone,
                // Refused: posted to the same holder, with the body escaped,
                // so its open call (if it hangs) is counted against it alone.
                Answer::Now(Err(_)) => Asked::To(holder, true),
                Answer::Late | Answer::Busy => Asked::Busy,
            }
        }

        fn post(&self, post: &Post) {
            self.post_from(post, 0);
        }

        /// Posts from attempt `first`. Twice at most in all: the connection
        /// that answered can leave the bus before the post reaches it (a
        /// restart), and the bus then says so; the name is asked again for
        /// its new owner (tenth review). Also when that answer comes late.
        fn post_from(&self, post: &Post, first: u32) {
            let notice = &post.notice;
            for attempt in first..2 {
                // A take-back asked for before or while the service is asked
                // drops this post: it was queued before it (tenth and
                // eleventh reviews). Checked before asking too, so a resend
                // never holds up a take-back behind a slow answer.
                let stale = || post.round < self.rounds.asked.load(Ordering::Acquire);
                if stale() {
                    break;
                }
                let (to, markup) = match self.service() {
                    Asked::To(to, markup) => (to, markup),
                    // A service that doesn't answer won't show it either.
                    Asked::Busy => break,
                    Asked::Gone => return,
                };
                if stale() {
                    break;
                }
                let body = if markup {
                    super::linux_state::escape_markup(&notice.body)
                } else {
                    notice.body.clone()
                };
                if let Some(hold) = &self.hold {
                    hold();
                }
                let title = notice.title.clone();
                // Pairs of an action's name and its label. A service that
                // shows no buttons ignores them.
                let mut actions = vec!["default", "Open"];
                if notice.thread.is_some() {
                    actions.extend(Button::ALL.iter().flat_map(|b| [b.id(), b.label()]));
                }
                let dest = to.clone();
                let reply = self.call(
                    &to,
                    Then::Shown {
                        post: post.clone(),
                        to: to.clone(),
                        attempt,
                    },
                    Box::new(move |c| {
                        let mut hints: HashMap<&str, Value> = HashMap::new();
                        hints.insert("desktop-entry", Value::from(mail_core::brand::NAME));
                        c.call_method(
                            Some(dest.as_str()),
                            PATH,
                            Some(NAME),
                            "Notify",
                            &(
                                mail_core::brand::NAME,
                                0u32,
                                mail_core::brand::SHORT_NAME,
                                title.as_str(),
                                body.as_str(),
                                actions,
                                hints,
                                -1i32,
                            ),
                        )
                    }),
                );
                match reply {
                    Answer::Now(reply) if self.resend(&to, attempt, &reply) => {}
                    Answer::Now(reply) => {
                        self.shown_by(reply, post);
                        break;
                    }
                    Answer::Late | Answer::Busy => break,
                }
            }
            // A take-back asked for while this one was being posted closes
            // it too (and the rest) right away.
            self.take_back_if_asked();
        }

        /// Whether a Notify's answer is the bus saying the connection it went
        /// to has left, so it can go once more to the name's new owner.
        fn resend(&self, to: &str, attempt: u32, reply: &zbus::Result<Message>) -> bool {
            match reply {
                Err(zbus::Error::MethodError(name, _, reply)) => {
                    attempt == 0
                        && to != NAME
                        && bus_says_gone(reply.header().sender().map(|s| s.as_str()), name.as_str())
                }
                _ => false,
            }
        }

        /// Records the notification a Notify's answer numbered, and closes
        /// any pushed out of the list to make room. One shown after a
        /// take-back it was queued before (its answer came after the
        /// take-back was asked for) is taken back at once, and listed only
        /// for that, so it pushes no other out.
        fn shown_by(&self, reply: zbus::Result<Message>, post: &Post) {
            if let Err(e) = &reply {
                self.lost(e);
                return;
            }
            let Some((owner, id)) = numbered(&reply) else {
                return;
            };
            let asked = self.rounds.asked.load(Ordering::Acquire);
            if post.round < asked {
                self.shown.lock().unwrap().left_over(&owner, id);
                // Closed here only when that take-back has run; otherwise it
                // takes this one back with the rest, once.
                if *self.rounds.done.lock().unwrap() >= asked {
                    self.close(&owner, id);
                }
                return;
            }
            let evicted = self
                .shown
                .lock()
                .unwrap()
                .posted(&owner, id, post.notice.thread.clone());
            for (owner, id) in evicted {
                self.close(&owner, id);
            }
        }

        /// Takes back every notification shown when a take-back was asked
        /// for since the last, then says it's done.
        fn take_back_if_asked(&self) {
            let asked = self.rounds.asked.load(Ordering::Acquire);
            if *self.rounds.done.lock().unwrap() >= asked {
                return;
            }
            self.clear_all();
            *self.rounds.done.lock().unwrap() = asked;
            self.rounds.changed.notify_all();
        }

        /// Takes one notification back from the service that numbered it.
        /// False when the connection is gone. One the service refused stays
        /// listed for the next try; one whose service is gone is forgotten.
        /// One whose service hasn't answered an earlier call is closed once
        /// it has.
        fn close(&self, owner: &str, id: u32) -> bool {
            let to = owner.to_string();
            let closed = self.call(
                owner,
                Then::Closed {
                    owner: owner.to_string(),
                    id,
                },
                Box::new(move |c| {
                    c.call_method(
                        Some(to.as_str()),
                        PATH,
                        Some(NAME),
                        "CloseNotification",
                        &(id,),
                    )
                }),
            );
            match closed {
                Answer::Now(reply) => self.closed(owner, id, reply),
                Answer::Late => true,
                Answer::Busy => {
                    let key = (owner.to_string(), id);
                    let mut owed = self.owed.borrow_mut();
                    if !owed.contains(&key) {
                        owed.push(key);
                    }
                    true
                }
            }
        }

        /// Records a CloseNotification's answer. False when the connection
        /// is gone.
        fn closed(&self, owner: &str, id: u32, reply: zbus::Result<Message>) -> bool {
            match reply {
                Ok(_) => self.shown.lock().unwrap().closed(owner, id),
                // Only the bus saying the service has left means its
                // notifications went with it; the same error from the
                // service is a refusal, kept for the next try.
                Err(zbus::Error::MethodError(name, _, reply))
                    if bus_says_gone(
                        reply.header().sender().map(|s| s.as_str()),
                        name.as_str(),
                    ) =>
                {
                    self.shown.lock().unwrap().gone(owner);
                }
                Err(e) => return !self.lost(&e),
            }
            true
        }

        /// Takes back every notification shown, and any pushed out of the
        /// list that a service refused to close before.
        fn clear_all(&self) {
            let keys = self.shown.lock().unwrap().to_take_back();
            for (owner, id) in keys {
                if !self.close(&owner, id) {
                    return;
                }
            }
        }
    }

    /// The service in use; empty before the first notification, after a
    /// session bus that couldn't be reached, or once the connection died.
    static SERVICE: Mutex<Option<Arc<Service>>> = Mutex::new(None);

    /// Connects to the session bus and starts listening. Call at startup;
    /// `show` connects (again) itself when needed.
    pub fn install(app: &AppHandle) {
        let _ = service(app);
    }

    fn service(app: &AppHandle) -> Option<Arc<Service>> {
        {
            let mut current = SERVICE.lock().unwrap();
            if let Some(service) = current.as_ref().filter(|s| s.alive()) {
                return Some(Arc::clone(service));
            }
            if let Some(dead) = current.take() {
                dead.retire();
            }
        }
        // Connected without holding the lock, so a slow bus can't hold up
        // taking notifications back (seventh review).
        let app = app.clone();
        let connection = zbus::blocking::Connection::session().ok()?;
        let service = Arc::new(
            Service::connect(connection, move |thread, button, token| {
                pressed(&app, thread, button, || show_window(&app, token));
            })
            .ok()?,
        );
        let mut current = SERVICE.lock().unwrap();
        if let Some(other) = current.as_ref().filter(|s| s.alive()) {
            // Another notification connected meanwhile: keep that one.
            service.retire();
            return Some(Arc::clone(other));
        }
        *current = Some(Arc::clone(&service));
        Some(service)
    }

    /// Brings the main window forward, with the activation token the service
    /// sent for the click, if any.
    fn show_window(app: &AppHandle, token: Option<String>) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            match token {
                // Activates the window with the service's token
                // (xdg-activation on Wayland), at once if it's
                // shown or as it's shown. Without a token, GNOME
                // leaves it behind the windows in front of it.
                Some(token) => {
                    let shown = window.clone();
                    let _ = window.run_on_main_thread(move || {
                        use gtk::glib::prelude::ObjectExt;
                        use gtk::prelude::{GtkWindowExt, WidgetExt};
                        if let Ok(gtk) = shown.gtk_window() {
                            gtk.set_startup_id(&token);
                            // On X11 the ID only sets the window's
                            // user time, so it's raised as well;
                            // on Wayland a second request would
                            // be refused (GNOME then says the app
                            // is ready).
                            if gtk.display().type_().name() == "GdkX11Display" {
                                gtk.present();
                            }
                        }
                    });
                }
                None => {
                    let _ = window.set_focus();
                }
            }
        }
    }

    pub fn show(app: &AppHandle, notice: Notice) {
        if let Some(service) = service(app) {
            service.post(notice);
        }
    }

    pub fn clear_all() {
        let service = SERVICE.lock().unwrap().clone();
        if let Some(service) = service {
            service.clear_all(CLEAR_DEADLINE);
        }
    }
}

/// The Linux notifications against a fake notification service on a
/// private bus, which (like GNOME) takes a close only from the connection
/// that posted the notification. Needs `dbus-daemon`; skipped with a note
/// without it, except in CI.
#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use std::collections::{HashMap, HashSet};
    use std::io::BufRead;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::{Duration, Instant};

    use mail_core::mail::notify::{About, Notice};
    use zbus::blocking::{connection, Connection};
    use zbus::message::Header;
    use zbus::zvariant::OwnedValue;

    use super::linux::Service;
    use super::{about, Button};

    /// Who posted each notification still shown; which it issued and which
    /// closes it accepted; which closes to refuse; whether to stop
    /// answering (each call then takes `STALL`).
    #[derive(Default, Clone)]
    struct Fake {
        owners: Arc<Mutex<HashMap<u32, String>>>,
        /// Notify calls received, answered or not.
        asked: Arc<std::sync::atomic::AtomicUsize>,
        issued: Arc<Mutex<Vec<u32>>>,
        /// The bodies posted, as received.
        bodies: Arc<Mutex<Vec<String>>>,
        /// The actions posted, as received.
        actions: Arc<Mutex<Vec<Vec<String>>>>,
        closed: Arc<Mutex<Vec<u32>>>,
        /// Every close asked for, and whether it was refused.
        attempts: Arc<Mutex<Vec<(u32, bool)>>>,
        refuse: Arc<Mutex<HashSet<u32>>>,
        stall: Arc<AtomicBool>,
        /// Shows bodies as plain text (no `body-markup`).
        plain: Arc<AtomicBool>,
        /// GetCapabilities calls received.
        caps_asked: Arc<std::sync::atomic::AtomicUsize>,
        /// Answers GetCapabilities only after `STALL`.
        stall_caps: Arc<AtomicBool>,
        /// Fails GetCapabilities.
        no_caps: Arc<AtomicBool>,
        /// Answers the next Notify with `ServiceUnknown` itself, once (the
        /// bus's error name, from the service).
        gone_once: Arc<AtomicBool>,
        /// Answers the next CloseNotification the same way, once.
        close_gone_once: Arc<AtomicBool>,
    }

    const STALL: Duration = Duration::from_secs(2);

    impl Fake {
        fn wait(&self) {
            if self.stall.load(Ordering::Acquire) {
                std::thread::sleep(STALL);
            }
        }
    }

    #[zbus::interface(name = "org.freedesktop.Notifications")]
    impl Fake {
        #[allow(clippy::too_many_arguments)]
        fn notify(
            &self,
            #[zbus(header)] header: Header<'_>,
            _app: &str,
            _replaces: u32,
            _icon: &str,
            _summary: &str,
            body: &str,
            actions: Vec<String>,
            _hints: HashMap<String, OwnedValue>,
            _timeout: i32,
        ) -> zbus::fdo::Result<u32> {
            self.asked.fetch_add(1, Ordering::AcqRel);
            self.wait();
            if self.gone_once.swap(false, Ordering::AcqRel) {
                return Err(zbus::fdo::Error::ServiceUnknown("gone".into()));
            }
            let mut owners = self.owners.lock().unwrap();
            // Numbered from 1, as a freshly started service does.
            let id = (1..).find(|i| !owners.contains_key(i)).unwrap();
            let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
            owners.insert(id, sender);
            self.issued.lock().unwrap().push(id);
            self.bodies.lock().unwrap().push(body.to_string());
            self.actions.lock().unwrap().push(actions);
            Ok(id)
        }

        /// Reads markup in a body, as GNOME's does, unless `plain`.
        fn get_capabilities(&self) -> zbus::fdo::Result<Vec<String>> {
            self.caps_asked.fetch_add(1, Ordering::AcqRel);
            if self.stall_caps.load(Ordering::Acquire) {
                std::thread::sleep(STALL);
            }
            if self.no_caps.load(Ordering::Acquire) {
                return Err(zbus::fdo::Error::Failed("no".into()));
            }
            let caps: &[&str] = if self.plain.load(Ordering::Acquire) {
                &["body", "actions"]
            } else {
                &["body", "body-markup", "actions"]
            };
            Ok(caps.iter().map(|c| c.to_string()).collect())
        }

        fn close_notification(
            &self,
            #[zbus(header)] header: Header<'_>,
            id: u32,
        ) -> zbus::fdo::Result<()> {
            self.wait();
            let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
            let mut owners = self.owners.lock().unwrap();
            let refused =
                owners.get(&id) != Some(&sender) || self.refuse.lock().unwrap().contains(&id);
            let says_gone = !refused && self.close_gone_once.swap(false, Ordering::AcqRel);
            self.attempts
                .lock()
                .unwrap()
                .push((id, refused || says_gone));
            if says_gone {
                return Err(zbus::fdo::Error::ServiceUnknown("gone".into()));
            }
            if refused {
                return Err(zbus::fdo::Error::AccessDenied("not yours".into()));
            }
            owners.remove(&id);
            self.closed.lock().unwrap().push(id);
            Ok(())
        }
    }

    fn notice(thread: i64) -> Notice {
        Notice {
            title: "Maya Chen".into(),
            body: "Lunch?".into(),
            thread: Some(about(thread)),
        }
    }

    struct Bus {
        daemon: std::process::Child,
        address: String,
    }

    impl Drop for Bus {
        fn drop(&mut self) {
            let _ = self.daemon.kill();
            let _ = self.daemon.wait();
        }
    }

    fn bus() -> Option<Bus> {
        let Ok(mut daemon) = std::process::Command::new("dbus-daemon")
            .args(["--session", "--print-address", "--nofork"])
            .stdout(std::process::Stdio::piped())
            .spawn()
        else {
            assert!(std::env::var_os("CI").is_none(), "CI has dbus-daemon");
            eprintln!("skipped: no dbus-daemon here");
            return None;
        };
        let mut address = String::new();
        std::io::BufReader::new(daemon.stdout.take().unwrap())
            .read_line(&mut address)
            .unwrap();
        Some(Bus {
            daemon,
            address: address.trim().to_string(),
        })
    }

    fn serve(bus: &Bus, fake: &Fake) -> Connection {
        connection::Builder::address(bus.address.as_str())
            .unwrap()
            .name("org.freedesktop.Notifications")
            .unwrap()
            .serve_at("/org/freedesktop/Notifications", fake.clone())
            .unwrap()
            .build()
            .unwrap()
    }

    fn client(bus: &Bus) -> Connection {
        connection::Builder::address(bus.address.as_str())
            .unwrap()
            .build()
            .unwrap()
    }

    fn unique(c: &Connection) -> String {
        c.unique_name().unwrap().to_string()
    }

    fn emit(
        from: &Connection,
        member: &str,
        body: &(impl serde::Serialize + zbus::zvariant::DynamicType),
    ) {
        from.emit_signal(
            None::<()>,
            "/org/freedesktop/Notifications",
            "org.freedesktop.Notifications",
            member,
            body,
        )
        .unwrap();
    }

    fn eventually(what: &str, check: impl Fn() -> bool) {
        let start = Instant::now();
        while !check() {
            assert!(start.elapsed() < Duration::from_secs(15), "{what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn connect(bus: &Bus) -> (Service, mpsc::Receiver<Option<About>>) {
        let (clicked, clicks) = mpsc::channel();
        let service = Service::connect(client(bus), move |thread, _button, _token| {
            let _ = clicked.send(thread);
        })
        .unwrap();
        (service, clicks)
    }

    #[test]
    fn a_click_opens_its_conversation_even_when_the_close_follows_at_once() {
        let Some(bus) = bus() else { return };
        let server = serve(&bus, &Fake::default());
        let (service, clicks) = connect(&bus);
        service.post(notice(42));
        service.post(notice(7));
        eventually("both posted", || service.shown() == [1, 2]);

        // Another action, or a notification that isn't the app's: nothing.
        emit(&server, "ActionInvoked", &(2u32, "snooze"));
        emit(&server, "ActionInvoked", &(99u32, "default"));
        // A click, and the close a desktop sends right after it.
        emit(&server, "ActionInvoked", &(1u32, "default"));
        emit(&server, "NotificationClosed", &(1u32, 2u32));
        let first = clicks.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(first, Some(about(42)));
        assert!(clicks.recv_timeout(Duration::from_millis(300)).is_err());
        eventually("the closed one is forgotten", || service.shown() == [2]);
    }

    #[test]
    fn only_a_conversation_has_buttons_and_each_says_which_was_pressed() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let server = serve(&bus, &fake);
        let (clicked, clicks) = mpsc::channel();
        let service = Service::connect(client(&bus), move |thread, button, _token| {
            let _ = clicked.send((thread, button));
        })
        .unwrap();
        service.post(notice(42));
        service.post(Notice {
            title: "5 new messages".into(),
            body: "Inbox".into(),
            thread: None,
        });
        eventually("both posted", || service.shown() == [1, 2]);
        assert_eq!(
            *fake.actions.lock().unwrap(),
            [
                vec![
                    "default",
                    "Open",
                    "archive",
                    "Archive",
                    "markRead",
                    "Mark as read",
                    "reply",
                    "Reply"
                ],
                vec!["default", "Open"],
            ]
        );
        // A button the summary doesn't have: nothing.
        emit(&server, "ActionInvoked", &(2u32, "archive"));
        for button in Button::ALL {
            emit(&server, "ActionInvoked", &(1u32, button.id()));
            assert_eq!(
                clicks.recv_timeout(Duration::from_secs(5)).unwrap(),
                (Some(about(42)), Some(button))
            );
        }
        assert!(clicks.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn a_click_carries_the_activation_token_sent_for_it() {
        let Some(bus) = bus() else { return };
        let server = serve(&bus, &Fake::default());
        let (clicked, clicks) = mpsc::channel();
        let service = Service::connect(client(&bus), move |thread, _button, token| {
            let _ = clicked.send((thread, token));
        })
        .unwrap();
        service.post(notice(42));
        service.post(notice(7));
        eventually("both posted", || service.shown() == [1, 2]);
        let wait = Duration::from_secs(5);

        let click = |id: u32| emit(&server, "ActionInvoked", &(id, "default"));

        emit(&server, "ActivationToken", &(1u32, "token-1"));
        click(1);
        assert_eq!(
            clicks.recv_timeout(wait).unwrap(),
            (Some(about(42)), Some("token-1".to_string()))
        );
        // Used once: the next click on it has none.
        click(1);
        assert_eq!(clicks.recv_timeout(wait).unwrap(), (Some(about(42)), None));

        // Kept for its own notification, whatever comes between.
        emit(&server, "ActivationToken", &(1u32, "token-2"));
        click(2);
        assert_eq!(clicks.recv_timeout(wait).unwrap(), (Some(about(7)), None));
        emit(&server, "ActivationToken", &(2u32, "token-3"));
        click(2);
        click(1);
        assert_eq!(
            clicks.recv_timeout(wait).unwrap(),
            (Some(about(7)), Some("token-3".to_string()))
        );
        assert_eq!(
            clicks.recv_timeout(wait).unwrap(),
            (Some(about(42)), Some("token-2".to_string()))
        );

        // Not one from anyone but the service, nor for a notification
        // that isn't the app's.
        let stranger = client(&bus);
        emit(&stranger, "ActivationToken", &(2u32, "token-4"));
        emit(&server, "ActivationToken", &(99u32, "token-5"));
        click(2);
        assert_eq!(clicks.recv_timeout(wait).unwrap(), (Some(about(7)), None));

        // Dropped when its notification closes.
        emit(&server, "ActivationToken", &(1u32, "token-6"));
        emit(&server, "NotificationClosed", &(1u32, 2u32));
        eventually("the closed one is forgotten", || service.shown() == [2]);
        service.post(notice(42));
        eventually("posted again", || service.shown().len() == 2);
        let again = *service.shown().iter().find(|&&id| id != 2).unwrap();
        click(again);
        assert_eq!(clicks.recv_timeout(wait).unwrap(), (Some(about(42)), None));
    }

    #[test]
    fn a_click_from_anyone_but_the_service_is_ignored() {
        let Some(bus) = bus() else { return };
        let _server = serve(&bus, &Fake::default());
        let (service, clicks) = connect(&bus);
        service.post(notice(42));
        eventually("posted", || service.shown() == [1]);
        let stranger = client(&bus);
        emit(&stranger, "ActionInvoked", &(1u32, "default"));
        assert!(clicks.recv_timeout(Duration::from_millis(500)).is_err());
    }

    #[test]
    fn the_app_takes_back_only_its_own_and_keeps_what_was_refused() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(notice(42));
        service.post(notice(7));
        eventually("both posted", || service.shown() == [1, 2]);

        // The fake refuses a close from another connection, as GNOME does.
        let refused = client(&bus).call_method(
            Some("org.freedesktop.Notifications"),
            "/org/freedesktop/Notifications",
            Some("org.freedesktop.Notifications"),
            "CloseNotification",
            &(1u32,),
        );
        assert!(refused.is_err());
        // From the app's connection: one taken back; the one the service
        // refused stays listed for the next try.
        fake.refuse.lock().unwrap().insert(2);
        service.clear_all(Duration::from_secs(5));
        assert_eq!(service.shown(), [2]);
        fake.refuse.lock().unwrap().clear();
        service.clear_all(Duration::from_secs(5));
        assert!(service.shown().is_empty());
        assert_eq!(*fake.closed.lock().unwrap(), [1, 2]);
    }

    #[test]
    fn a_slow_service_holds_up_nothing_and_its_late_answers_are_taken_back() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        fake.stall.store(true, Ordering::Release);
        // One post is with the service, which is slow to answer.
        service.post(notice(100));
        eventually("the service has the first post", || {
            fake.asked.load(Ordering::Acquire) == 1
        });
        // Posting never waits on the service, even with the queue full.
        let started = Instant::now();
        for thread in 0..40 {
            service.post(notice(thread));
        }
        assert!(started.elapsed() < Duration::from_millis(500));
        // Taking them back waits no longer than its deadline though the
        // service is still answering the first post, and isn't lost to the
        // full queue.
        let started = Instant::now();
        service.clear_all(Duration::from_secs(1));
        assert!(started.elapsed() < Duration::from_secs(2));
        // Once it answers: the post it was busy with is shown late and then
        // taken back, and the queued ones are never shown.
        fake.stall.store(false, Ordering::Release);
        eventually("the late one is shown and taken back", || {
            *fake.issued.lock().unwrap() == [1] && *fake.closed.lock().unwrap() == [1]
        });
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(*fake.issued.lock().unwrap(), [1], "queued ones shown");
        assert_eq!(fake.asked.load(Ordering::Acquire), 1);
        assert!(service.shown().is_empty());
        assert!(service.alive());
    }

    /// A service driven by hand: it holds the name (letting another take
    /// it), and answers each call at once or holds it for the test to
    /// answer later, or never.
    struct Manual {
        connection: Connection,
        /// Holds each Notify (sent on `notifies`) instead of answering.
        hold_notify: Arc<AtomicBool>,
        /// Holds each CloseNotification (sent on `held_closes`).
        hold_close: Arc<AtomicBool>,
        /// Never answers GetCapabilities.
        hold_caps: Arc<AtomicBool>,
        /// Refuses GetCapabilities.
        fail_caps: Arc<AtomicBool>,
        caps_asked: Arc<std::sync::atomic::AtomicUsize>,
        notifies: mpsc::Receiver<zbus::Message>,
        held_closes: mpsc::Receiver<zbus::Message>,
        /// The numbers of the closes it answered.
        closes: mpsc::Receiver<u32>,
    }

    impl Manual {
        fn start(bus: &Bus) -> Manual {
            use zbus::fdo::{RequestNameFlags, RequestNameReply};
            let connection = client(bus);
            assert_eq!(
                connection
                    .request_name_with_flags(
                        "org.freedesktop.Notifications",
                        RequestNameFlags::DoNotQueue | RequestNameFlags::AllowReplacement,
                    )
                    .unwrap(),
                RequestNameReply::PrimaryOwner
            );
            let hold_notify = Arc::new(AtomicBool::new(false));
            let hold_close = Arc::new(AtomicBool::new(false));
            let hold_caps = Arc::new(AtomicBool::new(false));
            let fail_caps = Arc::new(AtomicBool::new(false));
            let caps_asked = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let (notified, notifies) = mpsc::channel();
            let (close_held, held_closes) = mpsc::channel();
            let (closed, closes) = mpsc::channel();
            let serving = connection.clone();
            let (holding_notify, holding_close, holding_caps, failing_caps, asked) = (
                Arc::clone(&hold_notify),
                Arc::clone(&hold_close),
                Arc::clone(&hold_caps),
                Arc::clone(&fail_caps),
                Arc::clone(&caps_asked),
            );
            std::thread::spawn(move || {
                let mut next = 0u32;
                for msg in zbus::blocking::MessageIterator::from(&serving) {
                    let Ok(msg) = msg else { break };
                    let header = msg.header();
                    if header.message_type() != zbus::message::Type::MethodCall {
                        continue;
                    }
                    match header.member().map(|m| m.as_str()) {
                        Some("GetCapabilities") => {
                            asked.fetch_add(1, Ordering::AcqRel);
                            if failing_caps.load(Ordering::Acquire) {
                                let _ = serving.reply_error(
                                    &header,
                                    "org.freedesktop.DBus.Error.Failed",
                                    &"no",
                                );
                            } else if !holding_caps.load(Ordering::Acquire) {
                                let _ = serving.reply(&header, &vec!["body", "actions"]);
                            }
                        }
                        Some("Notify") if holding_notify.load(Ordering::Acquire) => {
                            let _ = notified.send(msg.clone());
                        }
                        Some("Notify") => {
                            next += 1;
                            let _ = serving.reply(&header, &next);
                        }
                        Some("CloseNotification") if holding_close.load(Ordering::Acquire) => {
                            let _ = close_held.send(msg.clone());
                        }
                        Some("CloseNotification") => {
                            let id = msg.body().deserialize::<u32>().unwrap();
                            let _ = serving.reply(&header, &());
                            let _ = closed.send(id);
                        }
                        _ => {}
                    }
                }
            });
            Manual {
                connection,
                hold_notify,
                hold_close,
                hold_caps,
                fail_caps,
                caps_asked,
                notifies,
                held_closes,
                closes,
            }
        }

        fn answer(
            &self,
            call: &zbus::Message,
            body: &(impl serde::Serialize + zbus::zvariant::DynamicType),
        ) {
            self.connection.reply(&call.header(), body).unwrap();
        }
    }

    /// Takes the name from a service that lets it go.
    fn serve_replacing(bus: &Bus, fake: &Fake) -> Connection {
        connection::Builder::address(bus.address.as_str())
            .unwrap()
            .name("org.freedesktop.Notifications")
            .unwrap()
            .replace_existing_names(true)
            .serve_at("/org/freedesktop/Notifications", fake.clone())
            .unwrap()
            .build()
            .unwrap()
    }

    const LIMIT: Duration = Duration::from_millis(300);

    fn connect_within(bus: &Bus) -> Service {
        Service::connect_within(client(bus), |_, _, _| {}, LIMIT).unwrap()
    }

    /// Roadmap 0.7.0 → Bugs: a service that stays on the bus but never
    /// answers held up every later notification and take-back.
    #[test]
    fn a_service_that_never_answers_holds_up_only_itself() {
        let Some(bus) = bus() else { return };
        let stuck = Manual::start(&bus);
        stuck.hold_notify.store(true, Ordering::Release);
        let service = connect_within(&bus);
        let wait = Duration::from_secs(5);
        service.post(notice(1));
        let held = stuck.notifies.recv_timeout(wait).expect("Notify sent");
        std::thread::sleep(LIMIT * 2);
        // The next post asks the bus, not the service that hasn't answered:
        // no second call to it.
        service.post(notice(2));
        std::thread::sleep(LIMIT * 2);
        assert_eq!(stuck.caps_asked.load(Ordering::Acquire), 1);
        assert!(stuck.notifies.try_recv().is_err(), "posted to it again");
        // A take-back doesn't wait on it.
        let started = Instant::now();
        service.clear_all(Duration::from_secs(10));
        assert!(started.elapsed() < Duration::from_secs(2));

        // A service that takes the name gets the next post at once.
        let fake = Fake::default();
        let _server = serve_replacing(&bus, &fake);
        service.post(notice(3));
        eventually("posted to the new service", || {
            *fake.issued.lock().unwrap() == [1]
        });

        // The first one answers at last: its post came before the
        // take-back, so it's taken back as soon as the answer comes.
        stuck.answer(&held, &7u32);
        assert_eq!(stuck.closes.recv_timeout(wait).unwrap(), 7);
        eventually("only the new service's is listed", || {
            service.shown() == [1]
        });
        assert!(service.alive());
    }

    /// The same when it never answers the question of what it reads.
    #[test]
    fn a_service_that_never_says_what_it_reads_holds_up_only_itself() {
        let Some(bus) = bus() else { return };
        let stuck = Manual::start(&bus);
        stuck.hold_caps.store(true, Ordering::Release);
        let service = connect_within(&bus);
        service.post(notice(1));
        eventually("asked what it reads", || {
            stuck.caps_asked.load(Ordering::Acquire) == 1
        });
        std::thread::sleep(LIMIT * 2);
        service.post(notice(2));
        std::thread::sleep(LIMIT * 2);
        assert_eq!(stuck.caps_asked.load(Ordering::Acquire), 1, "asked again");
        assert!(stuck.notifies.try_recv().is_err(), "posted to it");
        let fake = Fake::default();
        let _server = serve_replacing(&bus, &fake);
        service.post(notice(3));
        eventually("posted to the new service", || {
            *fake.issued.lock().unwrap() == [1]
        });
        assert_eq!(fake.caps_asked.load(Ordering::Acquire), 1);
    }

    /// Review (round 2): a service that refuses the question is posted to
    /// itself, so when it then hangs, one that takes the name (and refuses
    /// the question too) still gets the next post.
    #[test]
    fn a_service_that_refuses_the_question_and_hangs_holds_up_only_itself() {
        let Some(bus) = bus() else { return };
        let stuck = Manual::start(&bus);
        stuck.fail_caps.store(true, Ordering::Release);
        stuck.hold_notify.store(true, Ordering::Release);
        let service = connect_within(&bus);
        service.post(notice(1));
        stuck
            .notifies
            .recv_timeout(Duration::from_secs(5))
            .expect("Notify sent");
        std::thread::sleep(LIMIT * 2);
        let fake = Fake::default();
        fake.no_caps.store(true, Ordering::Release);
        let _server = serve_replacing(&bus, &fake);
        service.post(notice(2));
        eventually("posted to the new service", || {
            *fake.issued.lock().unwrap() == [1]
        });
    }

    /// Review (round 2): a post answered after a take-back it was queued
    /// before is closed once in that take-back, even when the service
    /// refuses.
    #[test]
    fn a_post_answered_after_a_take_back_is_closed_once() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        fake.refuse.lock().unwrap().insert(1);
        fake.stall.store(true, Ordering::Release);
        service.post(notice(1));
        eventually("the service has the post", || {
            fake.asked.load(Ordering::Acquire) == 1
        });
        fake.stall.store(false, Ordering::Release);
        service.clear_all(Duration::from_secs(10));
        eventually("its close was tried", || {
            !fake.attempts.lock().unwrap().is_empty()
        });
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(*fake.attempts.lock().unwrap(), [(1, true)]);
        // Kept for the next take-back.
        service.clear_all(Duration::from_secs(10));
        assert_eq!(*fake.attempts.lock().unwrap(), [(1, true), (1, true)]);
    }

    #[test]
    fn a_late_answer_is_listed_and_taken_back_later() {
        let Some(bus) = bus() else { return };
        let slow = Manual::start(&bus);
        slow.hold_notify.store(true, Ordering::Release);
        let service = connect_within(&bus);
        service.post(notice(1));
        let held = slow
            .notifies
            .recv_timeout(Duration::from_secs(5))
            .expect("Notify sent");
        std::thread::sleep(LIMIT * 2);
        slow.answer(&held, &7u32);
        eventually("the late one is listed", || service.shown() == [7]);
        service.clear_all(Duration::from_secs(5));
        assert_eq!(slow.closes.recv_timeout(Duration::from_secs(5)).unwrap(), 7);
        assert!(service.shown().is_empty());
    }

    /// A take-back skips the rest of a service's notifications once it
    /// stops answering, and closes them when it answers again.
    #[test]
    fn a_take_back_finishes_with_a_service_once_it_answers_again() {
        let Some(bus) = bus() else { return };
        let slow = Manual::start(&bus);
        let service = connect_within(&bus);
        service.post(notice(1));
        service.post(notice(2));
        eventually("both posted", || service.shown() == [1, 2]);
        slow.hold_close.store(true, Ordering::Release);
        let started = Instant::now();
        service.clear_all(Duration::from_secs(10));
        assert!(started.elapsed() < Duration::from_secs(2));
        let first = slow
            .held_closes
            .recv_timeout(Duration::from_secs(5))
            .expect("CloseNotification sent");
        std::thread::sleep(LIMIT * 2);
        assert!(
            slow.held_closes.try_recv().is_err(),
            "second close sent while waiting"
        );
        slow.hold_close.store(false, Ordering::Release);
        slow.answer(&first, &());
        assert_eq!(slow.closes.recv_timeout(Duration::from_secs(5)).unwrap(), 2);
        eventually("both taken back", || service.shown().is_empty());
    }

    #[test]
    fn a_post_queued_after_a_take_back_is_asked_for_stays_shown() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        // The worker is idle, waiting for a post, when a take-back is
        // asked for and a post queued right after it.
        std::thread::sleep(Duration::from_millis(200));
        let round = service.ask_take_back();
        service.post(notice(7));
        service.wait_taken_back(round, Duration::from_secs(5));
        eventually("the new one is shown", || service.shown() == [1]);
        std::thread::sleep(Duration::from_millis(300));
        assert!(fake.closed.lock().unwrap().is_empty(), "it was taken back");
        assert_eq!(service.shown(), [1]);
    }

    #[test]
    fn a_body_is_escaped_for_a_service_that_reads_markup() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(Notice {
            title: "Maya Chen".into(),
            body: "<b>Win</b> & more".into(),
            thread: None,
        });
        eventually("posted", || fake.bodies.lock().unwrap().len() == 1);
        assert_eq!(
            fake.bodies.lock().unwrap()[0],
            "&lt;b&gt;Win&lt;/b&gt; &amp; more"
        );
    }

    /// Review (round 9): the name passing from a plain service to one that
    /// reads markup, and back, while the app's connection lives on. Each
    /// body is written for the service that shows it.
    #[test]
    fn a_body_is_written_for_whichever_service_holds_the_name() {
        let Some(bus) = bus() else { return };
        let plain = Fake::default();
        plain.plain.store(true, Ordering::Release);
        let first = serve(&bus, &plain);
        let (service, _clicks) = connect(&bus);
        let marked = |n: i64| Notice {
            title: "Maya Chen".into(),
            body: "<b>Win</b>".into(),
            thread: Some(about(n)),
        };
        service.post(marked(1));
        eventually("posted to the plain one", || {
            plain.bodies.lock().unwrap().len() == 1
        });
        assert_eq!(plain.bodies.lock().unwrap()[0], "<b>Win</b>");
        first.release_name("org.freedesktop.Notifications").unwrap();
        let reads = Fake::default();
        let second = serve(&bus, &reads);
        service.post(marked(2));
        eventually("posted to the one that reads markup", || {
            reads.bodies.lock().unwrap().len() == 1
        });
        assert_eq!(reads.bodies.lock().unwrap()[0], "&lt;b&gt;Win&lt;/b&gt;");
        assert_eq!(plain.bodies.lock().unwrap().len(), 1);
        second
            .release_name("org.freedesktop.Notifications")
            .unwrap();
        first.request_name("org.freedesktop.Notifications").unwrap();
        service.post(marked(3));
        eventually("posted to the plain one again", || {
            plain.bodies.lock().unwrap().len() == 2
        });
        assert_eq!(plain.bodies.lock().unwrap()[1], "<b>Win</b>");
    }

    /// Review (round 10): a take-back asked for while the service is still
    /// answering what it reads drops the post; it never reaches the service.
    #[test]
    fn a_take_back_during_the_question_drops_the_post() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        fake.stall_caps.store(true, Ordering::Release);
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(notice(42));
        eventually("asked what it reads", || {
            fake.caps_asked.load(Ordering::Acquire) == 1
        });
        service.clear_all(Duration::from_millis(100));
        std::thread::sleep(STALL + Duration::from_millis(500));
        assert_eq!(fake.asked.load(Ordering::Acquire), 0, "posted after all");
        assert!(service.shown().is_empty());
    }

    /// Review (round 11): only the bus saying the destination is gone
    /// means nothing was delivered. The same error name from anyone else
    /// (the service itself, after it may have shown the notification) never
    /// leads to a second post.
    #[test]
    fn only_the_bus_saying_the_service_is_gone_resends() {
        let bus = Some("org.freedesktop.DBus");
        assert!(super::linux::bus_says_gone(
            bus,
            "org.freedesktop.DBus.Error.ServiceUnknown"
        ));
        assert!(super::linux::bus_says_gone(
            bus,
            "org.freedesktop.DBus.Error.NameHasNoOwner"
        ));
        assert!(!super::linux::bus_says_gone(
            bus,
            "org.freedesktop.DBus.Error.AccessDenied"
        ));
        assert!(!super::linux::bus_says_gone(
            Some(":1.42"),
            "org.freedesktop.DBus.Error.ServiceUnknown"
        ));
        assert!(!super::linux::bus_says_gone(
            None,
            "org.freedesktop.DBus.Error.ServiceUnknown"
        ));
    }

    /// The service answers what it reads, then leaves the bus before the
    /// post reaches it (a restart), so the bus itself says the name it
    /// answered from is gone; the post is asked again and reaches the
    /// service that holds the name now (asked for in the code review,
    /// round 11). D-Bus's own name queue makes it happen every run: the
    /// next service waits for the name and takes it as the first leaves,
    /// and the first closes right after its answer, so the bus has seen it
    /// go before the post can arrive.
    #[test]
    fn a_post_to_a_service_that_just_left_reaches_the_one_that_took_its_place() {
        use zbus::fdo::{RequestNameFlags, RequestNameReply};
        const NAME: &str = "org.freedesktop.Notifications";
        const WAIT: Duration = Duration::from_secs(15);
        let Some(bus) = bus() else { return };
        // The first service: owns the name and won't give it up while it's
        // on the bus.
        let leaving = client(&bus);
        assert_eq!(
            leaving
                .request_name_with_flags(NAME, RequestNameFlags::DoNotQueue.into())
                .unwrap(),
            RequestNameReply::PrimaryOwner
        );
        // The next one: queued for the name.
        let next = Fake::default();
        let taking_over = connection::Builder::address(bus.address.as_str())
            .unwrap()
            .serve_at("/org/freedesktop/Notifications", next.clone())
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            taking_over
                // Neither DoNotQueue nor ReplaceExisting: it waits in line.
                .request_name_with_flags(NAME, RequestNameFlags::AllowReplacement.into())
                .unwrap(),
            RequestNameReply::InQueue
        );
        let first = unique(&leaving);
        // Answers GetCapabilities, then leaves the bus.
        let (left, has_left) = mpsc::channel();
        std::thread::spawn(move || {
            let call = zbus::blocking::MessageIterator::from(&leaving)
                .filter_map(Result::ok)
                .find(|msg| {
                    let header = msg.header();
                    header.message_type() == zbus::message::Type::MethodCall
                        && header.member().map(|m| m.as_str()) == Some("GetCapabilities")
                });
            if let Some(call) = call {
                let _ = leaving.reply(&call.header(), &vec!["body", "body-markup", "actions"]);
            }
            let _ = leaving.close();
            let _ = left.send(());
        });
        // The post is held after the first service answered, until it's
        // gone from the bus; dropping `release` lets every post through.
        let (reached, at_post) = mpsc::channel();
        let (release, released) = mpsc::channel::<()>();
        let released = Mutex::new(released);
        let reached = Mutex::new(reached);
        let (service, _clicks) = {
            let (clicked, clicks) = mpsc::channel();
            let service = Service::connect_holding(
                client(&bus),
                move |thread, _button, _token| {
                    let _ = clicked.send(thread);
                },
                Box::new(move || {
                    let _ = reached.lock().unwrap().send(());
                    let _ = released.lock().unwrap().recv_timeout(WAIT);
                }),
            )
            .unwrap();
            (service, clicks)
        };
        service.post(notice(42));
        at_post.recv_timeout(WAIT).expect("the post reached Notify");
        has_left
            .recv_timeout(WAIT)
            .expect("the first service answered GetCapabilities and left");
        let observer = zbus::blocking::fdo::DBusProxy::new(&taking_over).unwrap();
        eventually("the first service's name is gone", || {
            !observer
                .name_has_owner(first.as_str().try_into().unwrap())
                .unwrap()
        });
        drop(release);
        eventually("posted to the one that took the name", || {
            !service.shown_keys().is_empty()
        });
        assert_eq!(service.shown_keys(), vec![(unique(&taking_over), 1)]);
        assert_eq!(next.caps_asked.load(Ordering::Acquire), 1);
        assert_eq!(next.asked.load(Ordering::Acquire), 1);
    }

    #[test]
    fn a_service_answering_that_its_gone_is_not_posted_to_twice() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        fake.gone_once.store(true, Ordering::Release);
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(notice(42));
        eventually("asked to post", || fake.asked.load(Ordering::Acquire) == 1);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(fake.asked.load(Ordering::Acquire), 1, "posted twice");
        assert_eq!(fake.caps_asked.load(Ordering::Acquire), 1);
        // The next post goes through as usual.
        service.post(notice(7));
        eventually("posted", || service.shown() == [1]);
    }

    /// A service answering a close with `ServiceUnknown` itself hasn't
    /// left: its notification stays listed, and the next take-back closes
    /// it. Only the bus saying so forgets a service's notifications.
    #[test]
    fn a_service_answering_a_close_that_its_gone_keeps_its_notification() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(notice(42));
        eventually("posted", || service.shown() == [1]);
        fake.close_gone_once.store(true, Ordering::Release);
        service.clear_all(Duration::from_secs(5));
        assert_eq!(*fake.attempts.lock().unwrap(), [(1, true)]);
        assert_eq!(service.shown(), [1], "forgotten");
        service.clear_all(Duration::from_secs(5));
        assert_eq!(*fake.closed.lock().unwrap(), [1]);
        assert!(service.shown().is_empty());
    }

    /// Review (round 10): a service that doesn't say what it reads gets an
    /// escaped body.
    #[test]
    fn a_body_is_escaped_when_the_service_doesnt_say_what_it_reads() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        fake.no_caps.store(true, Ordering::Release);
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        service.post(Notice {
            title: "Maya Chen".into(),
            body: "<b>Win</b>".into(),
            thread: None,
        });
        eventually("posted", || fake.bodies.lock().unwrap().len() == 1);
        assert_eq!(fake.bodies.lock().unwrap()[0], "&lt;b&gt;Win&lt;/b&gt;");
    }

    #[test]
    fn one_pushed_out_of_the_list_is_closed_not_just_forgotten() {
        let Some(bus) = bus() else { return };
        let fake = Fake::default();
        let _server = serve(&bus, &fake);
        let (service, _clicks) = connect(&bus);
        let limit = super::linux_state::REMEMBERED;
        // The service refuses to close the first one when it's pushed out.
        fake.refuse.lock().unwrap().insert(1);
        for n in 0..=limit {
            service.post(notice(n as i64));
            // One at a time, so none is dropped from a full queue.
            eventually("posted", || fake.issued.lock().unwrap().len() == n + 1);
        }
        assert_eq!(service.shown().len(), limit);
        // Closed when it was pushed out, and refused, not left for later.
        eventually("the close was refused", || {
            *fake.attempts.lock().unwrap() == [(1, true)]
        });
        assert!(fake.closed.lock().unwrap().is_empty(), "the refusal");
        // It isn't forgotten: the next take-back asks again, and closes it
        // with the rest.
        fake.refuse.lock().unwrap().clear();
        service.clear_all(Duration::from_secs(10));
        let attempts = fake.attempts.lock().unwrap().clone();
        assert_eq!(
            attempts.iter().filter(|a| a.0 == 1).count(),
            2,
            "{attempts:?}"
        );
        assert!(attempts.contains(&(1, false)));
        assert!(fake.closed.lock().unwrap().contains(&1));
        assert_eq!(fake.closed.lock().unwrap().len(), limit + 1);
    }

    #[test]
    fn a_take_back_returns_at_once_when_the_connection_is_gone() {
        let Some(bus) = bus() else { return };
        let _server = serve(&bus, &Fake::default());
        let (service, _clicks) = connect(&bus);
        service.post(notice(42));
        eventually("posted", || service.shown() == [1]);
        // The bus goes away: the listeners and the worker end.
        drop(bus);
        eventually("the service is gone", || !service.alive());
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        service.clear_all(Duration::from_secs(10));
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "waited out the deadline"
        );
    }

    #[test]
    fn a_restarted_service_doesnt_open_an_old_conversation() {
        let Some(bus) = bus() else { return };
        let server = serve(&bus, &Fake::default());
        let (service, clicks) = connect(&bus);
        service.post(notice(42));
        let old = unique(&server);
        eventually("posted", || service.shown_keys() == [(old.clone(), 1)]);
        // The service restarts: a new owner of its name, numbering from 1.
        // The app posts to it at once, before or after the bus's notice.
        drop(server);
        let restarted = serve(&bus, &Fake::default());
        let new = unique(&restarted);
        service.post(notice(7));
        eventually("only the new service's notification is left", || {
            service.shown_keys() == [(new.clone(), 1)]
        });
        // The new service's 1 is the new conversation, never the old one.
        emit(&restarted, "ActionInvoked", &(1u32, "default"));
        assert_eq!(
            clicks.recv_timeout(Duration::from_secs(5)).unwrap(),
            Some(about(7))
        );
        assert!(clicks.recv_timeout(Duration::from_millis(300)).is_err());
    }

    #[test]
    fn a_service_that_hands_its_name_on_keeps_its_notifications() {
        let Some(bus) = bus() else { return };
        let old_fake = Fake::default();
        let server = serve(&bus, &old_fake);
        let (service, clicks) = connect(&bus);
        service.post(notice(42));
        let old = unique(&server);
        eventually("posted", || service.shown_keys() == [(old.clone(), 1)]);
        // It gives up the name but stays connected; another takes it.
        server
            .release_name("org.freedesktop.Notifications")
            .unwrap();
        let _successor = serve(&bus, &Fake::default());
        std::thread::sleep(Duration::from_millis(300));
        // Its notification is still the app's: a click from it opens it, and
        // taking them back closes it there.
        assert_eq!(service.shown_keys(), [(old.clone(), 1)]);
        emit(&server, "ActionInvoked", &(1u32, "default"));
        assert_eq!(
            clicks.recv_timeout(Duration::from_secs(5)).unwrap(),
            Some(about(42))
        );
        service.clear_all(Duration::from_secs(5));
        assert_eq!(*old_fake.closed.lock().unwrap(), [1]);
        // Its connection leaving the bus later leaves the successor's alone
        // (a departure forgetting its own is the restart test's).
        service.post(notice(9));
        eventually("posted to the successor", || service.shown().len() == 1);
        let successor = service.shown_keys()[0].0.clone();
        assert_ne!(successor, old);
        drop(server);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(service.shown_keys(), [(successor, 1)]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_notification_remembers_its_conversation() {
        assert_eq!(about_of(&identifier(3, Some(&about(42)))), Some(about(42)));
        // A demo account's ID.
        let demo = About {
            google_sub: "demo:alex@rivera.example".into(),
            gmail_thread_id: "18f0a1".into(),
        };
        assert_eq!(about_of(&identifier(0, Some(&demo))), Some(demo));
        assert_eq!(about_of(&identifier(4, None)), None);
        assert_eq!(about_of("someone-else:1:1:42"), None);
        // From an earlier version, with a row number.
        assert_eq!(about_of("thread:1:42"), None);
    }

    #[test]
    fn one_that_waits_is_taken_once_and_only_if_the_cache_has_it() {
        let db = Db::open_in_memory().unwrap();
        let opened = Opened::default();
        assert_eq!(opened.take(&db).unwrap(), (None, None));
        // Gone from the cache: Reply says so, a click only opened the app.
        opened.press(about(42), true);
        let (none, notice) = opened.take(&db).unwrap();
        assert_eq!(none, None);
        assert_eq!(notice.unwrap().title, "Couldn’t open the reply");
        opened.press(about(42), false);
        assert_eq!(opened.take(&db).unwrap(), (None, None));

        // The later of two, with its place in the order they were pressed in.
        let thread_id = conversation(&db, "g42");
        opened.press(about(7), false);
        opened.press(about(42), true);
        let taken = NotificationOpened {
            thread_id,
            reply: true,
            order: 4,
        };
        assert_eq!(opened.take(&db).unwrap(), (Some(taken), None));
        assert_eq!(opened.take(&db).unwrap(), (None, None));
    }

    /// An account with one conversation.
    fn conversation(db: &Db, gmail_thread_id: &str) -> ThreadId {
        use mail_core::db::{accounts, store};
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
