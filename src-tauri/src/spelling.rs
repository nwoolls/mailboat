//! Spell checking as you type, in the fields that ask for it (a message's
//! subject and text, a template's, a signature, the vacation reply; the
//! page turns it off everywhere else). WKWebView underlines misspelled
//! words only while WebKit's "check spelling while typing" default is on,
//! and it's off until the user turns it on, so the fields showed nothing.
//! It's registered as on, not written: a registered default yields to a
//! choice made in the right-click menu, which macOS keeps in the app's own
//! defaults. Grammar checking and automatic correction are left alone:
//! off unless the user has turned them on.

/// Turn spell checking on before the first web view reads it (WebKit reads
/// the default once per process).
#[cfg(target_os = "macos")]
pub fn check_while_typing() {
    use objc2::{rc::Retained, runtime::AnyObject};
    use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};

    let key = NSString::from_str("WebContinuousSpellCheckingEnabled");
    let on: Retained<AnyObject> = NSNumber::new_bool(true).into();
    let defaults = NSDictionary::from_retained_objects(&[&*key], &[on]);
    // SAFETY: a property-list dictionary (a string key, a number), as
    // `registerDefaults` requires.
    unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&defaults) };
}

#[cfg(not(target_os = "macos"))]
pub fn check_while_typing() {}
