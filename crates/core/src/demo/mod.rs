//! Demo mode: a made-up Google with made-up mail (`demo/mail.json`), so the
//! real app can run full of mail with no Google connection, for
//! screenshots, videos and trying things safely. The app's own Gmail
//! client talks to it (`FakeGoogle::base_url`), so sync, actions,
//! sending, drafts, rules and the rest run their real code. Sending is
//! faked: the message lands in Sent, and the person you wrote to answers.

mod data;
mod export;
mod mailbox;
mod search;
mod server;

use std::sync::Arc;

use async_trait::async_trait;

pub use data::DemoData;
pub use export::write_export;
pub use server::{FakeGoogle, OnChange, Summary, Timing};

use crate::auth::tokens::LicenseGate;
use crate::gmail::{GmailClient, QuotaPacer, TokenSource};
use crate::Result;

/// When a demo account's sign-in ends, as Google ends one in Testing.
/// Lets the sign-out notice be tried without waiting seven days
/// (the `DEMO_SIGN_OUT_AFTER` setting, with the app's environment prefix).
#[derive(Debug, Default)]
pub struct DemoSession {
    ends_at: std::sync::Mutex<Option<std::time::Instant>>,
}

impl DemoSession {
    /// A sign-in that ends after `after`.
    pub fn ending_in(after: std::time::Duration) -> Self {
        // A huge value (a typo in the setting) just never ends.
        Self {
            ends_at: std::sync::Mutex::new(std::time::Instant::now().checked_add(after)),
        }
    }

    /// Signing in again: it doesn't end any more.
    pub fn renew(&self) {
        *self.ends_at.lock().unwrap() = None;
    }

    fn ended(&self) -> bool {
        self.ends_at
            .lock()
            .unwrap()
            .is_some_and(|t| std::time::Instant::now() >= t)
    }
}

/// The made-up Google takes an account's address as its access token. With
/// a session that has ended, it refuses it as Google does a revoked grant.
/// With a license gate (an account on the paid route), it refuses while the
/// demo's license doesn't allow the paid client, as `AccountTokens` does.
pub struct DemoTokens {
    email: String,
    session: Option<Arc<DemoSession>>,
    license: Option<LicenseGate>,
}

#[async_trait]
impl TokenSource for DemoTokens {
    async fn access_token(&self) -> Result<String> {
        if self.session.as_ref().is_some_and(|s| s.ended()) {
            return Err(crate::CoreError::Auth(
                "the demo's sign-in ended (invalid_grant)".into(),
            ));
        }
        if self.license.as_ref().is_some_and(|allowed| !allowed()) {
            return Err(crate::CoreError::License(
                crate::auth::tokens::LICENSE_ENDED.into(),
            ));
        }
        Ok(self.email.clone())
    }
    async fn invalidate(&self) {}
}

/// A Gmail client acting as one demo account. Nothing to pace: there's no
/// quota to respect.
pub fn client(http: reqwest::Client, google: &FakeGoogle, email: &str) -> GmailClient {
    client_with_session(http, google, email, None)
}

/// As `client`, for an account whose sign-in can end.
pub fn client_with_session(
    http: reqwest::Client,
    google: &FakeGoogle,
    email: &str,
    session: Option<Arc<DemoSession>>,
) -> GmailClient {
    client_with_license(http, google, email, session, None)
}

/// As `client_with_session`, for an account on the paid route: it stops
/// while `license` says the paid client can't be used.
pub fn client_with_license(
    http: reqwest::Client,
    google: &FakeGoogle,
    email: &str,
    session: Option<Arc<DemoSession>>,
    license: Option<LicenseGate>,
) -> GmailClient {
    GmailClient::with_base_url(
        http,
        Arc::new(DemoTokens {
            email: email.to_string(),
            session,
            license,
        }),
        google.base_url(),
    )
    .with_pacer(QuotaPacer::unlimited())
}

/// A copy of the app whose paid client Google no longer accepts: every
/// request stops as a real one's would.
struct RetiredTokens;

#[async_trait]
impl TokenSource for RetiredTokens {
    async fn access_token(&self) -> Result<String> {
        Err(crate::CoreError::ClientRetired(
            crate::auth::oauth::PAID_CLIENT_RETIRED.into(),
        ))
    }
    async fn invalidate(&self) {}
}

/// As `client`, for the demo of an update that's required to sign in.
pub fn client_retired(http: reqwest::Client, google: &FakeGoogle) -> GmailClient {
    GmailClient::with_base_url(http, Arc::new(RetiredTokens), google.base_url())
        .with_pacer(QuotaPacer::unlimited())
}

/// Adds the demo's addresses with their own mail server, unless an earlier
/// run of the demo already did. Their passwords go to a store that is
/// thrown away: the demo never signs in to a mail server.
fn seed_mail_servers(
    db: &crate::db::Db,
    added: &[(crate::model::AccountId, String)],
    servers: &[data::DemoMailServer],
) -> Result<()> {
    let existing = crate::smtp::list(&db.conn())?;
    if !existing.is_empty() {
        return Ok(());
    }
    // Every entry's account first, so a wrong one saves none of them (a
    // later start would otherwise skip the rest, finding one saved).
    let owners = servers
        .iter()
        .map(|s| {
            added
                .iter()
                .find(|(_, e)| *e == s.account)
                .map(|(id, _)| *id)
                .ok_or_else(|| {
                    crate::CoreError::Config(format!(
                        "No demo account {} for a mail server",
                        s.account
                    ))
                })
        })
        .collect::<Result<Vec<_>>>()?;
    let passwords = crate::auth::tokens::MemoryStore::default();
    for (s, account) in servers.iter().zip(owners) {
        let input = crate::smtp::SmtpIdentityInput {
            id: None,
            account_id: account,
            email: s.email.clone(),
            name: s.name.clone(),
            reply_to: None,
            host: s.host.clone(),
            port: s.port,
            security: s.security,
            username: s.username.clone(),
            password: Some("demo".into()),
            is_default: s.is_default,
        };
        crate::smtp::save(db, &passwords, &input)?;
    }
    Ok(())
}

/// Gets a fresh database ready for the demo: adds its accounts (with
/// every permission, in their colors), syncs each once so the window
/// opens full, and stores the conversations' summaries.
/// Returns the accounts by address.
pub async fn prepare(
    db: &crate::db::Db,
    http: &reqwest::Client,
    google: &FakeGoogle,
    data: &DemoData,
) -> Result<Vec<(crate::model::AccountId, String)>> {
    let mut added = Vec::new();
    for account in &data.accounts {
        let id = add_account(db, http, google, account).await?;
        added.push((id, account.email.clone()));
    }
    store_summaries(db, google, &added)?;
    seed_templates(db, data)?;
    seed_for_accounts(db, data, &added)?;
    Ok(added)
}

/// Seeds the saved searches and mail servers, which belong to the demo's
/// accounts (`added`, by address); all of them must be there.
fn seed_for_accounts(
    db: &crate::db::Db,
    data: &DemoData,
    added: &[(crate::model::AccountId, String)],
) -> Result<()> {
    let conn = db.conn();
    let folders = data
        .saved_searches
        .iter()
        .map(|f| {
            let account = match &f.account {
                Some(email) => Some(
                    added
                        .iter()
                        .find(|(_, e)| e == email)
                        .map(|(id, _)| *id)
                        .ok_or_else(|| {
                            crate::CoreError::Config(format!(
                                "No demo account {email} for a saved search"
                            ))
                        })?,
                ),
                None => None,
            };
            Ok(crate::saved_searches::SavedSearchInput {
                name: f.name.clone(),
                query: f.query.clone(),
                account,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    crate::saved_searches::seed(&conn, &folders)?;
    seed_photos(&conn, data, added)?;
    seed_notify_people(&conn, data, added)?;
    drop(conn);
    seed_mail_servers(db, added, &data.mail_servers)
}

/// The demo's people who notify, unless an earlier run already added them.
fn seed_notify_people(
    conn: &rusqlite::Connection,
    data: &DemoData,
    added: &[(crate::model::AccountId, String)],
) -> Result<()> {
    use crate::mail::notify_people;
    use crate::model::{Address, NotifyAbout};

    if !notify_people::get(conn)?.people.is_empty() {
        return Ok(());
    }
    for key in &data.notify_people.people {
        let person = data.people.get(key).ok_or_else(|| {
            crate::CoreError::Config(format!("No demo person {key} to notify about"))
        })?;
        let person = Address {
            name: Some(person.name.clone()),
            email: person.email.clone(),
        };
        notify_people::add(conn, &person)?;
    }
    for (id, email) in added {
        if data.notify_people.accounts.contains(email) {
            crate::db::accounts::set_notify_about(conn, *id, NotifyAbout::People)?;
        }
    }
    Ok(())
}

/// Made-up contact photos (`demo/photos`: drawn avatars, CC0, see its
/// README), by the key of the person in `demo/mail.json`. Some people have
/// none, as in a real address book.
const PHOTOS: [(&str, &[u8]); 8] = [
    (
        "maya",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/maya.png"
        )),
    ),
    (
        "sam",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/sam.png"
        )),
    ),
    (
        "tomas",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/tomas.png"
        )),
    ),
    (
        "priya",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/priya.png"
        )),
    ),
    (
        "jordan",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/jordan.png"
        )),
    ),
    (
        "lena",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/lena.png"
        )),
    ),
    (
        "mei",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/mei.png"
        )),
    ),
    (
        "omar",
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../demo/photos/omar.png"
        )),
    ),
];

/// The demo accounts' own Google picture, made up like the others.
const OWN_PICTURE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../demo/photos/me.png"
));

/// The demo accounts' picture as the `data:` URL the account keeps, so the
/// window shows it without asking anyone.
fn own_picture() -> String {
    use base64::Engine;
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(OWN_PICTURE)
    )
}

/// Stores the made-up photos for each added account, as if downloaded.
/// The demo's sync never downloads photos (`SyncConfig::contact_photos`),
/// so these stay and nothing is asked of Google's image host.
fn seed_photos(
    conn: &rusqlite::Connection,
    data: &DemoData,
    added: &[(crate::model::AccountId, String)],
) -> Result<()> {
    for (account, _) in added {
        for (key, bytes) in PHOTOS {
            let Some(person) = data.people.get(key) else {
                continue;
            };
            conn.execute(
                "INSERT OR REPLACE INTO contact_photos (account_id, email, url, mime, data)
                 VALUES (?1, ?2, ?3, 'image/png', ?4)",
                rusqlite::params![account, person.email, format!("demo:{key}"), bytes],
            )?;
        }
    }
    Ok(())
}

/// Gets a fresh database ready for a demo that starts with no accounts, as
/// a first launch does: the templates only (saved searches and mail
/// servers belong to accounts). Signing in adds the accounts one at a
/// time (`add_next_account`), and the last one brings the rest.
pub fn prepare_empty(db: &crate::db::Db, data: &DemoData) -> Result<()> {
    seed_templates(db, data)
}

/// Signing in, in a demo that started with no accounts: adds the first of
/// the demo's accounts that isn't there yet, synced and summarized as
/// `prepare` does; with the last one, the saved searches and mail servers
/// are seeded too. None once they're all there.
pub async fn add_next_account(
    db: &crate::db::Db,
    http: &reqwest::Client,
    google: &FakeGoogle,
    data: &DemoData,
) -> Result<Option<crate::model::AccountId>> {
    let existing = crate::db::accounts::list(&db.conn())?;
    let Some(account) = data
        .accounts
        .iter()
        .find(|a| !existing.iter().any(|e| e.email == a.email))
    else {
        return Ok(None);
    };
    let id = add_account(db, http, google, account).await?;
    store_summaries(db, google, &[(id, account.email.clone())])?;
    if existing.len() + 1 == data.accounts.len() {
        let all = crate::db::accounts::list(&db.conn())?
            .into_iter()
            .map(|a| (a.id, a.email))
            .collect::<Vec<_>>();
        seed_for_accounts(db, data, &all)?;
    }
    Ok(Some(id))
}

/// Adds one demo account with every permission, in its color, and syncs
/// it once.
async fn add_account(
    db: &crate::db::Db,
    http: &reqwest::Client,
    google: &FakeGoogle,
    account: &data::AccountData,
) -> Result<crate::model::AccountId> {
    use crate::db::accounts;
    use crate::sync::{SyncConfig, SyncEngine, SyncProgress};

    let sub = format!("demo:{}", account.email);
    let id = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: &sub,
            email: &account.email,
            display_name: Some(&account.name),
            avatar_url: Some(&own_picture()),
            oauth_client: "demo",
        },
    )?
    .id;
    let scopes: Vec<String> = crate::auth::oauth::SCOPES
        .iter()
        .map(|s| s.to_string())
        .collect();
    accounts::set_granted_scopes(&db.conn(), id, &scopes)?;
    if let Some(color) = &account.color {
        accounts::set_color(&db.conn(), id, color)?;
    }
    let gmail = client(http.clone(), google, &account.email);
    let config = SyncConfig::default();
    let progress = |_: SyncProgress| {};
    SyncEngine {
        db,
        gmail: &gmail,
        account: id,
        config: &config,
        progress: &progress,
    }
    .run()
    .await?;
    Ok(id)
}

/// Stores the made-up summaries of `added`'s conversations, as if written
/// by the provider that makes list summaries now.
fn store_summaries(
    db: &crate::db::Db,
    google: &FakeGoogle,
    added: &[(crate::model::AccountId, String)],
) -> Result<()> {
    use crate::ai::summaries;
    let provider = crate::settings::load(&db.conn())?
        .ai
        .list_summaries
        .unwrap_or(crate::ai::AiProvider::Apple);
    for s in google.summaries() {
        let Some((account, _)) = added.iter().find(|(_, e)| *e == s.account) else {
            continue;
        };
        let conn = db.conn();
        let thread = crate::db::store::thread_id_for(&conn, *account, &s.thread)?;
        let Some(thread) = thread else { continue };
        if let Some(newest) = summaries::newest_message(&conn, thread)? {
            summaries::store(&conn, thread, s.kind, provider, newest, &s.text)?;
        }
    }
    Ok(())
}

/// The demo's templates, kept from an earlier run of the demo with any
/// changes made in it.
fn seed_templates(db: &crate::db::Db, data: &DemoData) -> Result<()> {
    let conn = db.conn();
    if crate::templates::list(&conn)?.is_empty() {
        for template in &data.templates {
            crate::templates::create(&conn, &template.into())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn a_demo_account_on_the_paid_route_stops_without_the_license() {
        let allowed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let gate = allowed.clone();
        let tokens = DemoTokens {
            email: "a@x.example".into(),
            session: None,
            license: Some(Arc::new(move || {
                gate.load(std::sync::atomic::Ordering::SeqCst)
            })),
        };
        let err = tokens.access_token().await.unwrap_err();
        assert!(matches!(err, crate::CoreError::License(_)));
        // A key entered: the same client syncs again, as a real one does.
        allowed.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(tokens.access_token().await.unwrap(), "a@x.example");
    }

    #[tokio::test]
    async fn an_ended_demo_sign_in_is_refused_until_it_is_renewed() {
        let session = Arc::new(DemoSession::ending_in(Duration::ZERO));
        let tokens = DemoTokens {
            email: "a@x.example".into(),
            session: Some(session.clone()),
            license: None,
        };
        let err = tokens.access_token().await.unwrap_err();
        assert!(matches!(err, crate::CoreError::Auth(_)));
        session.renew();
        assert_eq!(tokens.access_token().await.unwrap(), "a@x.example");
    }
}
