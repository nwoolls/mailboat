//! Sending through the person's own mail server (SMTP), for an address
//! Gmail can't send as (Gmail's web and mobile apps drop "Send as" for
//! other providers' addresses in January 2027; roadmap, "Send from your
//! own address through its own mail server").
//!
//! Each address belongs to a Gmail account. A message sent from it goes
//! to its server (`transport`), and the same message is then put in that
//! Gmail account's Sent (`sent_copy`), so Gmail keeps the conversation as
//! if Gmail had sent it. The address's settings are in the database; its
//! password is in the keychain only, never in the database or a file.

pub mod sent_copy;
mod transport;

#[cfg(test)]
mod send_tests;
#[cfg(test)]
mod test_server;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::auth::tokens::SecretStore;
use crate::compose::mime::{one_line, valid_email};
use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};
use crate::model::AccountId;

pub use transport::{envelope, send, without_bcc, Server};

/// How the connection to the server is encrypted. There is no choice
/// without encryption: the password and the mail never cross the network
/// in the clear.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    /// TLS from the first byte (usually port 465).
    Tls,
    /// A plain connection that must switch to TLS (`STARTTLS`) before
    /// anything else is said (usually port 587). A server that doesn't
    /// offer it is refused.
    Starttls,
}

impl Security {
    fn as_str(self) -> &'static str {
        match self {
            Security::Tls => "tls",
            Security::Starttls => "starttls",
        }
    }

    fn from_db(s: &str) -> Self {
        // The table's CHECK allows only these two.
        if s == "starttls" {
            Security::Starttls
        } else {
            Security::Tls
        }
    }
}

/// An address sent through its own server, as the app shows it. The
/// password is never part of it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmtpIdentity {
    pub id: i64,
    pub account_id: AccountId,
    pub email: String,
    pub name: Option<String>,
    pub reply_to: Option<String>,
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    /// The account's From for new mail in the app, over Gmail's default.
    pub is_default: bool,
    /// Which keychain entry holds the password ([`password_key`]). Never
    /// leaves Rust.
    #[serde(skip)]
    #[specta(skip)]
    pub password_ref: String,
}

/// An address being added (`id` empty) or changed.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmtpIdentityInput {
    pub id: Option<i64>,
    pub account_id: AccountId,
    pub email: String,
    pub name: Option<String>,
    pub reply_to: Option<String>,
    pub host: String,
    pub port: u16,
    pub security: Security,
    pub username: String,
    /// Required for a new address; empty keeps the saved one when
    /// changing an address.
    pub password: Option<String>,
    pub is_default: bool,
}

/// The keychain entry holding a password, by its reference: random, made
/// for each password saved ([`new_ref`]), so no two passwords ever share
/// an entry, even across a replaced cache whose row IDs started over. A
/// row names its entry only once the password is in it.
pub fn password_key(password_ref: &str) -> String {
    format!("smtp-password:{password_ref}")
}

/// A fresh reference for a password about to be saved: 128 bits from the
/// system's random source, as the cache key is made.
fn new_ref() -> Result<String> {
    use aws_lc_rs::rand::{SecureRandom, SystemRandom};
    let mut bytes = [0u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| CoreError::Other("couldn't make a reference for the password".into()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

const COLUMNS: &str = "id, account_id, email, display_name, reply_to, host, port, security, \
                       username, is_default, password_ref";

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SmtpIdentity> {
    let security: String = r.get(7)?;
    Ok(SmtpIdentity {
        id: r.get(0)?,
        account_id: r.get(1)?,
        email: r.get(2)?,
        name: r.get(3)?,
        reply_to: r.get(4)?,
        host: r.get(5)?,
        port: r.get(6)?,
        security: Security::from_db(&security),
        username: r.get(8)?,
        is_default: r.get(9)?,
        password_ref: r.get(10)?,
    })
}

/// Every account's addresses: by account, each account's default first,
/// then in the order they were added.
pub fn list(conn: &Connection) -> Result<Vec<SmtpIdentity>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM smtp_identities ORDER BY account_id, is_default DESC, id"
    ))?;
    let rows = stmt
        .query_map([], from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The account's address `email`, if it is sent through its own server.
pub fn find(conn: &Connection, account: AccountId, email: &str) -> Result<Option<SmtpIdentity>> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM smtp_identities WHERE account_id = ?1 AND email = ?2"),
            params![account, email],
            from_row,
        )
        .optional()?)
}

fn get(conn: &Connection, id: i64) -> Result<Option<SmtpIdentity>> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM smtp_identities WHERE id = ?1"),
            [id],
            from_row,
        )
        .optional()?)
}

/// An input after its checks, trimmed.
struct Checked {
    email: String,
    name: Option<String>,
    reply_to: Option<String>,
    host: String,
    username: String,
    password: Option<String>,
}

fn invalid<T>(message: &str) -> Result<T> {
    Err(CoreError::Invalid(message.into()))
}

/// Whether `s` holds a line break, which could start a new SMTP command
/// or header.
fn has_line_break(s: &str) -> bool {
    s.contains(['\r', '\n'])
}

fn validate_input(conn: &Connection, input: &SmtpIdentityInput) -> Result<Checked> {
    let email = input.email.trim().to_string();
    if !valid_email(&email) {
        return invalid("Enter the email address to send from, such as name@example.com.");
    }
    let own: String = conn
        .query_row(
            "SELECT email FROM accounts WHERE id = ?1",
            [input.account_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| CoreError::NotFound(format!("account {:?}", input.account_id)))?;
    if own.eq_ignore_ascii_case(&email) {
        return invalid("This is the Google account's own address, which Gmail sends.");
    }
    let reply_to = input
        .reply_to
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty())
        .map(str::to_string);
    if reply_to.as_deref().is_some_and(|r| !valid_email(r)) {
        return invalid("The Reply-To address isn't a valid email address.");
    }
    let host = input.host.trim().to_ascii_lowercase();
    let host_ok = !host.is_empty()
        && host.len() <= 253
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'));
    if !host_ok {
        return invalid("Enter the mail server's name, such as smtp.example.com.");
    }
    if input.port == 0 {
        return invalid("Enter the mail server's port, such as 465 or 587.");
    }
    let username = input.username.trim().to_string();
    if username.is_empty() || has_line_break(&username) {
        return invalid("Enter the user name for the mail server.");
    }
    let password = input.password.clone().filter(|p| !p.is_empty());
    if password.as_deref().is_some_and(has_line_break) {
        return invalid("The password can't contain a line break.");
    }
    let name = input
        .name
        .as_deref()
        .map(one_line)
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty());
    Ok(Checked {
        email,
        name,
        reply_to,
        host,
        username,
        password,
    })
}

/// The saved address `id`, if it belongs to `account`: an id from another
/// account is as good as unknown, so its password is never used or
/// changed for this one.
fn owned(conn: &Connection, account: AccountId, id: i64) -> Result<SmtpIdentity> {
    get(conn, id)?
        .filter(|e| e.account_id == account)
        .ok_or_else(|| CoreError::NotFound(format!("mail server address {id}")))
}

/// The password to use: the one typed, or, for a saved address whose
/// server and user name are unchanged, the saved one. A password only ever
/// goes to the server it was saved for.
enum PasswordFor {
    Typed(String),
    /// The saved address as read once: its password is the entry this
    /// row names, and a save keeps it only if the row still names it.
    Saved(SmtpIdentity),
}

fn password_for(db: &Db, input: &SmtpIdentityInput, checked: &Checked) -> Result<PasswordFor> {
    if let Some(p) = &checked.password {
        return Ok(PasswordFor::Typed(p.clone()));
    }
    let Some(id) = input.id else {
        return invalid("Enter the password for the mail server.");
    };
    let saved = {
        let conn = db.conn();
        owned(&conn, input.account_id, id)?
    };
    if !saved.host.eq_ignore_ascii_case(&checked.host) || saved.username != checked.username {
        return invalid("Enter the password again: the server or user name changed.");
    }
    Ok(PasswordFor::Saved(saved))
}

/// Adds or changes an address. A typed password goes in a new keychain
/// entry first, and the row (new, or changed) then names that entry, in
/// one write: a row never names an entry without its password, and if
/// either step fails nothing changes. The database isn't held while the
/// keychain works (it can ask the owner). Making it the default takes that
/// from the account's other addresses in the same write.
pub fn save(db: &Db, secrets: &dyn SecretStore, input: &SmtpIdentityInput) -> Result<SmtpIdentity> {
    let checked = {
        let conn = db.conn();
        validate_input(&conn, input)?
    };
    let password = password_for(db, input, &checked)?;
    let id = match password {
        PasswordFor::Typed(password) => {
            // The entry the row names now, if it is being changed, read
            // before the keychain is touched: an address that isn't this
            // account's leaves no entry behind, and a save that crosses
            // this one is refused by the write below.
            let old = match input.id {
                Some(id) => {
                    let conn = db.conn();
                    Some(owned(&conn, input.account_id, id)?.password_ref)
                }
                None => None,
            };
            let new = new_ref()?;
            secrets.set(&password_key(&new), &password)?;
            let written = write(db, input, &checked, &new, old.as_deref());
            let id = match written {
                Ok(id) => id,
                Err(e) => {
                    // Only the entry this save made.
                    let _ = secrets.delete(&password_key(&new));
                    return Err(e);
                }
            };
            // No row names the old entry now. Left behind if this fails,
            // it is never read again.
            if let Some(old) = old {
                let _ = secrets.delete(&password_key(&old));
            }
            id
        }
        PasswordFor::Saved(saved) => {
            // Same server and user name: the saved password stays, if the
            // row still names the entry checked above.
            write(
                db,
                input,
                &checked,
                &saved.password_ref,
                Some(&saved.password_ref),
            )?
        }
    };
    let saved = get(&db.conn(), id)?;
    saved.ok_or_else(|| CoreError::NotFound(format!("mail server address {id}")))
}

/// Inserts (`input.id` empty) or updates the row, naming `password_ref`'s
/// entry, in one transaction with clearing the account's other default.
/// An update goes ahead only while the row still names `expected` (the
/// entry it named when the save began): a save that crossed another one
/// changes nothing.
fn write(
    db: &Db,
    input: &SmtpIdentityInput,
    c: &Checked,
    password_ref: &str,
    expected: Option<&str>,
) -> Result<i64> {
    let mut conn = db.conn();
    let tx = conn.transaction()?;
    if let Some(id) = input.id {
        // Only the account's own address can be changed.
        let owner: Option<AccountId> = tx
            .query_row(
                "SELECT account_id FROM smtp_identities WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        if owner != Some(input.account_id) {
            return Err(CoreError::NotFound(format!("mail server address {id}")));
        }
    }
    if input.is_default {
        tx.execute(
            "UPDATE smtp_identities SET is_default = 0 WHERE account_id = ?1",
            [input.account_id],
        )?;
    }
    let taken: Option<i64> = tx
        .query_row(
            "SELECT id FROM smtp_identities WHERE account_id = ?1 AND email = ?2",
            params![input.account_id, c.email],
            |r| r.get(0),
        )
        .optional()?;
    if taken.is_some_and(|t| Some(t) != input.id) {
        return invalid("This address is already set up for this account.");
    }
    let values = params![
        input.account_id,
        c.email,
        c.name,
        c.reply_to,
        c.host,
        input.port,
        input.security.as_str(),
        c.username,
        input.is_default,
        password_ref,
    ];
    let id = match input.id {
        None => {
            tx.execute(
                "INSERT INTO smtp_identities
                   (account_id, email, display_name, reply_to, host, port, security, username,
                    is_default, password_ref, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                rusqlite::params_from_iter(
                    values
                        .iter()
                        .copied()
                        .chain(std::iter::once(&now_millis() as &dyn rusqlite::ToSql)),
                ),
            )?;
            tx.last_insert_rowid()
        }
        Some(id) => {
            let changed = tx.execute(
                "UPDATE smtp_identities SET account_id = ?1, email = ?2, display_name = ?3,
                   reply_to = ?4, host = ?5, port = ?6, security = ?7, username = ?8,
                   is_default = ?9, password_ref = ?10
                 WHERE id = ?11 AND password_ref = ?12",
                rusqlite::params_from_iter(values.iter().copied().chain([
                    &id as &dyn rusqlite::ToSql,
                    &expected as &dyn rusqlite::ToSql,
                ])),
            )?;
            if changed == 0 {
                return invalid(
                    "This address was changed somewhere else. Close it and open it again.",
                );
            }
            id
        }
    };
    tx.commit()?;
    Ok(id)
}

/// Removes an address: the row, then its password. A removal whose row
/// can't be deleted changes nothing and can be tried again; a password
/// whose delete fails is left behind, but no row names it, so it is never
/// read.
pub fn remove(db: &Db, secrets: &dyn SecretStore, account: AccountId, id: i64) -> Result<()> {
    // The reference of the row actually deleted, so a save that crossed
    // this one doesn't leave its own entry behind instead.
    let removed: Option<String> = {
        let conn = db.conn();
        conn.query_row(
            "DELETE FROM smtp_identities WHERE id = ?1 AND account_id = ?2 RETURNING password_ref",
            params![id, account],
            |r| r.get(0),
        )
        .optional()?
    };
    let Some(password_ref) = removed else {
        return Err(CoreError::NotFound(format!("mail server address {id}")));
    };
    let _ = secrets.delete(&password_key(&password_ref));
    Ok(())
}

/// Deletes the passwords of an account's addresses, for removing the
/// account (its rows go with it).
pub fn remove_account_passwords(
    db: &Db,
    secrets: &dyn SecretStore,
    account: AccountId,
) -> Result<()> {
    let refs: Vec<String> = {
        let conn = db.conn();
        let mut stmt =
            conn.prepare("SELECT password_ref FROM smtp_identities WHERE account_id = ?1")?;
        let refs = stmt
            .query_map([account], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        refs
    };
    for password_ref in refs {
        secrets.delete(&password_key(&password_ref))?;
    }
    Ok(())
}

/// The address's password, from the keychain: the entry its row names, so
/// it always goes with that row's server.
pub fn password(secrets: &dyn SecretStore, address: &SmtpIdentity) -> Result<String> {
    secrets
        .get(&password_key(&address.password_ref))?
        .ok_or_else(|| {
            CoreError::Invalid(
                "The mail server's password is missing. Enter it again in Settings → Accounts."
                    .into(),
            )
        })
}

/// Tries an address's settings before they're saved (or after): connects,
/// encrypts and signs in, sending nothing. An address being changed with
/// its password left empty uses the saved one, if the server and user
/// name are the same, read from the one row checked.
pub async fn test_connection(
    db: &Db,
    secrets: &dyn SecretStore,
    input: &SmtpIdentityInput,
) -> Result<()> {
    let checked = {
        let conn = db.conn();
        validate_input(&conn, input)?
    };
    let password = match password_for(db, input, &checked)? {
        PasswordFor::Typed(p) => p,
        PasswordFor::Saved(saved) => password(secrets, &saved)?,
    };
    transport::check(&Server {
        host: &checked.host,
        port: input.port,
        security: input.security,
        username: &checked.username,
        password: &password,
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::tokens::MemoryStore;
    use crate::db::accounts::{self, NewAccount};

    fn db_with_account() -> (Db, AccountId) {
        let db = Db::open_in_memory().unwrap();
        let account = accounts::upsert(
            &db.conn(),
            &NewAccount {
                google_sub: "sub-maya",
                email: "maya@x.example",
                display_name: Some("Maya Chen"),
                avatar_url: None,
                oauth_client: "own",
            },
        )
        .unwrap()
        .id;
        (db, account)
    }

    fn input(account: AccountId) -> SmtpIdentityInput {
        SmtpIdentityInput {
            id: None,
            account_id: account,
            email: " maya@studio.example ".into(),
            name: Some("Maya Chen".into()),
            reply_to: None,
            host: "SMTP.Studio.Example".into(),
            port: 465,
            security: Security::Tls,
            username: "maya".into(),
            password: Some("pa55word".into()),
            is_default: false,
        }
    }

    #[test]
    fn saves_the_settings_and_keeps_the_password_in_the_keychain() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();
        assert_eq!(saved.email, "maya@studio.example");
        assert_eq!(saved.host, "smtp.studio.example");
        assert_eq!(password(&secrets, &saved).unwrap(), "pa55word");
        // Nothing in the database holds the password.
        let dump: String = db
            .conn()
            .query_row(
                "SELECT group_concat(email || host || username, '') FROM smtp_identities",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!dump.contains("pa55word"));
        assert_eq!(
            find(&db.conn(), account, "MAYA@studio.example")
                .unwrap()
                .map(|i| i.id),
            Some(saved.id)
        );
    }

    #[test]
    fn a_new_address_needs_a_password_and_an_edit_keeps_it() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let mut no_password = input(account);
        no_password.password = None;
        assert!(matches!(
            save(&db, &secrets, &no_password),
            Err(CoreError::Invalid(_))
        ));
        assert!(list(&db.conn()).unwrap().is_empty());

        let saved = save(&db, &secrets, &input(account)).unwrap();
        let mut edit = input(account);
        edit.id = Some(saved.id);
        edit.password = None;
        edit.port = 2465;
        let edited = save(&db, &secrets, &edit).unwrap();
        assert_eq!(edited.port, 2465);
        assert_eq!(edited.password_ref, saved.password_ref);
        assert_eq!(password(&secrets, &edited).unwrap(), "pa55word");
    }

    #[test]
    fn refuses_what_could_break_the_connection_or_a_header() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        type Change = Box<dyn Fn(&mut SmtpIdentityInput)>;
        let cases: Vec<Change> = vec![
            Box::new(|i| i.email = "not an address".into()),
            Box::new(|i| i.email = "maya@x.example".into()), // the Gmail address
            Box::new(|i| i.host = "smtp.studio.example/path".into()),
            Box::new(|i| i.host = "smtp.studio.example\r\nRCPT".into()),
            Box::new(|i| i.host = " ".into()),
            Box::new(|i| i.port = 0),
            Box::new(|i| i.username = "maya\r\nQUIT".into()),
            Box::new(|i| i.password = Some("a\nb".into())),
            Box::new(|i| i.reply_to = Some("nope".into())),
        ];
        for change in cases {
            let mut bad = input(account);
            change(&mut bad);
            assert!(
                matches!(save(&db, &secrets, &bad), Err(CoreError::Invalid(_))),
                "{bad:?}"
            );
        }
        assert!(list(&db.conn()).unwrap().is_empty());
    }

    #[test]
    fn one_default_per_account_and_no_second_copy_of_an_address() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let mut first = input(account);
        first.is_default = true;
        let first = save(&db, &secrets, &first).unwrap();
        let mut second = input(account);
        second.email = "hello@studio.example".into();
        second.is_default = true;
        let second = save(&db, &secrets, &second).unwrap();
        let all = list(&db.conn()).unwrap();
        assert_eq!(
            all.iter().map(|i| (i.id, i.is_default)).collect::<Vec<_>>(),
            vec![(second.id, true), (first.id, false)]
        );
        assert!(matches!(
            save(&db, &secrets, &input(account)),
            Err(CoreError::Invalid(_))
        ));
    }

    #[test]
    fn removing_an_address_or_its_account_deletes_the_passwords() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let one = save(&db, &secrets, &input(account)).unwrap();
        let mut other = input(account);
        other.email = "hello@studio.example".into();
        let two = save(&db, &secrets, &other).unwrap();

        remove(&db, &secrets, account, one.id).unwrap();
        assert_eq!(secrets.get(&password_key(&one.password_ref)).unwrap(), None);
        assert_eq!(list(&db.conn()).unwrap().len(), 1);

        // Through removing the account itself, as Settings does.
        let images = std::env::temp_dir().join(format!("smtp-remove-{}", std::process::id()));
        crate::auth::tokens::remove_account(&db, &secrets, account, &images).unwrap();
        assert_eq!(secrets.get(&password_key(&two.password_ref)).unwrap(), None);
        assert!(list(&db.conn()).unwrap().is_empty());
    }

    fn second_account(db: &Db) -> AccountId {
        accounts::upsert(
            &db.conn(),
            &NewAccount {
                google_sub: "sub-priya",
                email: "priya@x.example",
                display_name: Some("Priya Raman"),
                avatar_url: None,
                oauth_client: "own",
            },
        )
        .unwrap()
        .id
    }

    #[tokio::test]
    async fn another_accounts_address_is_never_used_changed_or_removed() {
        let (db, account) = db_with_account();
        let other = second_account(&db);
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();

        // Its id, given with the other account, is unknown there.
        let mut theirs = input(other);
        theirs.id = Some(saved.id);
        theirs.password = None;
        theirs.host = "smtp.elsewhere.example".into();
        assert!(matches!(
            test_connection(&db, &secrets, &theirs).await,
            Err(CoreError::NotFound(_))
        ));
        theirs.password = Some("new".into());
        assert!(matches!(
            save(&db, &secrets, &theirs),
            Err(CoreError::NotFound(_))
        ));
        assert!(matches!(
            remove(&db, &secrets, other, saved.id),
            Err(CoreError::NotFound(_))
        ));
        assert_eq!(password(&secrets, &saved).unwrap(), "pa55word");
        assert_eq!(list(&db.conn()).unwrap()[0].account_id, account);
    }

    #[tokio::test]
    async fn a_saved_password_only_goes_to_its_own_server() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();
        for change in [
            |i: &mut SmtpIdentityInput| i.host = "smtp.elsewhere.example".into(),
            |i: &mut SmtpIdentityInput| i.username = "someone".into(),
        ] {
            let mut edit = input(account);
            edit.id = Some(saved.id);
            edit.password = None;
            change(&mut edit);
            let e = save(&db, &secrets, &edit).unwrap_err();
            assert!(e.to_string().contains("password again"), "{e}");
            let e = test_connection(&db, &secrets, &edit).await.unwrap_err();
            assert!(e.to_string().contains("password again"), "{e}");
        }
        assert_eq!(
            get(&db.conn(), saved.id).unwrap().unwrap().host,
            "smtp.studio.example"
        );
    }

    #[test]
    fn an_edit_that_cant_be_saved_keeps_the_saved_password() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        save(&db, &secrets, &input(account)).unwrap();
        let mut other = input(account);
        other.email = "hello@studio.example".into();
        let other = save(&db, &secrets, &other).unwrap();
        // Changed to an address already set up, with a new password.
        let mut edit = input(account);
        edit.id = Some(other.id);
        edit.password = Some("changed".into());
        let recorder = Recorder::new(&secrets);
        assert!(matches!(
            save(&db, &recorder, &edit),
            Err(CoreError::Invalid(_))
        ));
        // The entry this save made is gone again.
        let staged = recorder.sets();
        assert_eq!(staged.len(), 1);
        assert_eq!(secrets.get(&staged[0]).unwrap(), None);
        assert_eq!(
            password(&secrets, &get(&db.conn(), other.id).unwrap().unwrap()).unwrap(),
            "pa55word"
        );
    }

    /// A keychain that records the entries written to it.
    struct Recorder<'a>(&'a MemoryStore, std::sync::Mutex<Vec<String>>);
    impl<'a> Recorder<'a> {
        fn new(store: &'a MemoryStore) -> Self {
            Self(store, std::sync::Mutex::new(Vec::new()))
        }
        fn sets(&self) -> Vec<String> {
            self.1.lock().unwrap().clone()
        }
    }
    impl SecretStore for Recorder<'_> {
        fn get(&self, key: &str) -> Result<Option<String>> {
            self.0.get(key)
        }
        fn set(&self, key: &str, value: &str) -> Result<()> {
            self.1.lock().unwrap().push(key.into());
            self.0.set(key, value)
        }
        fn delete(&self, key: &str) -> Result<()> {
            self.0.delete(key)
        }
    }

    #[test]
    fn a_password_for_an_address_not_this_accounts_leaves_no_entry() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();
        let other = second_account(&db);
        let mut edit = input(other);
        edit.id = Some(saved.id);
        edit.password = Some("changed".into());
        let recorder = Recorder::new(&secrets);
        assert!(matches!(
            save(&db, &recorder, &edit),
            Err(CoreError::NotFound(_))
        ));
        assert!(recorder.sets().is_empty());
    }

    #[test]
    fn a_save_that_crossed_another_changes_nothing() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();
        let mut a = input(account);
        a.id = Some(saved.id);
        // Another save changed the password after this one read the row.
        a.port = 587;
        a.security = Security::Starttls;
        a.password = None;
        let checked = validate_input(&db.conn(), &a).unwrap();
        let PasswordFor::Saved(read) = password_for(&db, &a, &checked).unwrap() else {
            panic!("the saved password");
        };
        let mut b = input(account);
        b.id = Some(saved.id);
        b.password = Some("changed".into());
        save(&db, &secrets, &b).unwrap();
        assert!(matches!(
            write(
                &db,
                &a,
                &checked,
                &read.password_ref,
                Some(&read.password_ref)
            ),
            Err(CoreError::Invalid(_))
        ));
        let now = get(&db.conn(), saved.id).unwrap().unwrap();
        assert_eq!(now.port, saved.port);
        assert_eq!(password(&secrets, &now).unwrap(), "changed");
    }

    /// A keychain that reads and deletes but refuses every write.
    struct RefusesWrites<'a>(&'a MemoryStore);
    impl SecretStore for RefusesWrites<'_> {
        fn get(&self, key: &str) -> Result<Option<String>> {
            self.0.get(key)
        }
        fn set(&self, _: &str, _: &str) -> Result<()> {
            Err(CoreError::Other("keychain locked".into()))
        }
        fn delete(&self, key: &str) -> Result<()> {
            self.0.delete(key)
        }
    }

    #[test]
    fn a_new_server_whose_password_cant_be_kept_changes_nothing() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let saved = save(&db, &secrets, &input(account)).unwrap();
        let mut edit = input(account);
        edit.id = Some(saved.id);
        edit.host = "smtp.elsewhere.example".into();
        edit.password = Some("changed".into());
        edit.is_default = true;
        assert!(save(&db, &RefusesWrites(&secrets), &edit).is_err());
        // The old server keeps its own password; the new one never gets it.
        let now = get(&db.conn(), saved.id).unwrap().unwrap();
        assert_eq!(now, saved);
        assert_eq!(password(&secrets, &now).unwrap(), "pa55word");
    }

    #[test]
    fn a_new_password_moves_with_its_server() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let before = save(&db, &secrets, &input(account)).unwrap();
        let mut edit = input(account);
        edit.id = Some(before.id);
        edit.host = "smtp.elsewhere.example".into();
        edit.password = Some("changed".into());
        let after = save(&db, &secrets, &edit).unwrap();
        assert_eq!(after.host, "smtp.elsewhere.example");
        assert_eq!(password(&secrets, &after).unwrap(), "changed");
        // A send that read the row before the edit finds no password
        // rather than the new one, so nothing goes to the old server.
        assert!(password(&secrets, &before).is_err());
        // Removing it removes the password the row names.
        remove(&db, &secrets, account, after.id).unwrap();
        assert!(password(&secrets, &after).is_err());
    }

    /// A keychain that refuses every write.
    struct LockedKeychain;
    impl SecretStore for LockedKeychain {
        fn get(&self, _: &str) -> Result<Option<String>> {
            Ok(None)
        }
        fn set(&self, _: &str, _: &str) -> Result<()> {
            Err(CoreError::Other("keychain locked".into()))
        }
        fn delete(&self, _: &str) -> Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_new_default_whose_password_cant_be_kept_changes_nothing() {
        let (db, account) = db_with_account();
        let mut first = input(account);
        first.is_default = true;
        let first = save(&db, &MemoryStore::default(), &first).unwrap();
        let mut second = input(account);
        second.email = "hello@studio.example".into();
        second.is_default = true;
        assert!(save(&db, &LockedKeychain, &second).is_err());
        let all = list(&db.conn()).unwrap();
        assert_eq!(
            all.iter().map(|i| (i.id, i.is_default)).collect::<Vec<_>>(),
            vec![(first.id, true)]
        );
    }

    #[test]
    fn a_removed_address_id_is_never_given_out_again() {
        let (db, account) = db_with_account();
        let secrets = MemoryStore::default();
        let one = save(&db, &secrets, &input(account)).unwrap();
        remove(&db, &secrets, account, one.id).unwrap();
        let again = save(&db, &secrets, &input(account)).unwrap();
        assert!(again.id > one.id);
    }
}
