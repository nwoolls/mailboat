//! Tasks made from emails: what the form asks for, the wait in which Undo
//! can still stop one, and the line an email shows afterwards.
//!
//! The form's task is saved here first (`add`), and goes to the task app
//! (`todoist`) a few seconds later (`send`), once Undo is over: the app may
//! only add tasks, so it couldn't take one back. Saved, so quitting in
//! between doesn't lose it: the next start sends it (`unsent`). One whose
//! sending was cut off may have arrived, so it's never sent again on its own.
//!
//! What's kept is only for the line on the email. The app can't read the
//! task app, so it doesn't know what became of the task there.

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{now_millis, store, Db};
use crate::error::{CoreError, Result};
use crate::model::{EmailTaskId, MessageId, ThreadId};
use crate::settings::TaskApp;
use crate::todoist::{self, Todoist};

/// A task as the form has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewEmailTask {
    pub message_id: MessageId,
    pub title: String,
    /// `YYYY-MM-DD`.
    pub due: Option<String>,
    pub notes: String,
    /// End the notes with a link to the email in Gmail.
    pub link: bool,
}

/// A task as its email shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmailTask {
    pub id: EmailTaskId,
    pub app: TaskApp,
    pub title: String,
    pub due: Option<String>,
    /// It is in the task app, and can be opened there. Until then it waits
    /// out its Undo, or is on its way.
    pub can_open: bool,
}

/// A task from an earlier run that never got its answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnsentEmailTask {
    pub id: EmailTaskId,
    pub task: NewEmailTask,
    pub thread_id: ThreadId,
    /// The app quit while the task app was being asked: it may be there.
    pub maybe_added: bool,
}

/// Where tasks go: the person's own task app, or the demo's made-up one,
/// which asks nothing of anyone.
pub enum Target<'a> {
    Todoist(&'a Todoist),
    Demo,
}

/// The address that opens an email in Gmail, in the account it's in: the
/// browser may be signed in to several.
pub fn gmail_link(account_email: &str, gmail_message_id: &str) -> String {
    format!(
        "https://mail.google.com/mail/u/?authuser={}#all/{}",
        utf8_percent_encode(account_email, NON_ALPHANUMERIC),
        utf8_percent_encode(gmail_message_id, NON_ALPHANUMERIC),
    )
}

/// Saves a task for `send` to take to `app`.
pub fn add(conn: &Connection, app: TaskApp, task: &NewEmailTask) -> Result<EmailTask> {
    let title = task.title.trim();
    if title.is_empty() {
        return Err(CoreError::Invalid("The task needs a title.".into()));
    }
    if title.chars().count() > todoist::MAX_TITLE {
        return Err(CoreError::Invalid("The title is too long.".into()));
    }
    if task.notes.chars().count() > todoist::MAX_NOTES {
        return Err(CoreError::Invalid("The notes are too long.".into()));
    }
    if let Some(due) = &task.due {
        due.parse::<jiff::civil::Date>()
            .map_err(|_| CoreError::Invalid("The due date isn’t a date.".into()))?;
    }
    let (account, gmail_id) = store::message_gmail_ref(conn, task.message_id)?;
    conn.execute(
        "INSERT INTO email_tasks
           (account_id, gmail_message_id, app, title, due, notes, link, state, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'waiting', ?8)",
        params![
            account,
            gmail_id,
            app.as_str(),
            title,
            task.due,
            task.notes.trim(),
            task.link,
            now_millis()
        ],
    )?;
    Ok(EmailTask {
        id: EmailTaskId(conn.last_insert_rowid()),
        app,
        title: title.into(),
        due: task.due.clone(),
        can_open: false,
    })
}

/// Drops a task that hasn't been sent; false when it's too late for that.
pub fn undo(conn: &Connection, id: EmailTaskId) -> Result<bool> {
    Ok(conn.execute(
        "DELETE FROM email_tasks WHERE id = ?1 AND state = 'waiting'",
        [id],
    )? > 0)
}

/// Takes a saved task to the task app. One that isn't added is forgotten
/// here: the window has it, and opens its form again with the reason.
pub async fn send(db: &Db, target: Target<'_>, id: EmailTaskId) -> Result<()> {
    let task = {
        let conn = db.conn();
        let taken = conn.execute(
            "UPDATE email_tasks SET state = 'sending' WHERE id = ?1 AND state = 'waiting'",
            [id],
        )?;
        if taken == 0 {
            return Err(CoreError::NotFound("That task was already sent.".into()));
        }
        conn.query_row(
            "SELECT t.title, t.due, t.notes, t.link, t.gmail_message_id, a.email
             FROM email_tasks t JOIN accounts a ON a.id = t.account_id WHERE t.id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, bool>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )?
    };
    let (title, due, mut notes, link, gmail_id, email) = task;
    if link {
        if !notes.is_empty() {
            notes.push_str("\n\n");
        }
        notes.push_str(&gmail_link(&email, &gmail_id));
    }
    let added = match target {
        Target::Todoist(todoist) => todoist.add(&title, &notes, due.as_deref()).await,
        Target::Demo => Ok(Some("demo".into())),
    };
    let conn = db.conn();
    match added {
        Ok(app_id) => {
            conn.execute(
                "UPDATE email_tasks SET state = 'added', app_task_id = ?2, notes = '' WHERE id = ?1",
                params![id, app_id],
            )?;
            Ok(())
        }
        Err(e) => {
            forget(&conn, id)?;
            Err(e)
        }
    }
}

/// Forgets a task here (one in the task app stays there).
pub fn forget(conn: &Connection, id: EmailTaskId) -> Result<()> {
    conn.execute("DELETE FROM email_tasks WHERE id = ?1", [id])?;
    Ok(())
}

/// The tasks made from an email, oldest first.
pub fn for_message(conn: &Connection, message: MessageId) -> Result<Vec<EmailTask>> {
    let (account, gmail_id) = store::message_gmail_ref(conn, message)?;
    let mut stmt = conn.prepare(
        "SELECT id, title, due, state = 'added' AND app_task_id IS NOT NULL
         FROM email_tasks WHERE account_id = ?1 AND gmail_message_id = ?2 ORDER BY id",
    )?;
    let tasks = stmt
        .query_map(params![account, gmail_id], |r| {
            Ok(EmailTask {
                id: r.get(0)?,
                app: TaskApp::Todoist,
                title: r.get(1)?,
                due: r.get(2)?,
                can_open: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(tasks)
}

/// The address of a task in the task app.
pub fn url(conn: &Connection, id: EmailTaskId) -> Result<String> {
    let app_id: Option<String> = conn
        .query_row(
            "SELECT app_task_id FROM email_tasks WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    app_id
        .and_then(|id| todoist::task_url(&id))
        .ok_or_else(|| CoreError::NotFound("That task can’t be opened.".into()))
}

/// What an earlier run left unsent, oldest first. One whose email is no
/// longer in the cache is left out until it is again.
pub fn unsent(conn: &Connection) -> Result<Vec<UnsentEmailTask>> {
    let mut stmt = conn.prepare(
        "SELECT t.id, m.id, t.title, t.due, t.notes, t.link, t.state = 'sending', m.thread_id
         FROM email_tasks t
         JOIN messages m ON m.account_id = t.account_id AND m.gmail_message_id = t.gmail_message_id
         WHERE t.state <> 'added' ORDER BY t.id",
    )?;
    let tasks = stmt
        .query_map([], |r| {
            Ok(UnsentEmailTask {
                id: r.get(0)?,
                task: NewEmailTask {
                    message_id: r.get(1)?,
                    title: r.get(2)?,
                    due: r.get(3)?,
                    notes: r.get(4)?,
                    link: r.get(5)?,
                },
                maybe_added: r.get(6)?,
                thread_id: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(tasks)
}
