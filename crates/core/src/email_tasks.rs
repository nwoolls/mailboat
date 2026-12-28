//! Tasks made from emails: what the form asks for, the wait in which Undo
//! can still stop one, and the line an email shows afterwards.
//!
//! The form's task is saved here first (`add`), and goes to the task app
//! (`todoist`) a few seconds later (`send`), once Undo is over: the app may
//! only add tasks, so it couldn't take one back. Saved, so quitting in
//! between doesn't lose it: the next start sends it (`unsent`). One that
//! wasn't added, or may have been, stays here until the person has sent its
//! form again or closed it. It's never sent again on its own.
//!
//! What's kept is only for the line on the email. The app can't read the
//! task app, so it doesn't know what became of the task there.

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{accounts, now_millis, store, Db};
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

/// The tasks not in the task app that are still to be dealt with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnsentEmailTasks {
    /// Still to send, oldest first.
    pub waiting: Vec<EmailTaskId>,
    /// To ask the person about, oldest first.
    pub refused: Vec<RefusedEmailTask>,
}

/// A task that wasn't added, or may not have been.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RefusedEmailTask {
    pub id: EmailTaskId,
    pub task: NewEmailTask,
    pub thread_id: ThreadId,
    /// Why, for people.
    pub error: String,
}

const CUT_OFF: &str = "This may already be in Todoist. Check there before adding it again.";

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

/// Saves a task for `send` to take to `app`. `replaces`: the refused one
/// whose form this comes from.
pub fn add(
    conn: &Connection,
    app: TaskApp,
    task: &NewEmailTask,
    replaces: Option<EmailTaskId>,
) -> Result<EmailTask> {
    let title = task.title.trim();
    if title.is_empty() {
        return Err(CoreError::Invalid("The task needs a title.".into()));
    }
    if title.chars().count() > todoist::MAX_TITLE {
        return Err(CoreError::Invalid("The title is too long.".into()));
    }
    if let Some(due) = &task.due {
        due.parse::<jiff::civil::Date>()
            .map_err(|_| CoreError::Invalid("The due date isn’t a date.".into()))?;
    }
    let (account, gmail_id) = store::message_gmail_ref(conn, task.message_id)?;
    let email = accounts::get(conn, account)?.email;
    let link = task.link.then(|| gmail_link(&email, &gmail_id));
    if with_link(task.notes.trim(), link).chars().count() > todoist::MAX_NOTES {
        return Err(CoreError::Invalid("The notes are too long.".into()));
    }
    let tx = conn.unchecked_transaction()?;
    if let Some(id) = replaces {
        forget(&tx, id)?;
    }
    tx.execute(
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
    let id = EmailTaskId(tx.last_insert_rowid());
    tx.commit()?;
    Ok(EmailTask {
        id,
        app,
        title: title.into(),
        due: task.due.clone(),
        can_open: false,
    })
}

/// The notes as they're sent, ending with the link.
pub(crate) fn with_link(notes: &str, link: Option<String>) -> String {
    match link {
        Some(link) if notes.is_empty() => link,
        Some(link) => format!("{notes}\n\n{link}"),
        None => notes.into(),
    }
}

/// Drops a task that hasn't been sent; false when it's too late for that.
pub fn undo(conn: &Connection, id: EmailTaskId) -> Result<bool> {
    Ok(conn.execute(
        "DELETE FROM email_tasks WHERE id = ?1 AND state = 'waiting'",
        [id],
    )? > 0)
}

/// Takes a saved task to the task app. One that isn't added stays, with the
/// reason, for `unsent` to give to the window.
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
    let (title, due, notes, link, gmail_id, email) = task;
    let notes = with_link(&notes, link.then(|| gmail_link(&email, &gmail_id)));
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
            let state = match e {
                CoreError::MaybeSent(_) => "unsure",
                _ => "failed",
            };
            conn.execute(
                "UPDATE email_tasks SET state = ?2, error = ?3 WHERE id = ?1",
                params![id, state, e.to_string()],
            )?;
            Err(e)
        }
    }
}

/// Forgets a refused task: its form was closed.
pub fn forget(conn: &Connection, id: EmailTaskId) -> Result<()> {
    conn.execute(
        "DELETE FROM email_tasks WHERE id = ?1 AND state IN ('failed', 'unsure')",
        [id],
    )?;
    Ok(())
}

/// At the app's start, before anything is sent: a task the last run was
/// sending when it ended may be in the task app.
pub fn settle_cut_off(conn: &Connection) -> Result<()> {
    conn.execute(
        "UPDATE email_tasks SET state = 'unsure', error = ?1 WHERE state = 'sending'",
        [CUT_OFF],
    )?;
    Ok(())
}

/// The tasks made from an email, oldest first, without the refused ones.
pub fn for_message(conn: &Connection, message: MessageId) -> Result<Vec<EmailTask>> {
    let (account, gmail_id) = store::message_gmail_ref(conn, message)?;
    let mut stmt = conn.prepare(
        "SELECT id, title, due, state = 'added' AND app_task_id IS NOT NULL
         FROM email_tasks WHERE account_id = ?1 AND gmail_message_id = ?2
           AND state NOT IN ('failed', 'unsure') ORDER BY id",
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

/// What is still to be dealt with. One on its way now isn't: a window that
/// reloads meanwhile must leave it alone. A refused one whose email isn't in
/// the cache is left out until it is again, as its form is about that email.
pub fn unsent(conn: &Connection) -> Result<UnsentEmailTasks> {
    let waiting = conn
        .prepare("SELECT id FROM email_tasks WHERE state = 'waiting' ORDER BY id")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let refused = conn
        .prepare(
            "SELECT t.id, m.id, t.title, t.due, t.notes, t.link, t.error, m.thread_id
             FROM email_tasks t
             JOIN messages m ON m.account_id = t.account_id AND m.gmail_message_id = t.gmail_message_id
             WHERE t.state IN ('failed', 'unsure') ORDER BY t.id",
        )?
        .query_map([], |r| {
            Ok(RefusedEmailTask {
                id: r.get(0)?,
                task: NewEmailTask {
                    message_id: r.get(1)?,
                    title: r.get(2)?,
                    due: r.get(3)?,
                    notes: r.get(4)?,
                    link: r.get(5)?,
                },
                error: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                thread_id: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(UnsentEmailTasks { waiting, refused })
}
