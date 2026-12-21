//! The app's side of the MCP server for AI apps (`mail_core::mcp`):
//! listening while the app runs, the `--mcp` proxy mode, and Settings →
//! AI → AI apps (connecting Claude, the request log).

use std::path::PathBuf;
use std::sync::Arc;

use mail_core::ai::process;
use mail_core::db::Db;
use mail_core::gmail::GmailClient;
use mail_core::mcp::{self, log::McpLogPage, setup, Host};
use mail_core::model::AccountId;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

use crate::error::{AppError, CmdResult};
use crate::events::MailChangedEvent;
use crate::state::AppState;

struct AppHost {
    app: AppHandle,
}

impl Host for AppHost {
    fn gmail(&self, account: AccountId) -> mail_core::error::Result<GmailClient> {
        self.app.state::<AppState>().gmail_for(account)
    }

    fn draft_saved(&self, account: AccountId, other_mail_changed: bool) {
        let event = if other_mail_changed {
            MailChangedEvent::mail(account)
        } else {
            MailChangedEvent::drafts(account)
        };
        let _ = event.emit(&self.app);
    }

    fn mail_changed(&self, account: AccountId) {
        let _ = MailChangedEvent::mail(account).emit(&self.app);
    }
}

/// Serves AI apps for as long as the app runs. Only answers for accounts
/// turned on in Settings; with none, every request says so.
pub fn start(app: AppHandle, db: Arc<Db>) {
    let Some(socket) = mcp::socket_path() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        let host = Arc::new(AppHost { app: app.clone() });
        if let Err(e) = mcp::listen(&socket, db, host).await {
            app.state::<AppState>()
                .sync_log
                .write(AccountId(0), &format!("MCP server stopped: {e}"));
        }
    });
}

/// `<app> --mcp`, started by an AI app: passes its requests to the
/// running the app. Nothing but MCP may go to stdout.
pub fn run_proxy() -> i32 {
    let Some(socket) = mcp::socket_path() else {
        eprintln!(
            "{}'s MCP server isn't available on this system yet.",
            mail_core::brand::NAME
        );
        return 1;
    };
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("--mcp: {e}");
            return 1;
        }
    };
    match runtime.block_on(mcp::proxy::run(socket)) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("--mcp: {e}");
            1
        }
    }
}

fn fail(message: impl Into<String>) -> AppError {
    mail_core::CoreError::Other(message.into()).into()
}

/// The program AI apps start. Tauri's `current_binary`, not
/// `current_exe`: from an AppImage, the running program is inside a
/// mount that goes away when the app quits, so the saved command must
/// name the AppImage itself.
fn program(app: &AppHandle) -> CmdResult<String> {
    let exe = tauri::process::current_binary(&app.env()).map_err(|e| fail(e.to_string()))?;
    Ok(exe.to_string_lossy().into_owned())
}

/// How AI apps connect, for Settings.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpSetup {
    /// What AI apps start (this app, with `--mcp`).
    pub program: String,
    /// The same as a command for Terminal (Claude Code).
    pub claude_code_command: String,
    /// Claude Code is installed (its `claude` command was found).
    pub claude_code_installed: bool,
    /// Claude Code already starts the app.
    pub claude_code_connected: bool,
    /// Claude Desktop's config already starts the app.
    pub claude_desktop_connected: bool,
}

/// Claude Code: installed on its own, or the copy inside the Claude app
/// (as for Claude as an AI provider, `ai::apps`).
fn claude() -> Option<PathBuf> {
    process::find_program("claude").or_else(mail_core::ai::apps::claude)
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_setup(app: AppHandle) -> CmdResult<McpSetup> {
    let program = program(&app)?;
    let claude = claude();
    let claude_code_connected = match &claude {
        Some(c) => process::run_quick(c, &["mcp", "get", setup::SERVER_NAME])
            .await
            .map(|(ok, out, _)| ok && out.contains(&program))
            .unwrap_or(false),
        None => false,
    };
    let desktop = setup::claude_desktop_config().and_then(|p| std::fs::read_to_string(p).ok());
    Ok(McpSetup {
        claude_code_command: format!("claude {}", setup::claude_code_args(&program).join(" ")),
        claude_code_installed: claude.is_some(),
        claude_code_connected,
        claude_desktop_connected: setup::has_server(desktop.as_deref(), &program),
        program,
    })
}

/// Adds the app to Claude Code for every project (`claude mcp add`).
#[tauri::command]
#[specta::specta]
pub async fn mcp_connect_claude_code(app: AppHandle) -> CmdResult<()> {
    let program = program(&app)?;
    let claude = claude().ok_or_else(|| fail("Claude Code isn't installed."))?;
    // An older entry (another build of the app) is replaced.
    let _ = process::run_quick(
        &claude,
        &["mcp", "remove", "--scope", "user", setup::SERVER_NAME],
    )
    .await;
    let args = setup::claude_code_args(&program);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (ok, out, err) = process::run_quick(&claude, &args).await?;
    if !ok {
        return Err(fail(format!(
            "Claude Code said: {}",
            if err.trim().is_empty() {
                out.trim()
            } else {
                err.trim()
            }
        )));
    }
    Ok(())
}

/// Adds the app to Claude Desktop's config (it needs restarting to see it).
#[tauri::command]
#[specta::specta]
pub fn mcp_connect_claude_desktop(app: AppHandle) -> CmdResult<()> {
    let config = setup::claude_desktop_config()
        .ok_or_else(|| fail("Claude Desktop's settings weren't found."))?;
    setup::add_to_claude_desktop(&config, &program(&app)?)?;
    Ok(())
}

/// What AI apps asked for, newest first: a page of `limit` after `offset`.
#[tauri::command]
#[specta::specta]
pub fn mcp_log(state: State<'_, AppState>, offset: u32, limit: u32) -> CmdResult<McpLogPage> {
    Ok(mcp::log::recent(&state.db.conn(), offset, limit.min(500))?)
}
