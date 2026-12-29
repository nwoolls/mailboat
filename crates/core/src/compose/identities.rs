//! The addresses mail can be sent from: each account's own address plus
//! the aliases set up in Gmail under "Send mail as" (`settings.sendAs`),
//! and the addresses set up in the app with their own mail server
//! (`crate::smtp`).

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::db::{accounts, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::SendAs;
use crate::gmail::GmailClient;
use crate::model::AccountId;

/// One address compose can use as From.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub account_id: AccountId,
    pub email: String,
    pub name: Option<String>,
    /// The account's own address (not an alias).
    pub is_primary: bool,
    /// Gmail's default From for new mail in this account.
    pub is_default: bool,
    /// HTML signature from Gmail's settings, if any.
    pub signature: Option<String>,
    /// Sent through its own mail server (`crate::smtp`), not by Gmail.
    pub smtp: bool,
}

/// Every account's identities, accounts in sidebar order, each account's
/// default first. An account whose aliases were never fetched still offers
/// its own address.
pub fn list(conn: &Connection) -> Result<Vec<Identity>> {
    let mut stmt = conn.prepare(
        "SELECT account_id, email, display_name, is_primary, is_default, signature
         FROM send_as ORDER BY account_id, is_default DESC, is_primary DESC, sort_order",
    )?;
    let stored: Vec<Identity> = stmt
        .query_map([], |r| {
            Ok(Identity {
                account_id: r.get(0)?,
                email: r.get(1)?,
                name: r.get(2)?,
                is_primary: r.get(3)?,
                is_default: r.get(4)?,
                signature: r.get(5)?,
                smtp: false,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::new();
    for account in accounts::active(conn)? {
        // Gmail leaves the main address's name blank when it's the Google
        // account's own name.
        let mine: Vec<Identity> = stored
            .iter()
            .filter(|i| i.account_id == account.id)
            .map(|i| Identity {
                name: i
                    .name
                    .clone()
                    .or_else(|| i.is_primary.then(|| account.display_name.clone()).flatten()),
                ..i.clone()
            })
            .collect();
        if mine.is_empty() {
            out.push(Identity {
                account_id: account.id,
                email: account.email,
                name: account.display_name,
                is_primary: true,
                is_default: true,
                signature: None,
                smtp: false,
            });
        } else {
            out.extend(mine);
        }
    }
    Ok(with_smtp(out, crate::smtp::list(conn)?))
}

/// Adds the addresses sent through their own server to each account's
/// list. One Gmail also lists (an alias set up before Gmail stopped
/// sending as other providers' addresses) takes its place, keeping Gmail's
/// signature; one made the default in the app goes first and takes the
/// default from Gmail's.
fn with_smtp(gmail: Vec<Identity>, smtp: Vec<crate::smtp::SmtpIdentity>) -> Vec<Identity> {
    let mut out: Vec<Identity> = Vec::with_capacity(gmail.len() + smtp.len());
    let mut accounts: Vec<AccountId> = Vec::new();
    for account in gmail
        .iter()
        .map(|i| i.account_id)
        .chain(smtp.iter().map(|s| s.account_id))
    {
        if !accounts.contains(&account) {
            accounts.push(account);
        }
    }
    for account in accounts {
        let mut mine: Vec<Identity> = gmail
            .iter()
            .filter(|i| i.account_id == account)
            .cloned()
            .collect();
        let chosen = smtp
            .iter()
            .find(|s| s.account_id == account && s.is_default)
            .map(|s| s.email.clone());
        for s in smtp.iter().filter(|s| s.account_id == account) {
            let replaced = mine
                .iter()
                .position(|i| i.email.eq_ignore_ascii_case(&s.email))
                .map(|pos| mine.remove(pos));
            mine.push(Identity {
                account_id: account,
                email: s.email.clone(),
                name: s.name.clone(),
                is_primary: false,
                // Gmail's default stays the default on the address that
                // replaced it, unless one was chosen in the app.
                is_default: s.is_default
                    || (chosen.is_none() && replaced.as_ref().is_some_and(|r| r.is_default)),
                signature: replaced.and_then(|r| r.signature),
                smtp: true,
            });
        }
        if let Some(email) = chosen {
            for i in mine.iter_mut() {
                i.is_default = i.smtp && i.email == email;
            }
        }
        // The default first, as Gmail's list has it.
        if let Some(pos) = mine.iter().position(|i| i.is_default) {
            let default = mine.remove(pos);
            mine.insert(0, default);
        }
        out.extend(mine);
    }
    out
}

/// Replaces an account's identities with what Gmail reported. Aliases
/// still waiting for verification can't send yet, so they're left out.
pub fn store(conn: &mut Connection, account: AccountId, send_as: &[SendAs]) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM send_as WHERE account_id = ?1", [account])?;
    for (order, s) in send_as.iter().enumerate() {
        let verified = s.is_primary
            || s.verification_status
                .as_deref()
                .is_none_or(|v| v == "accepted");
        if !verified {
            continue;
        }
        tx.execute(
            "INSERT OR REPLACE INTO send_as
               (account_id, email, display_name, reply_to, signature, is_primary, is_default, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                account,
                s.send_as_email,
                s.display_name.as_deref().filter(|n| !n.trim().is_empty()),
                s.reply_to_address.as_deref().filter(|r| !r.is_empty()),
                s.signature.as_deref().filter(|sig| !sig.trim().is_empty()),
                s.is_primary,
                s.is_default,
                order as i64,
            ],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Fetches an account's identities from Gmail and stores them.
pub async fn refresh(db: &Db, gmail: &GmailClient, account: AccountId) -> Result<()> {
    let list = gmail.send_as().await?;
    store(&mut db.conn(), account, &list.send_as)
}

/// Whether `email` is one of the account's identities.
pub fn owns(conn: &Connection, account: AccountId, email: &str) -> Result<bool> {
    Ok(list(conn)?
        .iter()
        .any(|i| i.account_id == account && i.email.eq_ignore_ascii_case(email)))
}

/// Gmail's limit on a signature's length (characters of HTML).
pub const SIGNATURE_MAX: usize = 10_000;

/// Changes one address's signature in Gmail and stores what Gmail kept
/// (Gmail cleans signature HTML itself). Empty removes it.
pub async fn set_signature(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    email: &str,
    html: &str,
) -> Result<Option<String>> {
    // Gmail names the address as it spells it.
    let email = list(&db.conn())?
        .into_iter()
        .find(|i| i.account_id == account && i.email.eq_ignore_ascii_case(email))
        .map(|i| i.email)
        .ok_or_else(|| CoreError::NotFound(format!("address {email}")))?;
    let email = email.as_str();
    let html = html.trim();
    if html.chars().count() > SIGNATURE_MAX {
        return Err(CoreError::Invalid(format!(
            "Gmail allows signatures up to {} characters (including formatting); this one is longer.",
            SIGNATURE_MAX
        )));
    }
    let saved = gmail.set_signature(email, html).await.map_err(|e| {
        if e.is_missing_scope() {
            CoreError::Invalid(
                concat!(
                    "Sign in to this account again (Settings → Accounts) so ",
                    env!("BRAND_NAME"),
                    " can change its signatures."
                )
                .into(),
            )
        } else {
            e
        }
    })?;
    let signature = saved.signature.filter(|s| !s.trim().is_empty());
    let updated = db.conn().execute(
        "UPDATE send_as SET signature = ?3 WHERE account_id = ?1 AND email = ?2",
        params![account, email, signature],
    )?;
    // Addresses never fetched yet: fetch them all now.
    if updated == 0 {
        refresh(db, gmail, account).await?;
    }
    Ok(signature)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::smtp::{Security, SmtpIdentity};

    fn gmail(email: &str, is_default: bool, signature: Option<&str>) -> Identity {
        Identity {
            account_id: AccountId(1),
            email: email.into(),
            name: None,
            is_primary: email == "maya@x.example",
            is_default,
            signature: signature.map(Into::into),
            smtp: false,
        }
    }

    fn own(id: i64, email: &str, is_default: bool) -> SmtpIdentity {
        SmtpIdentity {
            id,
            account_id: AccountId(1),
            email: email.into(),
            name: None,
            reply_to: None,
            host: "smtp.studio.example".into(),
            port: 465,
            security: Security::Tls,
            username: "maya".into(),
            is_default,
            password_ref: String::new(),
        }
    }

    fn summary(list: &[Identity]) -> Vec<(&str, bool, bool, Option<&str>)> {
        list.iter()
            .map(|i| {
                (
                    i.email.as_str(),
                    i.is_default,
                    i.smtp,
                    i.signature.as_deref(),
                )
            })
            .collect()
    }

    #[test]
    fn an_address_that_replaces_gmails_alias_keeps_its_signature_and_default() {
        let list = with_smtp(
            vec![
                gmail("maya@x.example", false, None),
                gmail("maya@studio.example", true, Some("<p>Maya</p>")),
            ],
            vec![own(1, "MAYA@studio.example", false)],
        );
        assert_eq!(
            summary(&list),
            [
                ("MAYA@studio.example", true, true, Some("<p>Maya</p>")),
                ("maya@x.example", false, false, None),
            ]
        );
    }

    #[test]
    fn a_default_chosen_in_the_app_is_the_only_one() {
        let list = with_smtp(
            vec![
                gmail("maya@studio.example", true, None),
                gmail("maya@x.example", false, None),
            ],
            vec![
                own(1, "maya@studio.example", false),
                own(2, "hello@studio.example", true),
            ],
        );
        assert_eq!(
            summary(&list),
            [
                ("hello@studio.example", true, true, None),
                ("maya@x.example", false, false, None),
                ("maya@studio.example", false, true, None),
            ]
        );
    }

    #[test]
    fn an_account_gmail_listed_nothing_for_still_gets_its_addresses() {
        let list = with_smtp(vec![], vec![own(1, "maya@studio.example", false)]);
        assert_eq!(summary(&list), [("maya@studio.example", false, true, None)]);
    }
}
