//! The app's own right-click menu over images and links inside emails.
//!
//! An email sits in a sandboxed frame where nothing runs, not even the
//! app's own listeners, so the page never hears the right-click. The web
//! view then shows WebKit's menu, whose "Download Image" saved nothing
//! (WebKit hands downloads to the app, and Tauri doesn't take them). macOS
//! lets the app see that menu just before it opens (`willOpenMenu:
//! withEvent:`, the documented way to change a WKWebView's menu): when
//! WebKit built it for an image or a link, it's emptied, Services included
//! (an empty menu doesn't show), and the page is told where the click was, so it shows
//! the app's menu instead. Over text the system menu stays (Copy, Look Up…),
//! with the app's "Translate selection" added at the top while text in an
//! email is selected; choosing it runs the same command as the menu bar's.
//! Text selected in the app's own page (Show original's source, a summary)
//! gets no Translate: the page tells Rust whether it has a selection
//! (`set_page_selection`), since WebKit's menu doesn't say which frame the
//! selection is in.
//! A text field's menu (the composer, the search box: WebKit gives it
//! Paste, which an email's frame never has) stays WebKit's, links included,
//! since the app's menu only knows emails.
//! WebKit's browser items that make no sense in a mail app (Reload, which
//! reloads the whole app, and Open Frame in New Window, over an email) are
//! taken out of every menu, along with the lines they leave behind.
//!
//! Also the clipboard, for the menu's Copy Image and Copy Link.

use std::collections::BTreeSet;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;

/// The windows whose own page (not an email) has text selected, as each
/// page last said.
static PAGE_SELECTION: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// A window's page says whether it has text selected. A right-click on an
/// unselected word selects it while the menu is built, before the page can
/// say so, so that one menu goes by the selection before it.
pub fn set_page_selection(window: &str, selected: bool) {
    let mut windows = PAGE_SELECTION.lock().unwrap();
    if selected {
        windows.insert(window.into());
    } else {
        windows.remove(window);
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn page_selected(window: &str) -> bool {
    PAGE_SELECTION.lock().unwrap().contains(window)
}

/// A window is gone, and its selection with it.
pub fn closed(window: &str) {
    set_page_selection(window, false);
}

/// Whether the text menu offers "Translate selection": WebKit's Copy is
/// in it (text is selected), and the app's own page has no selection, so
/// the selected text is in an email. The command reads the selection the
/// same way (`selectedInMessage`), so the two agree.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn offers_translate(has_copy: bool, page_selected: bool) -> bool {
    has_copy && !page_selected
}

/// A right-click on an image or link inside an email, at `x`, `y` in the
/// window's page coordinates. `image` / `link`: what WebKit found there.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
pub struct EmailMenuEvent {
    pub x: f64,
    pub y: f64,
    pub image: bool,
    pub link: bool,
}

#[cfg(target_os = "macos")]
mod mac {
    use std::sync::OnceLock;

    use objc2::ffi;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::sel;
    use objc2_app_kit::{NSEvent, NSMenu, NSUserInterfaceItemIdentification, NSView};
    use tauri::{AppHandle, Manager};
    use tauri_specta::Event;

    use super::{offers_translate, page_selected, EmailMenuEvent};

    /// WebKit's names for its image and link menu items.
    const IMAGE_ITEMS: [&str; 3] = [
        "WKMenuItemIdentifierCopyImage",
        "WKMenuItemIdentifierDownloadImage",
        "WKMenuItemIdentifierOpenImageInNewWindow",
    ];
    /// WebKit's Copy, there when text is selected.
    const COPY_ITEM: &str = "WKMenuItemIdentifierCopy";
    /// WebKit's Paste, there only in a text field (never in an email).
    const PASTE_ITEM: &str = "WKMenuItemIdentifierPaste";
    /// WebKit's browser items the app takes out of every menu.
    const REMOVED_ITEMS: [&str; 2] = [
        "WKMenuItemIdentifierReload",
        "WKMenuItemIdentifierOpenFrameInNewWindow",
    ];
    const LINK_ITEMS: [&str; 4] = [
        "WKMenuItemIdentifierOpenLink",
        "WKMenuItemIdentifierOpenLinkInNewWindow",
        "WKMenuItemIdentifierCopyLink",
        "WKMenuItemIdentifierDownloadLinkedFile",
    ];

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// The web view's own `willOpenMenu:withEvent:`, called first.
    static ORIGINAL: OnceLock<Imp> = OnceLock::new();

    type WillOpenMenu = unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSMenu, &NSEvent);

    /// Our `willOpenMenu:withEvent:`, installed on the web view's class.
    ///
    /// # Safety
    ///
    /// Called only by the Objective-C runtime, as that method (`v@:@@`):
    /// `this` is the web view, on the main thread, and `menu` and `event`
    /// are the live objects AppKit passes.
    unsafe extern "C-unwind" fn will_open_menu(
        this: &AnyObject,
        cmd: Sel,
        menu: &NSMenu,
        event: &NSEvent,
    ) {
        if let Some(original) = ORIGINAL.get() {
            // SAFETY: the method replaced had this signature (v@:@@).
            let original: WillOpenMenu = unsafe { std::mem::transmute(*original) };
            // SAFETY: called with the arguments the runtime gave us, as the
            // method expects.
            unsafe { original(this, cmd, menu, event) };
        }
        remove_browser_items(menu);
        let ids: Vec<String> = menu
            .itemArray()
            .iter()
            .filter_map(|item| item.identifier().map(|id| id.to_string()))
            .collect();
        if ids.iter().any(|id| id == PASTE_ITEM) {
            return;
        }
        let image = ids.iter().any(|id| IMAGE_ITEMS.contains(&id.as_str()));
        let link = ids.iter().any(|id| LINK_ITEMS.contains(&id.as_str()));
        if !image && !link {
            let has_copy = ids.iter().any(|id| id == COPY_ITEM);
            let selected = window_of(this).is_some_and(|w| page_selected(&w));
            if offers_translate(has_copy, selected) {
                add_translate(this, menu);
            }
            return;
        }
        menu.removeAllItems();
        // Or AppKit adds its Services item to the emptied menu, which then
        // opens on top of the app's.
        menu.setAllowsContextMenuPlugIns(false);
        // SAFETY: the method was installed on the web view's class, an
        // NSView subclass.
        let view: &NSView = unsafe { &*(this as *const AnyObject).cast::<NSView>() };
        let point = view.convertPoint_fromView(event.locationInWindow(), None);
        let y = if view.isFlipped() {
            point.y
        } else {
            view.bounds().size.height - point.y
        };
        if let (Some(app), Some(window)) = (APP.get(), window_of(this)) {
            let _ = EmailMenuEvent {
                x: point.x,
                y,
                image,
                link,
            }
            .emit_to(app, window);
        }
    }

    /// The name of the app's window a web view is in, which is the one to
    /// tell: every window has the same page and the same menu.
    fn window_of(view: &AnyObject) -> Option<String> {
        // SAFETY: only called with the web view the runtime called our
        // methods on, an NSView subclass, on the main thread.
        let view: &NSView = unsafe { &*(view as *const AnyObject).cast::<NSView>() };
        let window = view.window()?;
        let ours = objc2::rc::Retained::as_ptr(&window).cast();
        APP.get()?
            .webview_windows()
            .into_iter()
            .find(|(_, w)| w.ns_window().is_ok_and(|ns| std::ptr::eq(ns, ours)))
            .map(|(label, _)| label)
    }

    /// Takes out `REMOVED_ITEMS`, then any line left at either end or next
    /// to another. A menu left empty doesn't show.
    fn remove_browser_items(menu: &NSMenu) {
        for item in menu.itemArray().iter() {
            if item
                .identifier()
                .is_some_and(|id| REMOVED_ITEMS.contains(&id.to_string().as_str()))
            {
                menu.removeItem(&item);
            }
        }
        let mut previous_was_line = true;
        for item in menu.itemArray().iter() {
            let line = item.isSeparatorItem();
            if line && previous_was_line {
                menu.removeItem(&item);
            } else {
                previous_was_line = line;
            }
        }
        let items = menu.itemArray();
        if let Some(last) = items.lastObject() {
            if last.isSeparatorItem() {
                menu.removeItem(&last);
            }
        }
    }

    /// "Translate selection" at the top of the text menu, then a line.
    fn add_translate(view: &AnyObject, menu: &NSMenu) {
        use objc2::MainThreadOnly;
        use objc2_app_kit::NSMenuItem;
        use objc2_foundation::{MainThreadMarker, NSString};
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        // SAFETY: `appTranslate:` is added to the web view's class in
        // `install`, with the signature AppKit calls actions with.
        let item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                NSMenuItem::alloc(mtm),
                &NSString::from_str("Translate selection"),
                Some(sel!(appTranslate:)),
                &NSString::from_str(""),
            )
        };
        // SAFETY: the web view outlives the menu it's showing.
        unsafe { item.setTarget(Some(view)) };
        menu.insertItem_atIndex(&NSMenuItem::separatorItem(mtm), 0);
        menu.insertItem_atIndex(&item, 0);
    }

    type Action = unsafe extern "C-unwind" fn(&AnyObject, Sel, *const AnyObject);

    /// The `appTranslate:` action "Translate selection" sends.
    ///
    /// # Safety
    ///
    /// Called only by the Objective-C runtime, as that action (`v@:@`):
    /// `this` is the web view, on the main thread.
    unsafe extern "C-unwind" fn translate_action(
        this: &AnyObject,
        _cmd: Sel,
        _sender: *const AnyObject,
    ) {
        if let (Some(app), Some(window)) = (APP.get(), window_of(this)) {
            let _ = crate::events::MenuCommandEvent("translate".into()).emit_to(app, window);
        }
    }

    pub fn install(app: &AppHandle) {
        let window = app.get_webview_window("main");
        // Called before the window is built, it would hook nothing, without
        // a word: that went unnoticed for a month (2026-10-26 to 11-29).
        debug_assert!(
            window.is_some(),
            "email_menu::install needs the main window"
        );
        let Some(window) = window else {
            return;
        };
        if APP.set(app.clone()).is_err() {
            return;
        }
        let _ = window.with_webview(|webview| {
            let object = webview.inner().cast::<AnyObject>();
            if object.is_null() {
                return;
            }
            // SAFETY: `inner` is the window's live WKWebView (Wry's
            // subclass), and this runs on the main thread.
            let class: &AnyClass = unsafe { &*object }.class();
            let sel = sel!(willOpenMenu:withEvent:);
            let Some(method) = class.instance_method(sel) else {
                return;
            };
            let _ = ORIGINAL.set(method.implementation());
            // SAFETY: an `Imp` is any function pointer; ours matches the
            // method's type encoding below.
            let ours: Imp = unsafe { std::mem::transmute(will_open_menu as WillOpenMenu) };
            let class_ptr = (class as *const AnyClass).cast_mut();
            // Added to Wry's subclass (overriding WKWebView's), or, if the
            // subclass already has its own, replacing that one.
            // SAFETY: `class_ptr` is a live, registered class; `ours` has
            // the signature the type encoding "v@:@@" says, which is the
            // replaced method's; on the main thread, before any menu opens.
            let added = unsafe { ffi::class_addMethod(class_ptr, sel, ours, c"v@:@@".as_ptr()) };
            if !added.as_bool() {
                // SAFETY: `method` is that class's own method for this
                // selector, and `ours` has its signature (above).
                unsafe { ffi::method_setImplementation(method, ours) };
            }
            // The action "Translate selection" sends to the web view.
            // SAFETY: as above; `translate_action` matches "v@:@".
            let action: Imp = unsafe { std::mem::transmute(translate_action as Action) };
            // SAFETY: as for `willOpenMenu:withEvent:`; "v@:@" is
            // `translate_action`'s signature, and the selector is new.
            unsafe {
                ffi::class_addMethod(class_ptr, sel!(appTranslate:), action, c"v@:@".as_ptr())
            };
        });
    }

    pub fn copy_image(bytes: &[u8]) -> Result<(), String> {
        use objc2::rc::Retained;
        use objc2::runtime::ProtocolObject;
        use objc2::AllocAnyThread;
        use objc2_app_kit::{NSImage, NSPasteboard, NSPasteboardWriting};
        use objc2_foundation::{NSArray, NSData};

        let data = NSData::with_bytes(bytes);
        let image = NSImage::initWithData(NSImage::alloc(), &data)
            .ok_or_else(|| "macOS couldn't read that image".to_string())?;
        let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
            ProtocolObject::from_retained(image);
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        if board.writeObjects(&NSArray::from_retained_slice(&[writer])) {
            Ok(())
        } else {
            Err("couldn't put the image on the clipboard".into())
        }
    }

    /// The community marker (nspasteboard.org) that password managers set
    /// and arboard uses: a clipboard manager that follows it leaves the item
    /// out of its history or keeps it hidden. It is no sync switch, so
    /// Universal Clipboard is meant to carry the code as before.
    const CONCEALED: &str = "org.nspasteboard.ConcealedType";

    /// The plain-text clipboard type.
    fn string_type() -> &'static objc2_app_kit::NSPasteboardType {
        // SAFETY: a constant AppKit defines.
        unsafe { objc2_app_kit::NSPasteboardTypeString }
    }

    /// One clipboard item with the text and, for a sign-in code, the marker.
    /// Both go in before the item reaches the clipboard: written one after
    /// the other, a manager could read the text before the marker arrived,
    /// and adding the marker doesn't change `changeCount`, so it might never
    /// look again (review, 2026-12-06).
    fn text_item(
        text: &str,
        keep_out_of_history: bool,
    ) -> Result<objc2::rc::Retained<objc2_app_kit::NSPasteboardItem>, String> {
        use objc2_app_kit::NSPasteboardItem;
        use objc2_foundation::NSString;

        let item = NSPasteboardItem::new();
        let kind = string_type();
        let marked = !keep_out_of_history
            || item.setString_forType(&NSString::from_str(""), &NSString::from_str(CONCEALED));
        if item.setString_forType(&NSString::from_str(text), kind) && marked {
            Ok(item)
        } else {
            Err("couldn't put the text on the clipboard".into())
        }
    }

    pub fn copy_text(text: &str, keep_out_of_history: bool) -> Result<(), String> {
        use objc2::runtime::ProtocolObject;
        use objc2_app_kit::{NSPasteboard, NSPasteboardWriting};
        use objc2_foundation::NSArray;

        let item = text_item(text, keep_out_of_history)?;
        let writer: objc2::rc::Retained<ProtocolObject<dyn NSPasteboardWriting>> =
            ProtocolObject::from_retained(item);
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        if board.writeObjects(&NSArray::from_retained_slice(&[writer])) {
            Ok(())
        } else {
            Err("couldn't put the text on the clipboard".into())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::{string_type, text_item, CONCEALED};
        use objc2_foundation::NSString;

        // Built in memory: the system clipboard is never touched.
        fn read(item: &objc2_app_kit::NSPasteboardItem, kind: &NSString) -> Option<String> {
            item.stringForType(kind).map(|s| s.to_string())
        }

        #[test]
        fn a_sign_in_code_carries_the_marker_with_its_text() {
            let item = text_item("482913", true).unwrap();
            let text = string_type();
            assert_eq!(read(&item, text).as_deref(), Some("482913"));
            assert!(read(&item, &NSString::from_str(CONCEALED)).is_some());
        }

        #[test]
        fn other_text_carries_no_marker() {
            let item = text_item("1Z999AA10123456784", false).unwrap();
            let text = string_type();
            assert_eq!(read(&item, text).as_deref(), Some("1Z999AA10123456784"));
            assert!(read(&item, &NSString::from_str(CONCEALED)).is_none());
            assert_eq!(item.types().count(), 1);
        }
    }
}

/// Starts watching the web view's menus (macOS). Call it once the main
/// window is built: before that there's no web view, and it does nothing.
/// Elsewhere the web view's own menu stays for now.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    mac::install(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// Puts an image (PNG, JPEG, GIF…) on the clipboard.
pub fn copy_image(bytes: &[u8]) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::copy_image(bytes);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bytes;
        Err("copying images isn't available on this system yet".into())
    }
}

/// Puts plain text on the clipboard. With `keep_out_of_history` (a sign-in
/// code), it is marked as sensitive: Windows leaves it out of its clipboard
/// history, and clipboard managers that honor the mark (the Mac's
/// `org.nspasteboard.ConcealedType`, KDE's `x-kde-passwordManagerHint` on
/// Linux) leave it out or hide it. Clipboard sync is left on, so a code can still be pasted on a phone.
pub fn copy_text(text: &str, keep_out_of_history: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::copy_text(text, keep_out_of_history);
    // Windows' clipboard keeps the text after `arboard::Clipboard` is
    // dropped. On Linux it wouldn't (the text lasts only while it's
    // served), so Linux uses GTK's clipboard below.
    // Another app holding the clipboard open makes `set_text` fail; arboard
    // retries for a moment before giving up.
    // `exclude_from_history` only: `exclude_from_cloud` would stop the
    // cloud clipboard, and `exclude_from_monitoring` stops both.
    #[cfg(windows)]
    return arboard::Clipboard::new()
        .and_then(|mut board| {
            use arboard::SetExtWindows;
            let set = board.set();
            if keep_out_of_history {
                set.exclude_from_history().text(text)
            } else {
                set.text(text)
            }
        })
        .map_err(|_| "couldn't put the text on the clipboard".to_string());
    // Linux: GTK's clipboard serves the text for as long as the app runs,
    // and hands it to the desktop's clipboard manager, if one asks, when the
    // app quits (`store`). GTK can only be used on its main thread; the copy
    // commands are synchronous, which Tauri runs there. A sign-in code also
    // carries KDE's mark for a secret (`x-kde-passwordManagerHint`:
    // `secret`, as KeePassXC sets it), which KDE's clipboard manager and
    // others that honor it leave out of their history.
    #[cfg(target_os = "linux")]
    {
        use gtk::{TargetEntry, TargetFlags};
        if !gtk::is_initialized_main_thread() {
            return Err("couldn't put the text on the clipboard".into());
        }
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        if keep_out_of_history {
            const TEXT: u32 = 0;
            const SECRET: u32 = 1;
            let target = |name: &str, info: u32| TargetEntry::new(name, TargetFlags::empty(), info);
            let targets = [
                target("UTF8_STRING", TEXT),
                target("text/plain;charset=utf-8", TEXT),
                target("STRING", TEXT),
                target("TEXT", TEXT),
                target("x-kde-passwordManagerHint", SECRET),
            ];
            let text = text.to_owned();
            let set = clipboard.set_with_data(&targets, move |_, data, info| {
                if info == SECRET {
                    data.set(&data.target(), 8, b"secret");
                } else {
                    data.set_text(&text);
                }
            });
            if !set {
                return Err("couldn't put the text on the clipboard".into());
            }
        } else {
            clipboard.set_text(text);
        }
        clipboard.store();
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        let _ = (text, keep_out_of_history);
        Err("copying isn't available on this system yet".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{closed, offers_translate, page_selected, set_page_selection};

    #[test]
    fn each_window_has_a_selection_of_its_own() {
        set_page_selection("conversation-1", true);
        assert!(page_selected("conversation-1"));
        assert!(!page_selected("conversation-2"));
        closed("conversation-1");
        assert!(!page_selected("conversation-1"));
    }

    #[test]
    fn translate_is_offered_only_for_text_selected_in_an_email() {
        // Text selected in an email: the page has none.
        assert!(offers_translate(true, false));
        // Text selected in the app's own page (Show original, a summary).
        assert!(!offers_translate(true, true));
        // Nothing selected.
        assert!(!offers_translate(false, false));
        assert!(!offers_translate(false, true));
    }
}
