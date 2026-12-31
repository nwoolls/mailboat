//! The paid option's license (docs/PAID.md → The license): a license key, kept
//! in the keychain (`places`), activated on this device and checked with the
//! store about once a day. The paid client is used while the store's last yes is less than
//! 7 days old (`GRACE`): through a day without a connection, and through the
//! days after the store starts saying no (a subscription that ended, a trial
//! that ran out, this device removed), which then takes the same path once the
//! 7 days are over.
//!
//! Only a build with the paid client and the seller's ID at the store
//! (`store::BUILD`) has an `Endpoint`, and nothing here contacts the store
//! before someone activates a key: the free route makes no request it didn't
//! make before.

mod freemius;
mod places;
pub mod store;

use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};

use crate::auth::tokens::SecretStore;
use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};
use places::Place;
use store::{looks_like_key, KEY_SECRET};

const DAY: i64 = 24 * 60 * 60 * 1000;

/// How long the paid client stays in use after the store's last yes.
pub const GRACE: i64 = 7 * DAY;
/// How often the store is asked.
pub const CHECK_EVERY: i64 = DAY;
/// How soon to ask again after the store couldn't be reached.
pub const RETRY_EVERY: i64 = 60 * 60 * 1000;

/// How soon the store is asked again when someone comes back to the app and its
/// last answer wasn't a yes: they may have renewed meanwhile.
pub const BACK_EVERY: i64 = 60 * 1000;
/// The same when the app had opened one of the store's pages for them: the
/// store may take a moment to count a payment, so it's asked a few times.
pub const BACK_FROM_STORE_EVERY: i64 = 5 * 1000;

/// The store, as this build talks to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    /// The API's address.
    pub api: String,
    /// Which of the store's sellers this is (Freemius's product ID).
    pub organization_id: String,
}

impl Endpoint {
    /// The build's, set while building (`store::BUILD`).
    /// None in a build without the paid client, or without a seller.
    /// It can't be changed when the app runs: a license from a store of
    /// someone's own would otherwise pass.
    pub fn built_in() -> Option<Endpoint> {
        Self::from_parts(crate::auth::paid::available(), store::BUILD.seller)
    }

    fn from_parts(paid_client: bool, seller: Option<&str>) -> Option<Endpoint> {
        let seller = seller.map(str::trim).filter(|s| !s.is_empty())?;
        paid_client.then(|| Endpoint {
            api: store::API.to_string(),
            organization_id: seller.to_string(),
        })
    }
}

/// The store's checkout for this build (`store::BUILD`), where the trial
/// starts. None without the endpoint, or when it isn't set.
pub fn checkout_page() -> Option<&'static str> {
    page(Endpoint::built_in().is_some(), store::BUILD.checkout)
}

/// The link that opens it (`store::checkout_link`).
pub fn checkout_link() -> Option<String> {
    store::checkout_link(checkout_page()?)
}

/// The store's customer portal for this build (`store::BUILD`), where
/// people find their key, change their plan and remove computers.
pub fn portal_page() -> Option<&'static str> {
    page(Endpoint::built_in().is_some(), store::BUILD.portal)
}

/// What the subscription costs, as the screens show it ("$3").
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Price {
    pub monthly: String,
    pub yearly: String,
}

/// The price this build shows beside the checkout, set while building
/// (`store::BUILD`, in US dollars: `3` or `3.50`). None without the checkout,
/// or unless both are amounts. The store's checkout shows what is really
/// charged.
pub fn price() -> Option<Price> {
    price_from(
        checkout_page().is_some(),
        store::BUILD.monthly_price,
        store::BUILD.yearly_price,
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
pub fn not_one_key() -> String {
    format!("Paste only the license key, as {} shows it.", store::NAME)
}

/// The license key in `text`. A paste that is one word is the key, as typed,
/// whatever its shape. In a longer paste (a line from an email), it's the one
/// word shaped like the store's keys (`store::looks_like_key`). A word is taken
/// without what wraps it (`key_shaped`). None when it can't tell: two different key-shaped words, or none.
/// Nothing else in a paste is sent.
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

/// `word` without what wraps it, taken off one mark at a time until it's shaped
/// like a key, which can itself end in punctuation: quotes and brackets only
/// in matching pairs, and punctuation after it. A key may start with
/// punctuation too, so nothing in front is dropped without its partner after.
fn key_shaped(word: &str) -> &str {
    const PAIRS: [(char, char); 7] = [
        ('(', ')'),
        ('[', ']'),
        ('{', '}'),
        ('<', '>'),
        ('"', '"'),
        ('\'', '\''),
        ('\u{201C}', '\u{201D}'),
    ];
    let mut word = word;
    while !looks_like_key(word) {
        let inner = PAIRS
            .iter()
            .find_map(|&(open, close)| word.strip_prefix(open)?.strip_suffix(close))
            .or_else(|| word.strip_suffix(['.', ',', ';', ':', '!', '?']));
        match inner {
            Some(inner) => word = inner,
            None => break,
        }
    }
    word
}

/// The store's last answer, as recorded.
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
    /// The store it was activated with (`Endpoint`): a build with
    /// another one, or none, doesn't honor it or send its key anywhere.
    pub api: String,
    pub organization_id: String,
    pub activation_id: String,
    /// The key as the store shows it, partly hidden, for Settings.
    pub display_key: String,
    /// The email address the license was bought with, for Settings.
    pub email: Option<String>,
    /// How many computers the license covers, for Settings.
    pub device_limit: Option<i64>,
    /// When the store last said yes.
    pub granted_at: i64,
    /// When the store was last asked, and what came of it.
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
    /// The store's last answer was yes. Usable until `until`.
    Active { until: i64 },
    /// The store couldn't be reached since its last yes. Usable until `until`.
    Unverified { until: i64 },
    /// The store stopped accepting the key or this device. Usable until
    /// `until`.
    Refused { until: i64 },
    /// 7 days have passed since the store's last yes: the paid client isn't
    /// used. `refused` says whether the store said no, or couldn't be reached.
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

/// Whether the store should be asked again at `now`.
pub fn check_due(record: &Record, now: i64) -> bool {
    let every = match record.answer {
        LastAnswer::Unreachable => RETRY_EVERY,
        LastAnswer::Granted | LastAnswer::Refused => CHECK_EVERY,
    };
    // A clock set back past the last check counts as due.
    now < record.checked_at || now - record.checked_at >= every
}

/// Whether the store should be asked as someone comes back to the app
/// (`from_store`: from one of the store's pages, opened by the app). Never
/// while its last answer, still good, was a yes: that waits for the daily
/// check.
pub fn check_due_back(record: &Record, now: i64, from_store: bool) -> bool {
    if matches!(status(Some(record), now), Status::Active { .. }) {
        return false;
    }
    let every = if from_store {
        BACK_FROM_STORE_EVERY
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

/// The key of the license `r`.
fn key_of(secrets: &dyn SecretStore, r: &Record) -> Result<String> {
    places::all(secrets)?
        .into_iter()
        .find(|p| p.activation_id == r.activation_id)
        .map(|p| p.key)
        .ok_or_else(|| CoreError::License("No license key is saved on this computer.".into()))
}

/// One change to the license at a time in this copy of the app: an
/// activation, a check, a deactivation or Delete all data waits for the one
/// before it, so none acts on a license another has just replaced or
/// removed. (Two copies on one database is a developer's setup only.)
static CHANGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Activates `key` on this device. The store counts the device against the
/// license, the place it took is saved in the keychain (`places`), and only
/// then is the store asked whether the license is good. After a yes, the
/// place becomes the license here and the one before it is given back. After
/// anything else, the new place is given back and the license already here
/// stays. A place that can't be given back stays on the list for
/// `give_back`, and the same key again gives it back before taking another.
///
/// The license's own key is checked, not counted twice, unless the store
/// refuses it (this device removed in the portal, say): then it's activated
/// again. If the store couldn't be reached and the license no longer allows the
/// paid client, that fails as a network error, as a new key would.
pub async fn activate(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    key: &str,
) -> Result<Status> {
    let key = key_in(key).ok_or_else(|| CoreError::Invalid(not_one_key()))?;
    if key.is_empty() {
        return Err(CoreError::Invalid("Enter a license key.".into()));
    }
    let _one = CHANGING.lock().await;
    let here = record_for(&db.conn(), endpoint)?.map(|r| r.activation_id);
    let mut with_key = places::all(secrets)?;
    with_key.retain(|p| p.key == key && p.belongs_to(endpoint));
    if with_key
        .iter()
        .any(|p| Some(&p.activation_id) == here.as_ref())
    {
        let status = check_now(db, secrets, http, endpoint).await?;
        let answer = record_for(&db.conn(), endpoint)?.map(|r| r.answer);
        if answer == Some(LastAnswer::Unreachable) && !status.allows_paid_client() {
            return Err(CoreError::Network(format!(
                "{} couldn't be reached",
                store::NAME
            )));
        }
        if answer != Some(LastAnswer::Refused) {
            return Ok(status);
        }
    }
    for left in with_key {
        if Some(&left.activation_id) == here.as_ref() {
            continue;
        }
        // Never made the license, even if the store would say yes: an earlier
        // try at giving it back may still be on its way there. Without an
        // answer nothing more is taken. A refusal doesn't stop someone from
        // using their key.
        match free(secrets, http, endpoint, &left).await {
            Ok(()) | Err(CoreError::License(_)) => {}
            Err(e) => return Err(e),
        }
    }
    let activation_id = store::activate(http, endpoint, key, store::device_label()).await?;
    let new = Place::new(endpoint, &activation_id, key);
    if let Err(e) = places::add(secrets, new.clone()) {
        let _ = store::deactivate(http, endpoint, key, &activation_id).await;
        return Err(e);
    }
    let failed = match store::validate(http, endpoint, key, &activation_id).await {
        Ok(store::Answer::Granted(g)) => {
            return adopt(db, secrets, http, endpoint, &new, g).await;
        }
        Ok(store::Answer::Expired | store::Answer::Refused) => {
            CoreError::License(store::CANT_USE_HERE.into())
        }
        Err(e) => e,
    };
    let _ = free(secrets, http, endpoint, &new).await;
    Err(failed)
}

/// Makes `place` the license here, after the store's yes. The one before it is
/// then given back, best effort. If it can't be saved, the license already
/// here stays and `place` is the one given back.
async fn adopt(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    place: &Place,
    granted: store::Granted,
) -> Result<Status> {
    let saved = save_granted(&db.conn(), endpoint, place, granted);
    let new = match saved {
        Ok(new) => new,
        Err(e) => {
            let _ = free(secrets, http, endpoint, place).await;
            return Err(e);
        }
    };
    let _ = give_back_now(db, secrets, http, endpoint).await;
    Ok(status(Some(&new), new.seen_at))
}

/// Reads the latest time seen and writes the license under one hold of the
/// database, so a time recorded meanwhile isn't undone.
fn save_granted(
    conn: &Connection,
    endpoint: &Endpoint,
    place: &Place,
    granted: store::Granted,
) -> Result<Record> {
    let now = now_millis();
    let seen = record(conn)?.map_or(now, |r| r.seen_at.max(now));
    let new = Record {
        api: endpoint.api.clone(),
        organization_id: endpoint.organization_id.clone(),
        activation_id: place.activation_id.clone(),
        display_key: granted.display_key,
        email: granted.email,
        device_limit: granted.device_limit,
        granted_at: seen,
        checked_at: now,
        answer: LastAnswer::Granted,
        seen_at: seen,
    };
    save(conn, &new)?;
    Ok(new)
}

/// Gives `place` back to the store, then takes it off the list. If the list
/// can't be saved, the store says next time that the place is gone.
async fn free(
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    place: &Place,
) -> Result<()> {
    store::deactivate(http, endpoint, &place.key, &place.activation_id).await?;
    let _ = places::remove(secrets, &place.activation_id);
    Ok(())
}

/// How long giving places back may take, in the background too, since an
/// activation or a removal waits for it. What is left by then is tried again
/// later.
const GIVE_BACK_WAIT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });

/// Gives back the places this device took and doesn't use (`places`). Returns
/// whether any is still to be given back. It never touches the license here,
/// nor makes a place into one: that takes someone entering the key. Without
/// such a place the store isn't asked anything.
pub async fn give_back(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<bool> {
    let _one = CHANGING.lock().await;
    give_back_now(db, secrets, http, endpoint).await
}

async fn give_back_now(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<bool> {
    // A record that can't be read is an error, so the license in use is never
    // taken for a place left over.
    let used = record(&db.conn())?.map(|r| r.activation_id);
    let mut unused = places::all(secrets)?;
    unused.retain(|p| Some(&p.activation_id) != used.as_ref() && p.belongs_to(endpoint));
    let freeing = async {
        let mut left = false;
        for place in &unused {
            match free(secrets, http, endpoint, place).await {
                Ok(()) => {}
                // No answer for one means none for the rest.
                Err(CoreError::Network(_)) => return true,
                Err(_) => left = true,
            }
        }
        left
    };
    let done = tokio::time::timeout(GIVE_BACK_WAIT, freeing).await;
    Ok(done.unwrap_or(true))
}

/// Asks the store about this device's license and records the answer. Without
/// a license with `endpoint` it asks nothing. An answer the store couldn't give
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

/// Where renewing leads (`renewal`). No `Debug`, since it can hold the key.
pub enum Renewal {
    /// The license has ended: this link pays for it again.
    Checkout(String),
    /// The store said yes: there's nothing to renew.
    NotNeeded,
    /// Anything else, for the person to look at in the store's portal: this
    /// computer may only have been removed, with the subscription still
    /// running, and paying again would charge twice.
    Portal,
}

/// Asks the store about this device's license, records the answer as `check`
/// does, and says where renewing leads, with `checkout` as the store's
/// checkout. Asked right before anyone is sent to pay, since they may have
/// renewed already, on another computer or from the store's email.
pub async fn renewal(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
    checkout: Option<&str>,
) -> Result<Renewal> {
    let _one = CHANGING.lock().await;
    let Some(r) = record_for(&db.conn(), endpoint)? else {
        return Ok(Renewal::Portal);
    };
    let key = key_of(secrets, &r)?;
    let answer = store::validate(http, endpoint, &key, &r.activation_id).await;
    let to = match &answer {
        Ok(store::Answer::Granted(_)) => Renewal::NotNeeded,
        Ok(store::Answer::Expired) => checkout
            .and_then(|page| store::renewal_link(page, &key))
            .map_or(Renewal::Portal, Renewal::Checkout),
        _ => Renewal::Portal,
    };
    save_answer(db, endpoint, &r, answer)?;
    Ok(to)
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
    let key = key_of(secrets, &r)?;
    let answer = store::validate(http, endpoint, &key, &r.activation_id).await;
    save_answer(db, endpoint, &r, answer)
}

/// Records what the store said about the license `r`.
fn save_answer(
    db: &Db,
    endpoint: &Endpoint,
    r: &Record,
    answer: Result<store::Answer>,
) -> Result<Status> {
    let now = now_millis();
    let (answer, granted) = match answer {
        Ok(store::Answer::Granted(g)) => (LastAnswer::Granted, Some(g)),
        Ok(store::Answer::Expired | store::Answer::Refused) => (LastAnswer::Refused, None),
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
    from_store: bool,
) -> Result<Status> {
    check_when(db, secrets, http, endpoint, |r| {
        check_due_back(r, now_millis(), from_store)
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

/// Stops using the license on this device, then gives its place back to the
/// store. Leaving doesn't wait for the store: a place it can't free now stays
/// on the list for `give_back`. A license from another store isn't sent to
/// this one.
pub async fn deactivate(
    db: &Db,
    secrets: &dyn SecretStore,
    http: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<()> {
    let _one = CHANGING.lock().await;
    db.conn().execute("DELETE FROM license", [])?;
    let _ = give_back_now(db, secrets, http, endpoint).await;
    Ok(())
}

/// Delete all data: gives this device's places back when `store` is given and
/// can be reached, then forgets them and the license either way.
pub async fn erase(
    db: &Db,
    secrets: &dyn SecretStore,
    store: Option<(&reqwest::Client, &Endpoint)>,
) -> Result<()> {
    let _one = CHANGING.lock().await;
    if let Some((http, endpoint)) = store {
        for place in places::all(secrets).unwrap_or_default() {
            if place.belongs_to(endpoint) {
                let freed = free(secrets, http, endpoint, &place).await;
                if matches!(freed, Err(CoreError::Network(_))) {
                    break;
                }
            }
        }
    }
    forget(db, secrets)
}

/// Forgets the license here, and every place, without telling the store.
pub fn forget(db: &Db, secrets: &dyn SecretStore) -> Result<()> {
    secrets.delete(KEY_SECRET)?;
    db.conn().execute("DELETE FROM license", [])?;
    Ok(())
}

/// Whether this device has a license recorded, from any store.
pub fn has_record(db: &Db) -> Result<bool> {
    Ok(record(&db.conn())?.is_some())
}

#[cfg(test)]
mod tests;
