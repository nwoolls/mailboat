//! Settings → Appearance → Theme. Setting it on the app (not in CSS) means
//! macOS draws the window's glass in that look, and the web view's
//! `prefers-color-scheme` follows, so the page's styles and the dark
//! styles emails bring all agree.
//!
//! On Linux the web view follows GTK's "prefer dark" setting. tao 0.38
//! (Tauri's window layer since Tauri 2.13) follows the desktop for "follow
//! the system" (`None`), reading the freedesktop settings portal, but when
//! the desktop's theme changes it applies that even over a theme chosen in
//! Settings. So on Linux a chosen light or dark is put back whenever
//! something changes GTK's setting under it (`linux::watch`). Every theme
//! goes through tao, as on the other systems: its requests and the
//! desktop's changes share one queue, so they're applied in order.
//!
//! The web view also takes a GTK theme whose name ends in `-dark` as dark,
//! whatever "prefer dark" says, and some desktops switch to one for their
//! dark style (Ubuntu's `Yaru-dark`). So while Light is chosen the app uses
//! the theme's light version, and hands the name back to the desktop when
//! the choice changes.
//!
//! An AppImage starts through a script (linuxdeploy's GTK plugin) that sets
//! `GTK_THEME` to `Adwaita:dark` or `Adwaita:light` from the desktop's
//! preference at launch. That wins over anything set at runtime, so the look
//! would freeze at launch; the app removes the variable before GTK starts
//! and keeps plain Adwaita itself (`linux::take_appimage_theme`). It also
//! reads the title bar's buttons from the settings portal
//! (`linux::take_button_layout`).

use mail_core::settings::Theme;
use tauri::AppHandle;

pub fn apply(app: &AppHandle, theme: Theme) {
    // On Linux a theme already applied isn't applied again: for "System"
    // tao reads the desktop's on the main thread, and a stalled portal
    // would hold the window up on every settings save.
    #[cfg(target_os = "linux")]
    {
        if !linux::choose(theme) {
            return;
        }
        let _ = app.run_on_main_thread(linux::hold_name);
    }
    app.set_theme(match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    });
}

#[cfg(target_os = "linux")]
pub mod linux {
    use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
    use std::sync::OnceLock;

    use mail_core::settings::Theme;

    /// The theme chosen in Settings: 0 system, 1 light, 2 dark; `UNSET`
    /// before the first is applied.
    static CHOICE: AtomicU8 = AtomicU8::new(UNSET);
    const UNSET: u8 = u8::MAX;

    /// Records a choice before it's applied, so `watch` sees it, never the
    /// one before. False when it was already the choice.
    pub(super) fn choose(theme: Theme) -> bool {
        let chosen = code(theme);
        CHOICE.swap(chosen, Ordering::AcqRel) != chosen
    }

    fn code(theme: Theme) -> u8 {
        match theme {
            Theme::System => 0,
            Theme::Light => 1,
            Theme::Dark => 2,
        }
    }

    /// Whether GTK should prefer dark for a chosen theme: None for "follow
    /// the system", which tao keeps up with the desktop by itself.
    pub fn held(code: u8) -> Option<bool> {
        match code {
            1 => Some(false),
            2 => Some(true),
            _ => None,
        }
    }

    /// The theme name kept in an AppImage, whatever the desktop's: the
    /// AppImage's GTK can't use the desktop's own themes (its start-up
    /// script says so). Unset elsewhere.
    static FIXED: OnceLock<&'static str> = OnceLock::new();

    /// The theme an AppImage's start-up script set, if `value` is one it
    /// sets: `Adwaita` with the desktop's variant at launch.
    pub fn appimage_theme(value: &str) -> Option<&'static str> {
        matches!(value, "Adwaita:dark" | "Adwaita:light").then_some("Adwaita")
    }

    /// In an AppImage, removes the `GTK_THEME` its start-up script set,
    /// so the theme chosen in Settings applies, and keeps the theme it
    /// named. Left alone when the person picked a theme for it themselves
    /// (`APPIMAGE_GTK_THEME`, which the script reads). Call first thing,
    /// before GTK starts or any thread does.
    pub fn take_appimage_theme() {
        if std::env::var_os("APPIMAGE").is_none()
            || std::env::var_os("APPIMAGE_GTK_THEME").is_some()
        {
            return;
        }
        let Some(name) = std::env::var("GTK_THEME")
            .ok()
            .as_deref()
            .and_then(appimage_theme)
        else {
            return;
        };
        std::env::remove_var("GTK_THEME");
        let _ = FIXED.set(name);
    }

    /// In an AppImage GTK reads its settings from the AppImage's own
    /// files, which don't hold the desktop's title bar buttons, so only
    /// Close would show. They're read from the settings portal instead, as
    /// GTK does in a Flatpak, off the main thread, and set on it. Only in an
    /// AppImage whose theme the app took back.
    pub fn take_button_layout(app: &tauri::AppHandle) {
        if FIXED.get().is_none() {
            return;
        }
        let app = app.clone();
        std::thread::spawn(move || {
            let Some(layout) = button_layout() else {
                return;
            };
            let _ = app.run_on_main_thread(move || {
                use gtk::prelude::GtkSettingsExt;
                if let Some(settings) = gtk::Settings::default() {
                    settings.set_gtk_decoration_layout(Some(&layout));
                }
            });
        });
    }

    fn button_layout() -> Option<String> {
        use zbus::zvariant::{OwnedValue, Value};
        let reply = zbus::blocking::Connection::session()
            .ok()?
            .call_method(
                Some("org.freedesktop.portal.Desktop"),
                "/org/freedesktop/portal/desktop",
                Some("org.freedesktop.portal.Settings"),
                "Read",
                &("org.gnome.desktop.wm.preferences", "button-layout"),
            )
            .ok()?;
        let owned: OwnedValue = reply.body().deserialize().ok()?;
        let mut value: &Value = &owned;
        // The answer comes wrapped in a variant, twice on older portals.
        while let Value::Value(inner) = value {
            value = inner;
        }
        match value {
            Value::Str(layout) => Some(layout.to_string()),
            _ => None,
        }
    }

    /// Whether the app has set GTK's theme name (to a light version), so
    /// it's handed back to the desktop when Light is no longer chosen.
    static NAMED: AtomicBool = AtomicBool::new(false);

    /// The light version of a GTK theme named as a dark one
    /// (`Yaru-dark`, `Yaru-blue-dark`), which the web view takes as dark
    /// whatever "prefer dark" says. None for any other name.
    pub fn light_name(name: &str) -> Option<&str> {
        ["-dark", "-Dark", ":dark"]
            .iter()
            .find_map(|suffix| name.strip_suffix(suffix))
            .filter(|base| !base.is_empty())
    }

    /// While Light is chosen, uses the light version of the desktop's
    /// theme; otherwise hands the name back to the desktop (a name the app
    /// set wins over the desktop's until it's reset). On the main thread.
    pub fn hold_name() {
        if let Some(settings) = gtk::Settings::default() {
            name_for_choice(&settings);
        }
    }

    fn name_for_choice(settings: &gtk::Settings) {
        use gtk::prelude::GtkSettingsExt;
        if let Some(fixed) = FIXED.get() {
            if settings.gtk_theme_name().as_deref() != Some(*fixed) {
                settings.set_gtk_theme_name(Some(fixed));
            }
            return;
        }
        if held(CHOICE.load(Ordering::Acquire)) == Some(false) {
            let name = settings.gtk_theme_name();
            if let Some(light) = name.as_deref().and_then(light_name) {
                NAMED.store(true, Ordering::Release);
                settings.set_gtk_theme_name(Some(light));
            }
        } else if NAMED.swap(false, Ordering::AcqRel) {
            settings.reset_property("gtk-theme-name");
        }
    }

    /// Puts a chosen theme back whenever GTK's "prefer dark" or theme name
    /// changes under it. GTK tells after the change, on the main thread,
    /// whoever made it (tao, or the desktop when its style changes), so
    /// this always comes last. Setting the value it already has tells
    /// again, and then stops. Call once, on the main thread, after GTK has
    /// started (in `setup`).
    pub fn watch() {
        use gtk::prelude::GtkSettingsExt;
        let Some(settings) = gtk::Settings::default() else {
            return;
        };
        settings.connect_gtk_application_prefer_dark_theme_notify(|settings| {
            if let Some(dark) = held(CHOICE.load(Ordering::Acquire)) {
                if settings.is_gtk_application_prefer_dark_theme() != dark {
                    settings.set_gtk_application_prefer_dark_theme(dark);
                }
            }
        });
        settings.connect_gtk_theme_name_notify(name_for_choice);
        name_for_choice(&settings);
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_chosen_theme_is_held_and_the_system_one_is_left_to_the_desktop() {
            assert_eq!(held(code(Theme::System)), None);
            assert_eq!(held(code(Theme::Light)), Some(false));
            assert_eq!(held(code(Theme::Dark)), Some(true));
            assert_eq!(held(UNSET), None);
        }

        #[test]
        fn a_dark_theme_name_has_a_light_version() {
            assert_eq!(light_name("Yaru-dark"), Some("Yaru"));
            assert_eq!(light_name("Yaru-blue-dark"), Some("Yaru-blue"));
            assert_eq!(light_name("Adwaita-dark"), Some("Adwaita"));
            assert_eq!(light_name("Pop-Dark"), Some("Pop"));
            assert_eq!(light_name("Adwaita:dark"), Some("Adwaita"));
            assert_eq!(light_name("Yaru"), None);
            assert_eq!(light_name("Darkly"), None);
            assert_eq!(light_name("-dark"), None);
        }

        #[test]
        fn only_the_appimage_scripts_own_theme_is_taken_back() {
            assert_eq!(appimage_theme("Adwaita:dark"), Some("Adwaita"));
            assert_eq!(appimage_theme("Adwaita:light"), Some("Adwaita"));
            assert_eq!(appimage_theme("Adwaita"), None);
            assert_eq!(appimage_theme("Yaru:dark"), None);
            assert_eq!(appimage_theme(""), None);
        }

        #[test]
        fn a_theme_already_chosen_is_not_applied_again() {
            choose(Theme::Dark);
            assert!(!choose(Theme::Dark));
            assert!(choose(Theme::System));
            assert!(!choose(Theme::System));
            assert!(choose(Theme::Light));
        }
    }
}
