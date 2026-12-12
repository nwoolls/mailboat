//! Quick Look for attachments: macOS's shared preview panel, the one Finder
//! opens with Space, shown over the app's window.
//!
//! The panel takes its files from a "controller" that it finds on the
//! responder chain, and Apple's rule is that only the controller may set
//! the panel's data source. Tauri owns the windows and the web view, so the
//! app's controller sits at the end of every window's chain: it is made the
//! application object's next responder, once, on first use. It answers yes
//! to `acceptsPreviewPanelControl:`, sets itself as the data source in
//! `beginPreviewPanelControl:` and clears it in `endPreviewPanelControl:`.
//! The one file it hands out is a decrypted copy in the folder emptied at
//! start and quit (`AppState::opened_dir`), so the URL stays good while the
//! panel shows it. Everything here runs on the main thread, as AppKit
//! requires.
//!
//! Each request takes a ticket before its file is ready (a download can
//! take a while), and only the newest is shown, so a slow first click can't
//! replace a later one. Closing the panel takes a ticket too, so a preview
//! still downloading when the files are deleted doesn't open afterwards.

#[cfg(target_os = "macos")]
pub use mac::{close, close_on_main_thread, show, ticket, Shown};

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};

    use mail_core::CoreError;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSApplication, NSResponder};
    use objc2_foundation::{NSInteger, NSString, NSURL};
    use objc2_quick_look_ui::{QLPreviewItem, QLPreviewPanel, QLPreviewPanelDataSource};
    use tauri::AppHandle;

    thread_local! {
        /// The controller, made once on the main thread. AppKit doesn't
        /// retain a next responder, so this keeps it alive for the app's
        /// whole life.
        static CONTROLLER: RefCell<Option<Retained<Controller>>> = const { RefCell::new(None) };
        /// The file the panel shows.
        static ITEM: RefCell<Option<Retained<NSURL>>> = const { RefCell::new(None) };
    }

    /// The newest ticket handed out.
    static LATEST: AtomicU64 = AtomicU64::new(0);

    /// A ticket for a request, taken before its file is ready; a newer one
    /// makes it stale.
    pub fn ticket() -> u64 {
        LATEST.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn is_latest(ticket: u64) -> bool {
        LATEST.load(Ordering::SeqCst) == ticket
    }

    /// What `show` did.
    #[derive(Debug, PartialEq, Eq)]
    pub enum Shown {
        /// The panel shows the file.
        Panel,
        /// A newer request (or closing the panel) came first; nothing done.
        Stale,
        /// Something else in the app controls the panel: open the file
        /// another way.
        NotOurs,
    }

    define_class!(
        // SAFETY: NSResponder has no subclassing requirements, the class
        // keeps no state of its own (the file is in `ITEM`), and it is
        // only made and used on the main thread.
        #[unsafe(super(NSResponder))]
        #[thread_kind = MainThreadOnly]
        #[name = "AppQuickLookController"]
        struct Controller;

        /// The panel's informal controller protocol (`QLPreviewPanelController`).
        impl Controller {
            #[unsafe(method(acceptsPreviewPanelControl:))]
            fn accepts(&self, _panel: Option<&QLPreviewPanel>) -> bool {
                true
            }

            #[unsafe(method(beginPreviewPanelControl:))]
            fn begin(&self, panel: Option<&QLPreviewPanel>) {
                // Apple's header doesn't say the panel can't be nil.
                let Some(panel) = panel else { return };
                // SAFETY: the panel calls this on the main thread when this
                // object becomes its controller, which is when Apple allows
                // setting the data source. `self` lives as long as the app
                // (`CONTROLLER`), longer than the unretained reference.
                unsafe { panel.setDataSource(Some(ProtocolObject::from_ref(self))) };
            }

            #[unsafe(method(endPreviewPanelControl:))]
            fn end(&self, panel: Option<&QLPreviewPanel>) {
                let Some(panel) = panel else { return };
                // SAFETY: as in `begin`: the panel's own call, on the main
                // thread; nil is the panel's "no data source".
                unsafe { panel.setDataSource(None) };
            }
        }

        // SAFETY: an NSResponder subclass meets NSObjectProtocol.
        unsafe impl NSObjectProtocol for Controller {}

        // SAFETY: the two methods have the protocol's selectors and types;
        // the item is returned autoreleased (+0), as the getter convention
        // the panel expects.
        unsafe impl QLPreviewPanelDataSource for Controller {
            #[unsafe(method(numberOfPreviewItemsInPreviewPanel:))]
            fn count(&self, _panel: Option<&QLPreviewPanel>) -> NSInteger {
                ITEM.with(|item| NSInteger::from(item.borrow().is_some()))
            }

            #[unsafe(method(previewPanel:previewItemAtIndex:))]
            fn item(
                &self,
                _panel: Option<&QLPreviewPanel>,
                _index: NSInteger,
            ) -> *mut ProtocolObject<dyn QLPreviewItem> {
                ITEM.with(|item| match item.borrow().clone() {
                    Some(url) => Retained::autorelease_return(ProtocolObject::from_retained(url)),
                    None => std::ptr::null_mut(),
                })
            }
        }
    );

    /// The app's controller, put at the end of the responder chain on first
    /// use.
    fn controller(mtm: MainThreadMarker) -> Retained<Controller> {
        CONTROLLER.with(|slot| {
            if let Some(controller) = slot.borrow().as_ref() {
                return controller.clone();
            }
            // SAFETY: `init` on an NSResponder subclass with no ivars.
            let controller: Retained<Controller> =
                unsafe { msg_send![Controller::alloc(mtm), init] };
            let app = NSApplication::sharedApplication(mtm);
            // SAFETY: on the main thread; the controller takes the place
            // after the application object and passes on to whatever was
            // there (normally nothing). Both stay alive for the app's life.
            unsafe {
                controller.setNextResponder(app.nextResponder().as_deref());
                app.setNextResponder(Some(&controller));
            }
            *slot.borrow_mut() = Some(controller.clone());
            controller
        })
    }

    /// Whether `ours` controls the panel.
    fn in_charge(panel: &QLPreviewPanel, ours: &Controller) -> bool {
        // SAFETY: on the main thread (the callers hold a `MainThreadMarker`).
        unsafe { panel.currentController() }
            .is_some_and(|c| std::ptr::eq(&*c, (ours as *const Controller).cast()))
    }

    /// Shows `path` in the Quick Look panel, in place of whatever it showed,
    /// unless a newer request took a ticket since `ticket`.
    pub async fn show(app: &AppHandle, path: PathBuf, ticket: u64) -> Result<Shown, CoreError> {
        let (tx, rx) = tokio::sync::oneshot::channel::<Shown>();
        app.run_on_main_thread(move || {
            let _ = tx.send(show_now(&path, ticket));
        })
        .map_err(|e| CoreError::Other(format!("could not show Quick Look: {e}")))?;
        rx.await
            .map_err(|_| CoreError::Other("Quick Look didn't answer".into()))
    }

    /// On the main thread.
    fn show_now(path: &Path, ticket: u64) -> Shown {
        let Some(mtm) = MainThreadMarker::new() else {
            return Shown::NotOurs;
        };
        // Checked here, on the main thread, where every show and close runs
        // in turn.
        if !is_latest(ticket) {
            return Shown::Stale;
        }
        let ours = controller(mtm);
        // SAFETY: on the main thread (`mtm`); the panel is AppKit's shared
        // one and lives as long as the app.
        unsafe {
            let Some(panel) = QLPreviewPanel::sharedPreviewPanel(mtm) else {
                return Shown::NotOurs;
            };
            // Another part of the app (WebKit, say) has it on screen: leave
            // it be.
            let was_visible = panel.isVisible();
            if was_visible && !in_charge(&panel, &ours) {
                return Shown::NotOurs;
            }
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            ITEM.with(|item| *item.borrow_mut() = Some(url));
            // The panel looks for its controller when it comes on screen
            // (a hidden panel has none), so show it first, then check.
            panel.makeKeyAndOrderFront(None);
            if !in_charge(&panel, &ours) {
                // Hide it again only if this call put it on screen, so
                // nothing is taken away from whoever controls it now.
                if !was_visible {
                    panel.orderOut(None);
                }
                return Shown::NotOurs;
            }
            // Already up with another file: show this one instead.
            panel.reloadData();
            panel.setCurrentPreviewItemIndex(0);
        }
        Shown::Panel
    }

    /// Closes the panel if the app's controller has it, and makes any
    /// request still on its way stale. Returns once it's closed, so the
    /// files it may show can be deleted after.
    pub async fn close(app: &AppHandle) {
        ticket();
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        if app
            .run_on_main_thread(move || {
                close_on_main_thread();
                let _ = tx.send(());
            })
            .is_ok()
        {
            let _ = rx.await;
        }
    }

    /// `close` for code already on the main thread (quitting).
    pub fn close_on_main_thread() {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        ticket();
        ITEM.with(|item| *item.borrow_mut() = None);
        // SAFETY: on the main thread; `sharedPreviewPanelExists` avoids
        // making a panel just to close it.
        unsafe {
            if !QLPreviewPanel::sharedPreviewPanelExists(mtm) {
                return;
            }
            let Some(panel) = QLPreviewPanel::sharedPreviewPanel(mtm) else {
                return;
            };
            let ours = CONTROLLER.with(|slot| slot.borrow().clone());
            if ours.is_some_and(|ours| in_charge(&panel, &ours)) {
                panel.orderOut(None);
            }
        }
    }
}
