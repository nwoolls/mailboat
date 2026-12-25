//! The paid option's license (docs/PAID.md → The license): a Polar license
//! key, kept in the keychain, activated on this device and checked with
//! Polar about once a day. The paid client is used while Polar's last yes
//! is less than 7 days old (`GRACE`): through a day without a connection,
//! and through the days after Polar starts saying no (a subscription that
//! ended, a trial that ran out, this device removed), which then takes the
//! same path once the 7 days are over.
//!
//! Only a build with the paid client and a Polar organization has an
//! `Endpoint`, and nothing here contacts Polar before someone activates a
//! key: the free route makes no request it didn't make before.

pub mod polar;

use rusqlite::{params, Connection, OptionalExtension};

use crate::auth::tokens::SecretStore;
use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};

const DAY: i64 = 24 * 60 * 60 * 1000;

/// How long the paid client stays in use after Polar's last yes.
pub const GRACE: i64 = 7 * DAY;
/// How often Polar is asked.
pub const CHECK_EVERY: i64 = DAY;
/// How soon to ask again after Polar couldn't be reached.
pub const RETRY_EVERY: i64 = 60 * 60 * 1000;

/// How soon Polar is asked again when someone comes back to the app and its
/// last answer wasn't a yes: they may have renewed meanwhile.
pub const BACK_EVERY: i64 = 60 * 1000;
/// The same when the app had opened one of Polar's pages for them: Polar
/// may take a moment to count a payment, so it's asked a few times.
pub const BACK_FROM_POLAR_EVERY: i64 = 5 * 1000;

/// The keychain entry that holds the license key.
pub const KEY_SECRET: &str = "polar-license-key";

/// Polar, as this build talks to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    /// The API's address: Polar's own, or its sandbox for a test build.
    pub api: String,
    /// The store's organization in Polar.
    pub organization_id: String,
}

/// Polar's production API.
pub const POLAR_API: &str = "https://api.polar.sh";

impl Endpoint {
    /// The build's, set while building: `PAID_POLAR_ORGANIZATION`, and
    /// `PAID_POLAR_API` for Polar's sandbox (`https://sandbox-api.polar.sh`).
    /// None in a build without the paid client, or without an organization.
    /// It can't be changed when the app runs: a license from a store of
    /// someone's own would otherwise pass.
    pub fn built_in() -> Option<Endpoint> {
        Self::from_parts(
            crate::auth::paid::available(),
            option_env!("PAID_POLAR_API"),
            option_env!("PAID_POLAR_ORGANIZATION"),
        )
    }

    fn from_parts(
        paid_client: bool,
        api: Option<&str>,
        organization: Option<&str>,
    ) -> Option<Endpoint> {
        if !paid_client {
            return None;
        }
        let organization = organization.map(str::trim).filter(|o| !o.is_empty())?;
        let api = api
            .map(str::trim)
            .filter(|a| !a.is_empty())
            .unwrap_or(POLAR_API);
        api.starts_with("https://").then(|| Endpoint {
            api: api.to_string(),
            organization_id: organization.to_string(),
        })
    }
}

/// Polar's checkout for this build, set while building with the endpoint
/// (`PAID_POLAR_CHECKOUT`, one of the store's checkout links), where the
/// trial starts. None without the endpoint, or when it isn't set.
pub fn checkout_page() -> Option<&'static str> {
    page(
        Endpoint::built_in().is_some(),
        option_env!("PAID_POLAR_CHECKOUT"),
    )
}

/// Polar's customer portal for this build (`PAID_POLAR_PORTAL`), where
/// people find their key, change their plan and remove computers.
pub fn portal_page() -> Option<&'static str> {
    page(
        Endpoint::built_in().is_some(),
        option_env!("PAID_POLAR_PORTAL"),
    )
}

/// What the subscription costs, as the screens show it ("$3").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Price {
    pub monthly: String,
    pub yearly: String,
}

/// The price this build shows beside the checkout, set while building
/// (`PAID_POLAR_MONTHLY_PRICE` and `PAID_POLAR_YEARLY_PRICE`, in US
/// dollars: `3` or `3.50`). None without the checkout, or unless both are
/// amounts. Polar's checkout shows what is really charged.
pub fn price() -> Option<Price> {
    price_from(
        checkout_page().is_some(),
        option_env!("PAID_POLAR_MONTHLY_PRICE"),
        option_env!("PAID_POLAR_YEARLY_PRICE"),
    )
}

fn price_from(checkout: bool, monthly: Option<&str>, yearly: Option<&str>) -> Option<Price> {
    if !checkout {
        return None;
    }
    Some(Price {
        monthly: dollars(monthly?)?,
        yearly: dollars(yearly?)?,
    })
}

/// `3` or `3.50` with its dollar sign; none for anything else.
fn dollars(amount: &str) -> Option<String> {
    let amount = amount.trim();
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let valid = match amount.split_once('.') {
        None => digits(amount),
        Some((whole, cents)) => digits(whole) && cents.len() == 2 && digits(cents),
    };
    valid.then(|| format!("${amount}"))
}

/// A page is opened only in a build with the endpoint, and only on HTTPS.
fn page(endpoint: bool, url: Option<&'static str>) -> Option<&'static str> {
    url.map(str::trim)
        .filter(|u| endpoint && u.starts_with("https://"))
}

/// What a paste without one license key in it is told.
pub const NOT_ONE_KEY: &str = "Paste only the license key, as Polar shows it.";

/// The license key in `text`. A paste that is one word is the key, as
/// typed: Polar keeps a store's prefix as it was set, and a store can
/// import keys of any shape. In a longer paste (a line from Polar's
/// email), the one word shaped like Polar's own keys: a prefix, a hyphen
/// and a UUID, or a UUID alone. A word is taken as it is when it has that
/// shape, and otherwise without what wraps it (see `bare`). None when it
/// can't tell: two different key-shaped words, or none. Nothing else in a
/// paste is sent.
pub fn key_in(text: &str) -> Option<&str> {
    let text = text.trim();
    if !text.contains(char::is_whitespace) {
        return Some(
            Some(key_shaped(text))
                .filter(|w| looks_like_key(w))
                .unwrap_or(text),
        );
    }
    let mut keys = text
        .split_whitespace()
        .map(key_shaped)
        .filter(|word| looks_like_key(word));
    let key = keys.next()?;
    keys.all(|other| other == key).then_some(key)
}

/// `word` itself when it's shaped like a key, or else without what wraps it.
fn key_shaped(word: &str) -> &str {
    if looks_like_key(word) {
        word
    } else {
        bare(word)
    }
}

/// `word` without what wraps it: punctuation after it (a key ends in its
/// UUID's last digit), then quotes and brackets only in matching pairs,
/// from the outside in. A prefix may itself start with punctuation, so
/// nothing in front is dropped without its partner after.
fn bare(word: &str) -> &str {
    const PAIRS: [(char, char); 7] = [
        ('(', ')'),
        ('[', ']'),
        ('{', '}'),
        ('<', '>'),
        ('"', '"'),
        ('\'', '\''),
        ('\u{201C}', '\u{201D}'),
    ];
    let mut word = word.trim_end_matches(['.', ',', ';', ':', '!', '?']);
    loop {
        let unwrapped = PAIRS.iter().find_map(|&(open, close)| {
            word.strip_prefix(open)?
                .strip_suffix(close)
                .map(|inner| inner.trim_end_matches(['.', ',', ';', ':', '!', '?']))
        });
        match unwrapped {
            Some(inner) => word = inner,
            None => return word,
        }
    }
}

/// A UUID, alone or after a prefix and a hyphen.
fn looks_like_key(word: &str) -> bool {
    const UUID: usize = 36;
    let Some(start) = word.len().checked_sub(UUID) else {
        return false;
    };
    let Some(uuid) = word.get(start..) else {
        return false;
    };
    let shaped = uuid.split('-').map(str::len).eq([8, 4, 4, 4, 12])
        && uuid.chars().all(|c| c == '-' || c.is_ascii_hexdigit());
    let prefix_ok = start == 0 || (start > 1 && word[..start].ends_with('-'));
    shaped && prefix_ok
}

/// Polar's last answer, as recorded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LastAnswer {
    Granted,
    Refused,
    Unreachable,
}

impl LastAnswer {
    fn as_str(self) -> &'static str {
        match self {
            LastAnswer::Granted => "granted",
            LastAnswer::Refused => "refused",
            LastAnswer::Unreachable => "unreachable",
        }
    }

    fn parse(s: &str) -> LastAnswer {
        match s {
            "granted" => LastAnswer::Granted,
            "refused" => LastAnswer::Refused,
            _ => LastAnswer::Unreachable,
        }
    }
}

/// This device's license, as the database keeps it (the key itself is in
/// the keychain). Times are milliseconds since 1970.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// The Polar store it was activated with (`Endpoint`): a build with
    /// another one, or none, doesn't honor it or send its key anywhere.
    pub api: String,
    pub organization_id: String,
    pub activation_id: String,
    /// The key as Polar shows it, partly hidden, for Settings.
    pub display_key: String,
    /// The email address the license was bought with, for Settings.
    pub email: Option<String>,
    /// How many computers the license covers, for Settings.
    pub device_limit: Option<i64>,
    /// When Polar last said yes.
    pub granted_at: i64,
    /// When Polar was last asked, and what came of it.
    pub checked_at: i64,
    pub answer: LastAnswer,
    /// The latest time the app has seen, so setting the computer's clock
    /// back doesn't stretch the 7 days.
    pub seen_at: i64,
}

impl Record {
    fn belongs_to(&self, endpoint: &Endpoint) -> bool {
        self.api == endpoint.api && self.organization_id == endpoint.organization_id
    }
}

/// Where the license stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    /// No license on this device.
    None,
    /// Polar's last answer was yes. Usable until `until`.
    Active { until: i64 },
    /// Polar couldn't be reached since its last yes. Usable until `until`.
    Unverified { until: i64 },
    /// Polar stopped accepting the key or this device. Usable until `until`.
    Refused { until: i64 },
    /// 7 days have passed since Polar's last yes: the paid client isn't
    /// used. `refused` says whether Polar said no, or couldn't be reached.
    Ended { refused: bool },
}

impl Status {
    /// Whether the paid client may be used.
    pub fn allows_paid_client(self) -> bool {
        matches!(
            self,
            Status::Active { .. } | Status::Unverified { .. } | Status::Refused { .. }
        )
    }
}

/// Where `record` stands at `now`.
pub fn status(record: Option<&Record>, now: i64) -> Status {
    let Some(r) = record else {
        return Status::None;
    };
    let now = now.max(r.seen_at);
    let until = r.granted_at.saturating_add(GRACE);
    if now >= until {
        return Status::Ended {
            refused: r.answer == LastAnswer::Refused,
        };
    }
    match r.answer {
        LastAnswer::Granted => Status::Active { until },
        LastAnswer::Unreachable => Status::Unverified { until },
        LastAnswer::Refused => Status::Refused { until },
    }
}

/// Whether Polar should be asked again at `now`.
pub fn check_due(record: &Record, now: i64) -> bool {
    let every = match record.answer {
        LastAnswer::Unreachable => RETRY_EVERY,
        LastAnswer::Granted | LastAnswer::Refused => CHECK_EVERY,
    };
    // A clock set back past the last check counts as due.
    now < record.checked_at || now - record.checked_at >= every
}

/// Whether Polar should be asked as someone comes back to the app
/// (`from_polar`: from a page of Polar's the app opened). Never while its
/// last answer, still good, was a yes: that waits for the daily check.
pub fn check_due_back(record: &Record, now: i64, from_polar: bool) -> bool {
    if matches!(status(Some(record), now), Status::Active { .. }) {
        return false;
    }
    let every = if from_polar {
        BACK_FROM_POLAR_EVERY
    } else {
        BACK_EVERY
    };
    now < record.checked_at || now - record.checked_at >= every
}

pub fn record(conn: &Connection) -> Result<Option<Record>> {
    Ok(conn
        .query_row(
            "SELECT api, organization_id, activation_id, display_key, granted_at, checked_at,
                    answer, seen_at, email, device_limit
             FROM license WHERE id = 1",
            [],
            |row| {
                Ok(Record {
                    api: row.get(0)?,
                    organization_id: row.get(1)?,
                    activation_id: row.get(2)?,
                    display_key: row.get(3)?,
                    granted_at: row.get(4)?,
                    checked_at: row.get(5)?,
                    answer: LastAnswer::parse(&row.get::<_, String>(6)?),
                    seen_at: row.get(7)?,
                    email: row.get(8)?,
                    device_limit: row.get(9)?,
                })
            },
        )
        .optional()?)
}

/// The record for `endpoint`, if this device has one there.
pub fn record_for(conn: &Connection, endpoint: &Endpoint) -> Result<Option<Record>> {
    Ok(record(conn)?.filter(|r| r.belongs_to(endpoint)))
}

/// Writes `r` as this device's license. The license's own functions are
/// the way to change it; this is for them and for tests.
pub fn save(conn: &Connection, r: &Record) -> Result<()> {
    conn.execute(
        "INSERT INTO license (id, api, organization_id, activation_id, display_key, granted_at,
           checked_at, answer, seen_at, email, device_limit)
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT (id) DO UPDATE SET api = ?1, organization_id = ?2, activation_id = ?3,
           display_key = ?4, granted_at = ?5, checked_at = ?6, answer = ?7, seen_at = ?8,
           email = ?9, device_limit = ?10",
        params![
            r.api,
            r.organization_id,
            r.activation_id,
            r.display_key,
            r.granted_at,
            r.checked_at,
            r.answer.as_str(),
            r.seen_at,
            r.email,
            r.device_limit
        ],
    )?;
    Ok(())
}

/// Where this device's license stands now with `endpoint` (none: no
/// license, as in a build without one).
pub fn current(db: &Db, endpoint: Option<&Endpoint>) -> Result<Status> {
    let Some(endpoint) = endpoint else {
        return Ok(Status::None);
    };
    let record = record_for(&db.conn(), endpoint)?;
    Ok(status(record.as_ref(), now_millis()))
}

/// How often asking the license records the time it sees: it's asked on
/// every request with the paid client, and a clock set back less than this
/// gains nothing that matters against 7 days.
const SEEN_EVERY: i64 = 60 * 1000;

/// Whether the paid client may be used now, asked each time its token is
/// used. Never without an `endpoint`, or with a license from another one.
/// It also records the time it sees (at most once a minute while the answer
/// is yes, each time it's no), so a clock set back after the 7 days doesn't
/// bring the license back. Any failure to
/// tell counts as no.
pub fn allows_paid_client(db: &Db, endpoint: Option<&Endpoint>) -> bool {
    let Some(endpoint) = endpoint else {
        return false;
    };
    let now = now_millis();
    let conn = db.conn();
    let Ok(Some(r)) = record_for(&conn, endpoint) else {
        return false;
    };
    let allowed = status(Some(&r), now).allows_paid_client();
    // A no is always recorded: the first one past the 7 days may come
    // within the minute, and a clock set back after it must not undo it.
    if now > r.seen_at
        && (now > r.seen_at + SEEN_EVERY || !allowed)
        && conn
            .execute("UPDATE license SET seen_at = ?1 WHERE id = 1", params![now])
            .is_err()
    {
        return false;
    }
    allowed
}

fn key(secrets: &dyn SecretStore) -> Result<String> {
    secrets
        .get(KEY_SECRET)?
        .ok_or_else(|| CoreError::License("No license key is saved on this computer.".into()))
}

/// One change to the license at a time in this copy of the app: an
/// activation, a check, a deactivation or Delete all data waits for the one
/// before it, so none acts on a license another has just replaced or
/// removed. (Two copies on one database is a developer's setup only.)
static CHANGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Activates `key` on this device: Polar counts the device against the
/// license, then the key goes in the keychain and the activation in the
/// database. A license already here stays until the new one is saved; then
/// its place on Polar is freed (if that fails, it can be removed in Polar's
/// customer portal). The same key again is checked, not counted twice,
/// unless Polar refuses it (this device removed in the portal, say): then
/// it's activated again, and unless Polar couldn't be reached and the
/// license no longer allows the paid client: then it fails as a network
/// error, as a new key would. If saving fails after Polar counted the
/// device, the place is given back.
pub async fn activate(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
) -> Result<Status> {
    let key = key_in(key).ok_or_else(|| CoreError::Invalid(NOT_ONE_KEY.into()))?;
    if key.is_empty() {
        return Err(CoreError::Invalid("Enter a license key.".into()));
    }
    let _one = CHANGING.lock().await;
    let old = record_for(&db.conn(), endpoint)?;
    let old_key = secrets.get(KEY_SECRET)?;
    if old.is_some() && old_key.as_deref() == Some(key) {
        let status = check_now(db, secrets, http, endpoint).await?;
        let answer = record_for(&db.conn(), endpoint)?.map(|r| r.answer);
        if answer == Some(LastAnswer::Unreachable) && !status.allows_paid_client() {
            return Err(CoreError::Network("Polar couldn't be reached".into()));
        }
        if answer != Some(LastAnswer::Refused) {
            return Ok(status);
        }
    }
    let activated = polar::activate(http, endpoint, key, polar::device_label()).await?;
    let now = now_millis();
    let saved = save_activation(
        db,
        secrets,
        endpoint,
        key,
        old_key.as_deref(),
        activated,
        now,
    );
    let new = match saved {
        Ok(new) => new,
        Err((e, activation_id)) => {
            let _ = polar::deactivate(http, endpoint, key, &activation_id).await;
            return Err(e);
        }
    };
    if let (Some(old), Some(old_key)) = (old, old_key) {
        if old.activation_id != new.activation_id {
            let _ = polar::deactivate(http, endpoint, &old_key, &old.activation_id).await;
        }
    }
    Ok(status(Some(&new), new.seen_at))
}

/// Saves a new activation: the key in the keychain, then the record. On a
/// failure the keychain gets back `old_key`, and the activation's ID comes
/// back with the error so its place can be freed.
fn save_activation(
    db: &Db,
    secrets: &dyn SecretStore,
    endpoint: &Endpoint,
    key: &str,
    old_key: Option<&str>,
    activated: polar::Activated,
    now: i64,
) -> std::result::Result<Record, (CoreError, String)> {
    let seen = match record(&db.conn()) {
        Ok(r) => r.map_or(now, |r| r.seen_at.max(now)),
        Err(e) => return Err((e, activated.activation_id)),
    };
    let new = Record {
        api: endpoint.api.clone(),
        organization_id: endpoint.organization_id.clone(),
        activation_id: activated.activation_id,
        display_key: activated.key.display_key,
        email: activated.key.email,
        device_limit: activated.key.device_limit,
        granted_at: seen,
        checked_at: now,
        answer: LastAnswer::Granted,
        seen_at: seen,
    };
    if let Err(e) = secrets.set(KEY_SECRET, key) {
        return Err((e, new.activation_id));
    }
    let written = save(&db.conn(), &new);
    if let Err(e) = written {
        let _ = match old_key {
            Some(k) => secrets.set(KEY_SECRET, k),
            None => secrets.delete(KEY_SECRET),
        };
        return Err((e, new.activation_id));
    }
    Ok(new)
}

/// Asks Polar about this device's license and records the answer. Without
/// a license with `endpoint` it asks nothing. An answer Polar couldn't give
/// (no connection, an error on its side) is recorded as unreachable, not as
/// a no. The answer is recorded only for the activation it was about.
pub async fn check(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<Status> {
    let _one = CHANGING.lock().await;
    check_now(db, secrets, http, endpoint).await
}

async fn check_now(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<Status> {
    let saved = record_for(&db.conn(), endpoint)?;
    let Some(r) = saved else {
        return Ok(Status::None);
    };
    let key = key(secrets)?;
    let answer = polar::validate(http, endpoint, &key, &r.activation_id).await;
    let now = now_millis();
    let (answer, granted) = match answer {
        Ok(polar::Answer::Granted(g)) => (LastAnswer::Granted, Some(g)),
        Ok(polar::Answer::Refused) => (LastAnswer::Refused, None),
        Err(_) => (LastAnswer::Unreachable, None),
    };
    // A yes counts from the latest time seen, so a clock set back neither
    // stretches the 7 days nor cuts them short.
    let conn = db.conn();
    conn.execute(
        "UPDATE license SET
           checked_at = ?2,
           answer = ?3,
           seen_at = MAX(seen_at, ?2),
           granted_at = CASE WHEN ?4 IS NULL THEN granted_at ELSE MAX(seen_at, ?2) END,
           display_key = COALESCE(?4, display_key),
           email = CASE WHEN ?4 IS NULL THEN email ELSE ?5 END,
           device_limit = CASE WHEN ?4 IS NULL THEN device_limit ELSE ?6 END
         WHERE id = 1 AND activation_id = ?1",
        params![
            r.activation_id,
            now,
            answer.as_str(),
            granted.as_ref().map(|g| &g.display_key),
            granted.as_ref().and_then(|g| g.email.as_ref()),
            granted.as_ref().and_then(|g| g.device_limit)
        ],
    )?;
    let after = record_for(&conn, endpoint)?;
    Ok(status(after.as_ref(), now))
}

/// Checks only when one is due (`check_due`). The app looks every few
/// minutes.
pub async fn check_if_due(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<Status> {
    check_when(db, secrets, http, endpoint, |r| check_due(r, now_millis())).await
}

/// Checks as someone comes back to the app, when that's due
/// (`check_due_back`).
pub async fn check_back(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    from_polar: bool,
) -> Result<Status> {
    check_when(db, secrets, http, endpoint, |r| {
        check_due_back(r, now_millis(), from_polar)
    })
    .await
}

async fn check_when(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    due: impl Fn(&Record) -> bool,
) -> Result<Status> {
    // Decided under the lock: a license activated meanwhile was just
    // checked, and isn't asked about again.
    let _one = CHANGING.lock().await;
    let due = record_for(&db.conn(), endpoint)?.is_some_and(|r| due(&r));
    if due {
        check_now(db, secrets, http, endpoint).await
    } else {
        current(db, Some(endpoint))
    }
}

/// Frees this device's place on the license with Polar, then forgets the
/// key and the activation. If Polar can't be reached, nothing is forgotten,
/// so the place isn't left taken without a way to free it from here. A
/// license from another Polar store is only forgotten: its key isn't sent
/// to this one.
pub async fn deactivate(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<()> {
    let _one = CHANGING.lock().await;
    deactivate_now(db, secrets, http, endpoint).await
}

async fn deactivate_now(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<()> {
    let saved = record_for(&db.conn(), endpoint)?;
    if let (Some(r), Some(key)) = (saved, secrets.get(KEY_SECRET)?) {
        polar::deactivate(http, endpoint, &key, &r.activation_id).await?;
    }
    forget(db, secrets)
}

/// Delete all data: frees this device's place with Polar when `polar` is
/// given and can be reached, then forgets the license either way.
pub async fn erase(
    db: &Db,
    secrets: &dyn SecretStore,
    polar: Option<(&reqwest::Client, &Endpoint)>,
) -> Result<()> {
    let _one = CHANGING.lock().await;
    if let Some((http, endpoint)) = polar {
        let _ = deactivate_now(db, secrets, http, endpoint).await;
    }
    forget(db, secrets)
}

/// Forgets the license here without telling Polar.
pub fn forget(db: &Db, secrets: &dyn SecretStore) -> Result<()> {
    secrets.delete(KEY_SECRET)?;
    db.conn().execute("DELETE FROM license", [])?;
    Ok(())
}

/// Whether this device has a license recorded, from any Polar store.
pub fn has_record(db: &Db) -> Result<bool> {
    Ok(record(&db.conn())?.is_some())
}

#[cfg(test)]
mod tests;
