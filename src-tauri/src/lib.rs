mod ai;
mod app_icon;
mod badge;
mod codes;
mod commands;
mod dock;
mod email_events;
mod email_menu;
mod error;
mod events;
mod files;
mod import;
mod jump_list;
mod keep_running;
mod license;
mod links;
mod login_item;
mod mail_handler;
mod mcp;
mod menu;
mod mode;
mod navigation;
mod notifications;
mod print;
mod quick_look;
mod spelling;
mod startup;
mod state;
mod sync_log;
mod tasks;
mod theme;
mod tooltips;
mod trackpad;
mod tray;
mod updates;
mod window_place;

use std::sync::Arc;

use mail_core::db::Db;
use mail_core::demo::FakeGoogle;
use mail_core::sync::{Supervisor, SyncConfig, WorkerTiming};
use tauri::Manager;
use tauri_specta::{collect_commands, collect_events, Builder, Event};

use crate::events::{
    AccountsChangedEvent, IdentitiesChangedEvent, MailChangedEvent, MailtoEvent, MenuCommandEvent,
    OpenSettingsEvent, SubscriptionsFillEvent, SyncProgressEvent, SyncStatusEvent, TauriSyncEvents,
    ViewRequestEvent,
};
use crate::state::{AppDirs, AppState};

pub const BINDINGS_PATH: &str = "../src/platform/tauri/bindings.ts";

/// Every command and event exposed to the UI. TS bindings are generated
/// from this list.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        // The store that sells the subscription, by name, for the screens.
        .constant("STORE_NAME", mail_core::license::store::NAME)
        .commands(collect_commands![
            commands::accounts_list,
            commands::oauth_setup,
            commands::oauth_client_save,
            commands::oauth_client_from_downloads,
            commands::account_add,
            commands::account_add_cancel,
            commands::account_remove,
            commands::data_delete_all,
            commands::threads_list,
            commands::threads_kept,
            commands::nudge_counts,
            commands::nudge_dismiss,
            commands::message_suspicion,
            commands::message_suspicion_dismiss,
            commands::threads_load_older,
            commands::thread_get,
            commands::labels_list,
            commands::unread_counts,
            commands::category_counts,
            commands::message_open,
            commands::message_print,
            commands::message_search_document,
            commands::window_print,
            commands::threads_set_read,
            commands::threads_set_archived,
            commands::threads_set_starred,
            commands::threads_set_important,
            commands::threads_set_trashed,
            commands::threads_set_spam,
            commands::threads_set_muted,
            commands::label_create,
            commands::label_rename,
            commands::label_set_color,
            commands::label_set_sidebar,
            commands::label_set_on_conversations,
            commands::label_palette,
            commands::label_delete,
            commands::threads_change_labels,
            commands::threads_move_to_label,
            commands::threads_undo_move,
            commands::messages_set_read,
            commands::messages_set_trashed,
            commands::messages_change_labels,
            commands::sender_allow_images,
            commands::sender_original_colors,
            commands::text_copy,
            commands::code_copy,
            commands::page_selection_set,
            commands::attachment_open,
            commands::attachment_preview,
            commands::attachment_save,
            commands::attachment_reveal,
            commands::email_image_save,
            commands::email_image_copy,
            commands::email_image_open,
            commands::email_link_open,
            commands::email_link_copy,
            commands::download_reveal,
            commands::message_original,
            commands::message_original_save,
            commands::cache_size,
            commands::settings_defaults,
            commands::cache_clear,
            commands::spam_empty,
            commands::sync_log_reveal,
            commands::identities_list,
            commands::smtp_identities_list,
            commands::smtp_identity_save,
            commands::smtp_identity_remove,
            commands::smtp_identity_test,
            commands::contacts_list,
            commands::contact_photos,
            commands::contact_photo,
            commands::compose_outside_rule,
            commands::message_bcc,
            commands::message_unsubscribe_fill,
            commands::message_unsubscribe,
            commands::subscriptions_list,
            commands::subscriptions_fill,
            import::import_choose,
            import::import_preview,
            import::import_test_run,
            import::import_start,
            import::import_status,
            import::import_pause,
            import::import_resume,
            import::import_relocate,
            import::import_stop,
            import::import_dismiss,
            import::import_skipped,
            import::import_save_email,
            import::import_with_stand_in,
            commands::send_again_source,
            commands::contacts_hide,
            commands::contacts_unhide,
            commands::contacts_hidden,
            commands::templates_list,
            commands::template_create,
            commands::template_update,
            commands::template_duplicate,
            commands::template_delete,
            commands::template_used,
            commands::saved_searches_list,
            commands::saved_search_counts,
            commands::search_is_local,
            commands::saved_search_create,
            commands::saved_search_rename,
            commands::saved_search_set_search,
            commands::saved_search_set_count,
            commands::saved_search_move,
            commands::saved_search_delete,
            commands::saved_search_restore,
            commands::reply_source,
            commands::message_text,
            commands::message_send,
            commands::message_react,
            commands::reaction_emojis,
            commands::draft_save,
            commands::kept_draft_save,
            commands::kept_drafts_list,
            commands::kept_draft_delete,
            commands::draft_delete,
            commands::draft_open,
            commands::draft_discard,
            commands::link_open,
            commands::html_preview,
            commands::quote_preview,
            commands::draft_image_rule,
            commands::editor_images,
            commands::sync_now,
            commands::sync_status_list,
            commands::app_info,
            commands::third_party_notices,
            commands::settings_get,
            commands::settings_set,
            commands::image_cache_size,
            commands::image_cache_clear,
            commands::account_set_color,
            commands::account_set_notifications,
            commands::account_set_notify_about,
            commands::accounts_set_notify_about,
            commands::notify_about_defaults,
            commands::notify_people_get,
            commands::notify_people_add,
            commands::notify_people_remove,
            commands::notify_people_set_written_to,
            commands::wrote_to,
            commands::account_set_in_all,
            commands::account_set_active,
            commands::account_set_writing_style,
            commands::notification_settings_open,
            commands::invite_card,
            commands::invite_answer,
            commands::invite_remove,
            commands::rules_list,
            commands::rule_create,
            commands::rule_update,
            commands::rule_delete,
            commands::rule_match_count,
            commands::signature_set,
            commands::vacation_list,
            commands::vacation_set,
            commands::mailto_take,
            commands::view_request_take,
            commands::notification_opened_take,
            commands::mail_app_default,
            commands::mail_app_make_default,
            commands::open_at_login,
            commands::open_at_login_set,
            commands::open_at_login_settings,
            commands::menu_bar_set,
            commands::menu_bar_update,
            license::license_status,
            license::license_activate,
            license::license_deactivate,
            license::license_open,
            license::license_renew,
            license::route_switch,
            ai::ai_status,
            ai::ai_codex_check,
            ai::ai_codex_accept,
            ai::ai_connect,
            ai::ai_connect_cancel,
            ai::ai_disconnect,
            ai::ai_thread_summary,
            ai::ai_list_summaries,
            ai::ai_write,
            ai::ai_rewrite,
            ai::ai_translate,
            ai::ai_conversation_language,
            ai::ai_translation_languages,
            ai::ai_translation,
            ai::ai_translation_save,
            ai::ai_translation_forget,
            mcp::mcp_setup,
            mcp::mcp_connect_claude_code,
            mcp::mcp_connect_claude_desktop,
            mcp::mcp_log,
            ai::ai_reply_ideas,
            ai::ai_task_fields,
            ai::ai_event_fields,
            tasks::todoist_connect,
            tasks::todoist_connect_cancel,
            tasks::todoist_disconnect,
            tasks::email_task_add,
            tasks::email_task_undo,
            tasks::email_task_send,
            tasks::email_tasks,
            tasks::email_tasks_unsent,
            tasks::email_task_forget,
            tasks::email_task_open,
            email_events::email_event_start,
            email_events::email_event_add,
            email_events::email_event_undo,
            email_events::email_event_send,
            email_events::email_events,
            email_events::email_events_unsent,
            email_events::email_event_forget,
            email_events::email_event_open,
            ai::ai_chatgpt_models,
            ai::ai_cancel,
            ai::ai_usage,
            ai::ai_summaries_clear,
            ai::ai_apple_settings_open,
            updates::update_check,
            updates::update_download,
            updates::update_install,
            updates::whats_new_page,
            updates::whats_new_at_start,
            updates::whats_new_shown,
            startup::startup_problem,
            startup::cache_reset_notice,
            startup::cache_reset_notice_dismiss,
            startup::startup_try_again,
            startup::startup_quit,
        ])
        .events(collect_events![
            SyncStatusEvent,
            SyncProgressEvent,
            MailChangedEvent,
            SubscriptionsFillEvent,
            import::ImportProgressEvent,
            IdentitiesChangedEvent,
            OpenSettingsEvent,
            AccountsChangedEvent,
            MailtoEvent,
            ViewRequestEvent,
            MenuCommandEvent,
            notifications::NotificationOpenedEvent,
            trackpad::TrackpadEvent,
            email_menu::EmailMenuEvent,
            codes::SignInCodeEvent,
            ai::AiTextEvent,
            ai::AiLineSummaryEvent,
            updates::UpdateAvailableEvent,
            updates::UpdateProgressEvent,
            license::LicenseChangedEvent
        ])
        // IDs and millisecond timestamps stay far below 2^53, so plain JS
        // numbers are exact.
        .dangerously_cast_bigints_to_number()
}

pub fn export_bindings(path: &std::path::Path) {
    specta_builder()
        .export(
            specta_typescript::Typescript::default().header("// @ts-nocheck"),
            path,
        )
        .expect("failed to export TypeScript bindings");
}

/// `<app> --mcp` (see `mcp::run_proxy`); returns the exit code.
pub fn run_mcp_proxy() -> i32 {
    mcp::run_proxy()
}

pub fn run() {
    let builder = specta_builder();
    #[cfg(debug_assertions)]
    export_bindings(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(BINDINGS_PATH));

    let mode = mode::Mode::from_args(std::env::args().skip(1));
    // Before GTK starts: an AppImage's own theme would freeze the look.
    #[cfg(target_os = "linux")]
    theme::linux::take_appimage_theme();
    // Before GTK starts too: the name the window gives the desktop, which
    // would be the program's file name. KDE finds the title bar's icon by
    // it, in the menu entry of that name, and the packages name the entry
    // after the product.
    #[cfg(target_os = "linux")]
    gtk::glib::set_prgname(Some(mail_core::brand::NAME));
    // Before any web view is made, which reads it once.
    spelling::check_while_typing();
    // Before any window: the app's ID, which the taskbar icon's menu is
    // kept under (Windows).
    #[cfg(windows)]
    jump_list::take_app_id(mode);
    let app = tauri::Builder::default();
    // Windows and Linux start a second copy for a mailto: link clicked
    // while the app is open, and Linux for every click on the app's
    // launcher: it hands its link over (or just brings the window forward)
    // and quits (must be the first plugin). Not on the Mac, where macOS
    // hands links to the running copy itself and a dev build may run next
    // to the installed one. A clean start runs next to the normal copy, so
    // it doesn't hand over.
    #[cfg(any(windows, target_os = "linux"))]
    let app = if mode.is_normal() {
        app.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let args: Vec<String> = argv.into_iter().skip(1).collect();
            // A folder from the taskbar icon's menu (Windows) brings the
            // window forward itself; with no mailto: link either, the
            // launcher clicked again (Linux) just brings it forward.
            jump_list::open_args(app, &args);
            if !mail_handler::open_args(app, args) {
                keep_running::show_window(app);
            }
        }))
    } else {
        app
    };
    app
        // Remembers the window's position, size and maximized/full-screen
        // state between launches (Rust only: no web permission).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED
                        | tauri_plugin_window_state::StateFlags::FULLSCREEN,
                )
                .with_filename(mode.window_state_file())
                .build(),
        )
        // New-mail notifications, shown from Rust (no web permission).
        .plugin(tauri_plugin_notification::init())
        // The app updating itself (src/updates.rs): Rust only, no web permission.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(mail_handler::MailtoQueue::default())
        .manage(jump_list::ViewRequest::default())
        .manage(notifications::Opened::default())
        .manage(menu::MenuBar::default())
        .manage(ai::AiState::new())
        .manage(login_item::Offered(mode.is_normal()))
        // Closing the window can keep the app running (keep_running.rs).
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                license::came_back();
            }
            keep_running::on_window_event(window, event);
        })
        .register_uri_scheme_protocol(mail_core::mail::links::SCHEME, |ctx, request| {
            links::handle(ctx.app_handle(), &request)
        })
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            mail_handler::events_ready();
            // Windows and Linux pass a mailto: link that launched the app as
            // an argument; Windows also a folder from the taskbar icon's menu,
            // and the menu is written again (it follows the app after an
            // update).
            #[cfg(windows)]
            jump_list::open_args(app.handle(), std::env::args().skip(1));
            #[cfg(any(windows, target_os = "linux"))]
            mail_handler::open_args(app.handle(), std::env::args().skip(1));
            #[cfg(windows)]
            jump_list::write(app.handle(), mode);
            menu::install(app.handle())?;
            trackpad::watch(app.handle());
            tooltips::follow_desktop();
            keep_running::watch_full_screen_exit(app.handle());
            notifications::install(app.handle());
            // Before the mail database and its folders are read or changed
            // (plugins registered above may already have read their own
            // files): a build without its encrypting SQLite stops here.
            mail_core::db::require_cipher()?;
            let dirs = mode::prepare(
                mode,
                mode::Dirs {
                    data: app.path().app_data_dir()?,
                    config: app.path().app_config_dir()?,
                    cache: app.path().app_cache_dir()?,
                    logs: app.path().app_log_dir()?,
                },
            )?;
            // The app's folders, and a Google client file already saved,
            // this user's only (DASA 1.9.1), including ones an earlier
            // version made open. Best effort: the app still starts if a
            // folder's mode can't be changed (one owned by someone else).
            for folder in [&dirs.data, &dirs.config, &dirs.cache, &dirs.logs] {
                let _ = mail_core::owner_only::dir(folder);
            }
            let _ = mail_core::auth::config::make_private(&dirs.config);
            // The mail cache, encrypted with its key from the keychain
            // (mail_core::db::cache). When the keychain doesn't answer, or
            // the cache can't be set aside while another copy has it open,
            // nothing on disk is touched: the window opens to say so, with
            // Try again and Quit, and nothing else starts.
            // Decrypted copies another app was given last run, before
            // anything else can stop the start (a keychain that doesn't
            // answer).
            mail_core::sealed::empty_dir(&dirs.cache.join(state::OPENED_FOLDER));
            let cache_path = mail_core::db::path_in(&dirs.data);
            let opened = match mail_core::db::cache::open_cache(
                &cache_path,
                mode.secrets().as_ref(),
            ) {
                Ok(opened) => opened,
                Err(mail_core::db::cache::CacheError::Keychain(_)) => {
                    app.manage(startup::Startup::stopped(startup::StartupProblem::Keychain));
                    open_window(app, mode)?;
                    return Ok(());
                }
                Err(mail_core::db::cache::CacheError::InUse) => {
                    app.manage(startup::Startup::stopped(startup::StartupProblem::InUse));
                    open_window(app, mode)?;
                    return Ok(());
                }
                Err(mail_core::db::cache::CacheError::Other(e)) => return Err(e.into()),
            };
            app.manage(startup::Startup::opened(opened.reset, cache_path));
            app.manage(startup::HeldCacheLock(opened.lock));
            let still_plain = opened.still_plain;
            let files = opened.files.map(Arc::new);
            let db = Arc::new(opened.db);
            if state::remove_plain_folders(&dirs.cache, still_plain) {
                // The image index listed the plain copies just deleted.
                // This happens once: at later starts they're gone.
                // Best effort: if it fails, a row whose file is gone is
                // forgotten when its email opens, and the image loads live.
                let _ = mail_core::mail::prefetch::clear(
                    &db.conn(),
                    &dirs.cache.join(state::IMAGES_FOLDER),
                );
            }
            let http = mail_core::reqwest::Client::builder()
                .user_agent(format!(
                    "{}/{}",
                    mail_core::brand::NAME,
                    mail_core::brand::VERSION
                ))
                .connect_timeout(mail_core::gmail::client::CONNECT_TIMEOUT)
                .timeout(std::time::Duration::from_secs(60));
            // The demo's made-up Google is on this computer: no proxy.
            // Everything it talks to is Google over HTTPS, so a redirect
            // can't turn a request, its token or its body into plain HTTP.
            // The demo's made-up Google is `http://127.0.0.1`: no proxy,
            // and not HTTPS-only.
            let http = if mode == mode::Mode::Demo {
                http.no_proxy()
            } else {
                http.https_only(true)
            }
            .build()?;
            // Downloaded files of accounts that are gone: what a removal
            // couldn't delete, or something still running then wrote.
            let existing: Vec<mail_core::model::AccountId> =
                mail_core::db::accounts::list(&db.conn())?
                    .iter()
                    .map(|a| a.id)
                    .collect();
            for folder in [state::ATTACHMENTS_FOLDER, state::IMAGES_FOLDER] {
                mail_core::attachments::remove_unlisted_account_folders(
                    &dirs.cache.join(folder),
                    &existing,
                );
            }
            let sync_log = Arc::new(sync_log::SyncLog::open(&dirs.logs));
            if still_plain {
                sync_log.write(
                    mail_core::model::AccountId(0),
                    "Mail cache: another copy of the app is open, so encrypting the cache waits for a start without it",
                );
            }
            db.on_reaction({
                let app = app.handle().clone();
                move |account| {
                    let _ = MailChangedEvent::mail(account).emit(&app);
                }
            });
            let supervisor = Supervisor::new(
                tauri::async_runtime::handle().inner().clone(),
                db.clone(),
                Arc::new(TauriSyncEvents {
                    app: app.handle().clone(),
                    log: sync_log.clone(),
                    db: db.clone(),
                    sign_outs: Default::default(),
                }),
                SyncConfig {
                    images: Some(mail_core::mail::prefetch::Prefetch::new(
                        mail_core::sealed::Sealed::new(
                            dirs.cache.join(state::IMAGES_FOLDER),
                            files.clone(),
                        ),
                    )?),
                    contact_photos: mode != mode::Mode::Demo,
                    ..SyncConfig::default()
                },
                WorkerTiming::default(),
            );
            mail_core::email_tasks::settle_cut_off(&db.conn())?;
            mail_core::email_events::settle_cut_off(&db.conn())?;
            let state = AppState::new(
                db.clone(),
                http,
                mode.secrets(),
                supervisor,
                AppDirs {
                    config: dirs.config,
                    cache: dirs.cache,
                    downloads: app.path().download_dir().ok(),
                    files,
                },
                sync_log,
                Arc::new({
                    let app = app.handle().clone();
                    move || {
                        let _ = AccountsChangedEvent.emit(&app);
                    }
                }),
            );
            let state = if mode == mode::Mode::Demo {
                // The demo's store is always a stand-in
                // (`license::DemoLicense`), so a demo of a build with the
                // paid option never asks the store or opens its pages.
                // `<prefix>_DEMO_PAID=first-run`: the demo starts as a first
                // launch would, with no accounts and the paid option to try.
                // `=ended`: its accounts are on the paid route and the
                // subscription has ended, so their sync is paused.
                // `=update`: they're on it, and this copy must be updated to
                // keep signing in.
                let paid_mode =
                    std::env::var(format!("{}_DEMO_PAID", mail_core::brand::ENV_PREFIX))
                        .unwrap_or_default();
                let first_run = paid_mode == "first-run";
                let ended = paid_mode == "ended";
                let retired = paid_mode == "update";
                let google = start_demo(&db, &state.http, first_run)?;
                if ended || retired {
                    mail_core::db::accounts::set_client_all(
                        &db.conn(),
                        mail_core::auth::paid::PAID_CLIENT,
                    )?;
                }
                let mut state = state.with_demo(google);
                state.demo_first_run = first_run;
                state.demo_client_retired = retired;
                state.demo_license = Some(Arc::new(if ended {
                    license::DemoLicense::ended()
                } else if retired {
                    license::DemoLicense::active()
                } else {
                    license::DemoLicense::new()
                }));
                // `<prefix>_DEMO_SIGN_OUT_AFTER=<seconds>`: the second
                // account's sign-in ends then, to see the sign-out notice.
                state.demo_sign_out = std::env::var(format!(
                    "{}_DEMO_SIGN_OUT_AFTER",
                    mail_core::brand::ENV_PREFIX
                ))
                .ok()
                .and_then(|v| v.parse().ok())
                .map(std::time::Duration::from_secs);
                state
            } else {
                state
            };
            // Before the window first paints, so it opens in the chosen theme.
            let saved = mail_core::settings::load(&db.conn()).unwrap_or_default();
            theme::apply(app.handle(), saved.theme);
            #[cfg(target_os = "linux")]
            {
                theme::linux::watch();
                theme::linux::take_button_layout(app.handle());
            }
            // Summaries the person chose not to keep: forget what an exit that
            // never ran (a crash, a power cut) left behind, before sync, the
            // window or the AI queue can read or write one.
            let _ = mail_core::ai::summaries::forget_unless_kept(&db.conn());
            state.resume_all_accounts()?;
            let secrets_for_license = state.secrets.clone();
            app.manage(state);
            let updates_enabled = mode.is_normal() && !cfg!(debug_assertions);
            app.manage(updates::whats_new_start(updates_enabled, mode == mode::Mode::Demo, &db));
            app.manage(updates::UpdatesEnabled(updates_enabled));
            updates::watch(app.handle().clone());
            sync_demo_changes(app.handle());
            open_window(app, mode)?;
            #[cfg(windows)]
            tray::follow(app.handle(), saved.keep_running);
            // AI apps reach the app through a socket in the normal data
            // folder; another mode's copy leaves it to the normal one.
            if mode.is_normal() {
                mcp::start(app.handle().clone(), db.clone());
            }
            ai::run_line_queue(app.handle().clone());
            watch_other_copies(app.handle().clone(), db.clone());
            // In a clean start too, to try the paid route: it has a license
            // of its own. The demo's store is a stand-in.
            if mode != mode::Mode::Demo {
                license::watch(app.handle().clone(), db.clone(), secrets_for_license.clone());
            }
            badge::watch(app.handle().clone(), db.clone());
            // An import the app was running when it last quit goes on.
            import::resume_interrupted(app.handle());
            // After the plugin restored it: fully on a connected display.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window_place::keep_on_screen(&window);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the app")
        .run(|app, event| {
            // macOS hands over links the app is the default app for.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    mail_handler::open(app, url.as_str());
                }
            }
            // The Dock icon clicked with the window closed (keep_running.rs).
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } = event
            {
                if has_visible_windows {
                    keep_running::keep_shown();
                } else {
                    keep_running::show_window(app);
                }
            }
            if let tauri::RunEvent::Exit = event {
                ai::forget_unkept_summaries(app);
                // Decrypted copies given to other apps (`mail_core::sealed`),
                // after closing Quick Look, which may show one (this runs on
                // the main thread).
                #[cfg(target_os = "macos")]
                quick_look::close_on_main_thread();
                if let Some(state) = app.try_state::<AppState>() {
                    // Kept shut: nothing is written while the app quits.
                    let emptying = state.opened.start_emptying();
                    emptying.empty();
                    std::mem::forget(emptying);
                }
            }
            if let tauri::RunEvent::Ready = event {
                let choice = app
                    .try_state::<AppState>()
                    .and_then(|state| mail_core::settings::load(&state.db.conn()).ok())
                    .and_then(|s| s.app_icon);
                dock::show_at_launch(app_icon::png(choice.as_deref()));
            }
        });
}

/// Starts demo mode's made-up Google and fills the (fresh) database from
/// it before the window opens, so it opens full of mail; for a first-run
/// demo, with no accounts yet.
fn start_demo(
    db: &Db,
    http: &mail_core::reqwest::Client,
    first_run: bool,
) -> mail_core::Result<FakeGoogle> {
    let data = mail_core::demo::DemoData::builtin();
    tauri::async_runtime::block_on(async {
        let google = FakeGoogle::start(data.clone(), mail_core::demo::Timing::default()).await?;
        if first_run {
            mail_core::demo::prepare_empty(db, &data)?;
        } else {
            mail_core::demo::prepare(db, http, &google, &data).await?;
        }
        Ok(google)
    })
}

/// Mail the demo's made-up Google sends (answers, scheduled mail) syncs
/// at once rather than at the next scheduled pass.
fn sync_demo_changes(app: &tauri::AppHandle) {
    let Some(google) = app.state::<AppState>().demo.clone() else {
        return;
    };
    let app = app.clone();
    google.on_change(Arc::new(move |email: &str| {
        let state = app.state::<AppState>();
        let all = mail_core::db::accounts::list(&state.db.conn()).unwrap_or_default();
        let changed: Vec<_> = all
            .iter()
            .filter(|a| a.email == email)
            .map(|a| a.id)
            .collect();
        state.supervisor.sync_now(Some(&changed));
    }));
}

/// The main window, from the config file (where it isn't created by
/// itself, so it opens after the state its first requests need). Outside
/// the normal mode its web storage (saved settings, recent searches) is
/// its own and gone when it quits.
fn open_window(app: &tauri::App, mode: mode::Mode) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or_else(|| tauri::Error::WindowNotFound)?;
    // The dev server, in development only (`navigation::allowed`).
    let dev_url = if tauri::is_dev() {
        app.config().build.dev_url.clone()
    } else {
        None
    };
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .incognito(!mode.is_normal())
        .on_navigation(move |url| navigation::allowed(url, dev_url.as_ref()))
        // A link in the What's new page (`target="_blank"`) opens in the
        // browser. No window is ever opened for it.
        .on_new_window(|url, _features| {
            if navigation::open_in_browser(&url) {
                if let Err(e) = open::that_detached(url.as_str()) {
                    // Only the kind: the launcher's message names the link.
                    eprintln!("could not open a link ({:?})", e.kind());
                }
            }
            tauri::webview::NewWindowResponse::Deny
        })
        // The demo's scheduled mail counts from when the window is up.
        .on_page_load(|webview, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                // No `AppState` when the cache couldn't open: the window
                // shows only that, and there's no demo clock to start.
                if let Some(google) = webview
                    .try_state::<AppState>()
                    .and_then(|state| state.demo.clone())
                {
                    google.start_clock();
                }
            }
        })
        .build()?;
    // Needs the window's web view, so only once it's built: called earlier,
    // it found no window and did nothing.
    email_menu::install(app.handle());
    Ok(())
}

/// Another copy of the app (say a dev build next to the installed app)
/// shares this database and syncs too. Every 2 seconds, if it wrote
/// something, the window refreshes as if this copy had: one cheap SQLite
/// pragma, no file watching.
fn watch_other_copies(app: tauri::AppHandle, db: Arc<Db>) {
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            tick.tick().await;
            if !db.changed_elsewhere().unwrap_or(false) {
                continue;
            }
            let accounts = mail_core::db::accounts::list(&db.conn()).unwrap_or_default();
            for account in accounts {
                let _ = MailChangedEvent::mail(account.id).emit(&app);
                // The other copy may have changed its From addresses (an
                // address with its own mail server, say).
                let _ = IdentitiesChangedEvent {
                    account_id: account.id,
                }
                .emit(&app);
            }
            let _ = AccountsChangedEvent.emit(&app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fails if `bindings.ts` is out of date with the Rust types. Running
    /// this test (or `bun tauri dev`) regenerates the file.
    #[test]
    fn bindings_are_up_to_date() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(BINDINGS_PATH);
        let before = std::fs::read_to_string(&path).unwrap_or_default();
        export_bindings(&path);
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(
            before == after,
            "src/platform/tauri/bindings.ts was out of date and has been regenerated; commit the new file"
        );
    }

    /// The updater's settings that keep it safe, pinned: its key is a public
    /// key (a minisign secret key file would say "secret key" where this says
    /// "public key"), it only talks over https, and an update must carry a
    /// signature made for the version it announces (the manifest isn't signed,
    /// so without this a crafted one could pair a newer number with an older,
    /// genuinely signed release).
    #[test]
    fn the_updater_is_configured_safely() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
        let conf: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let updater = &conf["plugins"]["updater"];
        // Base64 of "untrusted comment: minisign public key".
        assert!(updater["pubkey"]
            .as_str()
            .unwrap()
            .starts_with("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk"));
        let endpoints = updater["endpoints"].as_array().unwrap();
        assert!(!endpoints.is_empty());
        for endpoint in endpoints {
            assert!(endpoint.as_str().unwrap().starts_with("https://"));
        }
        assert_eq!(updater["requireSignedVersion"], true);
        assert!(updater.get("dangerousInsecureTransportProtocol").is_none());
        // Off here: it needs the private key at build time, so the release
        // workflow turns it on and pull-request builds don't need the key.
        assert!(conf["bundle"].get("createUpdaterArtifacts").is_none());
    }

    /// The `ring` crypto library isn't in the build. The updater plugin's own
    /// TLS feature adds it, and its assembly doesn't cross-compile for Windows
    /// ARM64 with cargo-xwin, which is how the release builds Windows on a Mac
    /// runner; native Windows CI doesn't notice. The app's TLS is rustls with
    /// aws-lc-rs already, so the updater's defaults are off (src-tauri/Cargo.toml).
    /// Asks `cargo tree` what is really built: `ring` stays in `Cargo.lock` (and in
    /// `cargo metadata`) as an unused optional dependency of other crates.
    #[test]
    fn the_ring_crypto_library_is_not_in_the_build() {
        let out = std::process::Command::new(env!("CARGO"))
            .args([
                "tree",
                "--locked",
                "--target",
                "all",
                "-e",
                "normal,build",
                "--prefix",
                "none",
            ])
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .unwrap();
        assert!(out.status.success(), "cargo tree failed");
        let tree = String::from_utf8(out.stdout).unwrap();
        assert!(
            !tree.lines().any(|l| l.starts_with("ring v")),
            "`ring` is in the build again: see the comment on this test before accepting it"
        );
    }

    /// Tauri reads the app's name and ID from its own config files, not
    /// `brand.json`, so they're checked to match it.
    #[test]
    fn tauri_config_matches_the_brand() {
        use mail_core::brand;
        let read = |file: &str| -> serde_json::Value {
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file);
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
        };
        let conf = read("tauri.conf.json");
        assert_eq!(
            conf["productName"],
            brand::NAME,
            "tauri.conf.json productName"
        );
        assert_eq!(conf["identifier"], brand::ID, "tauri.conf.json identifier");
        // The version is written once, in package.json; Tauri follows it.
        assert_eq!(
            conf["version"], "../package.json",
            "tauri.conf.json version must point at package.json"
        );
        assert_eq!(
            conf["mainBinaryName"],
            brand::SHORT_NAME,
            "tauri.conf.json mainBinaryName"
        );
        for file in [
            "tauri.conf.json",
            "tauri.windows.conf.json",
            "tauri.linux.conf.json",
        ] {
            for window in read(file)["app"]["windows"].as_array().unwrap() {
                assert_eq!(window["title"], brand::NAME, "{file} window title");
            }
        }
        // The website: the updater fetches from it, and the window may frame
        // its What's new pages (and none of its other pages).
        let endpoint = conf["plugins"]["updater"]["endpoints"][0].as_str().unwrap();
        assert!(
            endpoint.starts_with(&format!("{}/", brand::WEBSITE)),
            "tauri.conf.json updater endpoint is on {}",
            brand::WEBSITE
        );
        for key in ["csp", "devCsp"] {
            let csp = conf["app"]["security"][key].as_str().unwrap();
            let frames: Vec<&str> = csp
                .split(';')
                .find_map(|d| d.trim().strip_prefix("frame-src "))
                .unwrap()
                .split_whitespace()
                .collect();
            let whats_new = format!("{}/whats-new/", brand::WEBSITE);
            assert_eq!(
                frames,
                [
                    "'self'",
                    "email-link:",
                    "http://email-link.localhost",
                    whats_new.as_str()
                ],
                "tauri.conf.json {key}: frames are the app's own, mail links, and the What's new pages only"
            );
        }
    }
}
