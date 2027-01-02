//! A conversation in a window of its own: the window's name, and whether to
//! open one or bring the one already open forward. The window is named after
//! the app's own conversation ID, never a Gmail ID, which is only unique
//! within its account.

use rusqlite::Connection;

use crate::db::query;
use crate::error::Result;
use crate::model::ThreadId;

/// What every conversation window's name starts with. The web side's
/// permissions are given to `conversation-*`
/// (`src-tauri/capabilities/default.json`).
const PREFIX: &str = "conversation-";

/// The name of a conversation's window.
pub fn label(id: ThreadId) -> String {
    format!("{PREFIX}{}", id.0)
}

/// The conversation a window is for, or None for any other window.
pub fn thread_of(window: &str) -> Option<ThreadId> {
    let id = ThreadId(window.strip_prefix(PREFIX)?.parse().ok()?);
    // Only as `label` writes it ("conversation-07" isn't one).
    (label(id) == window).then_some(id)
}

/// The conversation's subject, for its window's title. An error
/// (`NotFound`) when it's gone: deleted, or its account removed or turned
/// off.
pub fn title(conn: &Connection, id: ThreadId) -> Result<String> {
    let subject = query::thread_detail(conn, id)?.thread.subject;
    Ok(if subject.trim().is_empty() {
        "(no subject)".into()
    } else {
        subject
    })
}

/// What opening a conversation in its own window does.
#[derive(Debug, PartialEq, Eq)]
pub enum Opening {
    /// Its window is open already: bring this one forward.
    Show(String),
    New {
        label: String,
        title: String,
    },
}

/// Decides that, given the names of the windows open now. An error when
/// there is no such conversation.
pub fn opening<'a>(
    conn: &Connection,
    mut windows: impl Iterator<Item = &'a str>,
    id: ThreadId,
) -> Result<Opening> {
    let label = label(id);
    if windows.any(|w| w == label) {
        return Ok(Opening::Show(label));
    }
    let title = title(conn, id)?;
    Ok(Opening::New { label, title })
}
