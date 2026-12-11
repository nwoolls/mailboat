//! Mute: the app's own, since Gmail's API has none (it refuses Gmail's
//! MUTED label, and refuses a user label named "Muted" too).
//!
//! A muted conversation carries a user label of the app's (`LABEL`) in its
//! account, so Gmail's own apps show it and removing the label there
//! unmutes it. Muting also archives it, as Gmail's Mute does. While the app
//! runs, each sync archives the replies that arrive in a muted conversation
//! before any notification is shown (`archive_arrivals`); one that arrived
//! while the app was closed is caught by the first sync after it opens.
//! As in Gmail, a reply sent to the person alone, or one that puts them
//! back in To or Cc, stays in the Inbox and notifies (`comes_back`).
//!
//! Nothing about it is kept on the computer that Gmail can't see: the
//! label is the whole of it (owner's rules for features that work only
//! while the app runs, 2026-12-10).

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::{store, Db};
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;
use crate::model::{AccountId, Address, ThreadId};

/// The label's name. Gmail keeps "Muted" for itself, and the app's name
/// says where the label came from in any other mail app (owner,
/// 2026-12-11). Written "Name: Muted", as other apps' labels are, so it
/// stays one label rather than a folder in a folder over IMAP.
pub const LABEL: &str = concat!(env!("BRAND_NAME"), ": Muted");

/// The Gmail ID of the account's mute label, if the cache has it.
pub fn label_gmail_id(conn: &Connection, account: AccountId) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT gmail_label_id FROM labels
             WHERE account_id = ?1 AND kind = 'user' AND name = ?2",
            params![account, LABEL],
            |r| r.get(0),
        )
        .optional()?)
}

/// The account's mute label, made the first time something is muted there.
/// One made meanwhile in Gmail (another copy of the app, or by hand) that
/// the cache hasn't seen yet is found by reading the labels again.
pub async fn ensure_label(db: &Db, gmail: &GmailClient, account: AccountId) -> Result<String> {
    if let Some(id) = label_gmail_id(&db.conn(), account)? {
        return Ok(id);
    }
    match crate::labels::create(db, gmail, account, LABEL).await {
        Ok(label) => Ok(label.gmail_label_id),
        Err(e) => {
            crate::sync::engine::refresh_labels(db, gmail, account).await?;
            let found = label_gmail_id(&db.conn(), account)?;
            found.ok_or(e)
        }
    }
}

/// One email of a muted conversation, as the rule reads it.
#[derive(Debug, Clone)]
struct Email {
    from: String,
    to_cc: Vec<String>,
    draft: bool,
}

/// Whether a new email in a muted conversation stays in the Inbox, as in
/// Gmail: it's sent to the person alone, or it puts them in To or Cc when
/// the email before it in the conversation didn't (they weren't on it, and
/// didn't send it: a reply to their own email isn't "added again").
fn comes_back(own: &[String], email: &Email, before: Option<&Email>) -> bool {
    let mine = |a: &String| own.iter().any(|o| o.eq_ignore_ascii_case(a));
    let to_me = email.to_cc.iter().any(mine);
    if to_me && email.to_cc.iter().all(mine) {
        return true;
    }
    match before {
        Some(b) => to_me && !b.to_cc.iter().any(mine) && !mine(&b.from),
        None => false,
    }
}

fn emails(json: &str) -> Vec<String> {
    serde_json::from_str::<Vec<Address>>(json)
        .unwrap_or_default()
        .into_iter()
        .map(|a| a.email)
        .filter(|e| !e.is_empty())
        .collect()
}

/// The account's own addresses: its main one and its "Send mail as" ones.
fn own_addresses(conn: &Connection, account: AccountId) -> Result<Vec<String>> {
    Ok(crate::compose::identities::list(conn)?
        .into_iter()
        .filter(|i| i.account_id == account)
        .map(|i| i.email)
        .collect())
}

/// Of these just-added emails (Gmail IDs), the conversations to archive:
/// emails in the Inbox, in a conversation with the mute label, that
/// aren't the person's own and don't come back (`comes_back`). With each,
/// the emails that put it there.
fn to_archive(
    conn: &Connection,
    account: AccountId,
    added: &[String],
) -> Result<BTreeMap<ThreadId, (String, Vec<String>)>> {
    let mut out: BTreeMap<ThreadId, (String, Vec<String>)> = BTreeMap::new();
    if added.is_empty() {
        return Ok(out);
    }
    let Some(label) = label_gmail_id(conn, account)? else {
        return Ok(out);
    };
    let own = own_addresses(conn, account)?;
    let has = |l: &str| {
        format!(
            "EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                     WHERE ml.message_id = m.id AND l.gmail_label_id = '{l}')"
        )
    };
    let mut new_in_inbox = conn.prepare(&format!(
        "SELECT m.id, m.thread_id, t.gmail_thread_id, m.gmail_message_id
         FROM messages m JOIN threads t ON t.id = m.thread_id
         WHERE m.account_id = ?1 AND m.gmail_message_id = ?2
           AND {} AND NOT {} AND NOT {}
           AND EXISTS (SELECT 1 FROM messages o
             JOIN message_labels ml ON ml.message_id = o.id
             JOIN labels l ON l.id = ml.label_id
             WHERE o.thread_id = m.thread_id AND l.gmail_label_id = ?3)",
        has("INBOX"),
        has("SENT"),
        has("DRAFT"),
    ))?;
    let mut thread_emails = conn.prepare(&format!(
        "SELECT m.id, m.from_email, m.to_json, m.cc_json, {}
         FROM messages m WHERE m.thread_id = ?1 ORDER BY m.internal_date, m.id",
        has("DRAFT"),
    ))?;
    for gmail_id in added {
        let found: Option<(i64, ThreadId, String, String)> = new_in_inbox
            .query_row(params![account, gmail_id, label], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })
            .optional()?;
        let Some((message, thread, gmail_thread, gmail_message)) = found else {
            continue;
        };
        let rows: Vec<(i64, Email)> = thread_emails
            .query_map([thread], |r| {
                let to: String = r.get(2)?;
                let cc: String = r.get(3)?;
                Ok((
                    r.get(0)?,
                    Email {
                        from: r.get(1)?,
                        to_cc: emails(&to).into_iter().chain(emails(&cc)).collect(),
                        draft: r.get(4)?,
                    },
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let Some(at) = rows.iter().position(|(id, _)| *id == message) else {
            continue;
        };
        let before = rows[..at]
            .iter()
            .rev()
            .find(|(_, e)| !e.draft)
            .map(|(_, e)| e);
        if comes_back(&own, &rows[at].1, before) {
            continue;
        }
        out.entry(thread)
            .or_insert_with(|| (gmail_thread, Vec::new()))
            .1
            .push(gmail_message);
    }
    Ok(out)
}

/// Archives the muted conversations these just-added emails (Gmail IDs)
/// arrived in, in Gmail and in the cache, and answers with the emails it
/// archived, so they don't notify. A conversation Gmail refuses stays in
/// the Inbox and notifies as any other: muting only ever waits.
pub async fn archive_arrivals(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    added: &[String],
) -> Result<Vec<String>> {
    let threads = to_archive(&db.conn(), account, added)?;
    let mut archived = Vec::new();
    for (thread, (gmail_thread, messages)) in threads {
        if gmail
            .modify_thread(&gmail_thread, &[], &["INBOX"])
            .await
            .is_err()
        {
            continue;
        }
        match store::set_thread_label(&mut db.conn(), thread, "INBOX", false) {
            Ok(()) | Err(CoreError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
        archived.extend(messages);
    }
    Ok(archived)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn email(from: &str, to_cc: &[&str]) -> Email {
        Email {
            from: from.into(),
            to_cc: to_cc.iter().map(|s| s.to_string()).collect(),
            draft: false,
        }
    }

    const ME: &str = "maya@x.example";

    fn own() -> Vec<String> {
        vec![ME.into(), "maya.chen@example.com".into()]
    }

    #[test]
    fn the_label_carries_the_apps_name() {
        assert_eq!(LABEL, format!("{}: Muted", crate::brand::NAME));
    }

    #[test]
    fn a_reply_to_everyone_stays_muted() {
        let before = email("priya@x.example", &[ME, "jordan@x.example"]);
        let reply = email("jordan@x.example", &[ME, "priya@x.example"]);
        assert!(!comes_back(&own(), &reply, Some(&before)));
    }

    #[test]
    fn an_email_to_the_person_alone_comes_back() {
        let before = email("priya@x.example", &[ME, "jordan@x.example"]);
        // Any of the account's own addresses, in any case.
        let reply = email("jordan@x.example", &["Maya.Chen@example.com"]);
        assert!(comes_back(&own(), &reply, Some(&before)));
    }

    #[test]
    fn being_put_back_in_to_or_cc_comes_back() {
        let before = email("priya@x.example", &["jordan@x.example"]);
        let reply = email("jordan@x.example", &["priya@x.example", ME]);
        assert!(comes_back(&own(), &reply, Some(&before)));
    }

    #[test]
    fn a_reply_to_the_persons_own_email_stays_muted() {
        let before = email(ME, &["priya@x.example", "jordan@x.example"]);
        let reply = email("priya@x.example", &[ME, "jordan@x.example"]);
        assert!(!comes_back(&own(), &reply, Some(&before)));
    }

    #[test]
    fn an_email_not_to_the_person_stays_muted() {
        // Sent to a mailing list, or with the person in Bcc.
        let before = email("priya@x.example", &["team@x.example"]);
        let reply = email("jordan@x.example", &["team@x.example"]);
        assert!(!comes_back(&own(), &reply, Some(&before)));
        assert!(!comes_back(&own(), &email("jordan@x.example", &[]), None));
    }
}
