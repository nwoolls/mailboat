//! Unsubscribing from a mailing list, from the email's own headers.
//!
//! A list says how to leave it in `List-Unsubscribe` (RFC 2369): a web
//! address, a `mailto:` address, or both. With `List-Unsubscribe-Post:
//! List-Unsubscribe=One-Click` too (RFC 8058) the web address takes a
//! POST that unsubscribes at once, with no page to visit. The app offers,
//! best first: that one-click request, which it sends itself from the
//! reader's computer; an email to the `mailto:` address, sent through the
//! account the list mail came to (it lands in Sent); or the web page,
//! opened in the browser, where the reader finishes.
//!
//! Only for mail whose list headers a DKIM signature that Gmail checked
//! covers (its own `Authentication-Results` says `dkim=pass` for a
//! `DKIM-Signature` whose `h=` names `List-Unsubscribe`, and for one-click
//! `List-Unsubscribe-Post` too, as RFC 8058 asks), and never in Spam or
//! Trash, so a forged email, or a signed one replayed with headers added,
//! can't make the app contact a server or send an email (owner,
//! 2026-12-17). One-click and email are remembered per list on
//! this computer (`unsubscribed`), so the email says "Unsubscribed"
//! instead of offering it again while the list's last emails arrive; a
//! web page isn't, since the app can't know whether the reader finished.
//!
//! Sync asks Gmail for the headers with the rest (`METADATA_HEADERS`, at
//! no extra cost); an email synced before that is asked once when it
//! opens (`fill`).

use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::auth::tokens::SecretStore;
use crate::compose::{self, OutgoingMessage};
use crate::db::{now_millis, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::MessagePart;
use crate::gmail::{parse, GmailClient};
use crate::mail::local_hosts::is_local_host;
use crate::model::{AccountId, Address, MessageId};

/// The headers this reads, which sync asks Gmail for.
pub const HEADERS: [&str; 7] = [
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "List-Id",
    "Authentication-Results",
    "DKIM-Signature",
    "List-Post",
    "Auto-Submitted",
];

/// The longest address kept; a longer one isn't offered.
const MAX_ADDRESS: usize = 2048;

/// How long the one-click request may take.
const TIMEOUT: Duration = Duration::from_secs(20);

/// What an email's headers say about leaving its list, as kept in
/// `messages.list_json` (NULL there: not asked yet).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListHeaders {
    /// `List-Id`'s identifier, lower case, without its angle brackets; only
    /// when a signature Gmail passed covers it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list_id: Option<String>,
    /// The first web address (`https:`, or `http:` for a page to open).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web: Option<String>,
    /// The first `mailto:` address, whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mailto: Option<String>,
    /// `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
    #[serde(default)]
    pub one_click: bool,
    /// A signature Gmail passed covers `List-Unsubscribe`.
    #[serde(default)]
    pub signed: bool,
    /// The same signature covers `List-Unsubscribe-Post` too (RFC 8058's
    /// condition for one-click).
    #[serde(default)]
    pub post_signed: bool,
    /// Any header says a list or a program sent it, signed or not. Only for
    /// leaving mail out of To Reply (`nudges`) and of the Bcc warning
    /// (`compose::bccd`), never for unsubscribing: anyone can write one.
    #[serde(default)]
    pub automatic: bool,
}

impl ListHeaders {
    /// Read from a message's headers (`format=metadata` with `HEADERS`, or
    /// `format=full`).
    pub fn from_part(part: &MessagePart) -> Self {
        let (web, mailto) = parse::header(part, "List-Unsubscribe")
            .map(addresses)
            .unwrap_or_default();
        let passes = signed_headers(part);
        // Each header must be signed by one signature Gmail passed. A
        // header added above a signed one isn't covered by the signature,
        // but would be the one read: a second copy counts as unsigned.
        let covered = |names: &[&str]| {
            names.iter().all(|name| count(part, name) == 1)
                && passes
                    .iter()
                    .any(|signed| names.iter().all(|name| signed.iter().any(|h| h == name)))
        };
        Self {
            // Unsigned, it could name another list: the sender's address
            // stands for the list instead (`key`).
            list_id: parse::header(part, "List-Id")
                .filter(|_| covered(&["list-id"]))
                .and_then(list_id),
            web,
            mailto,
            one_click: parse::header(part, "List-Unsubscribe-Post")
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("List-Unsubscribe=One-Click")),
            signed: covered(&["list-unsubscribe"]),
            post_signed: covered(&["list-unsubscribe", "list-unsubscribe-post"]),
            automatic: ["List-Id", "List-Post", "List-Unsubscribe"]
                .iter()
                .any(|name| parse::header(part, name).is_some())
                // RFC 3834: "no" is a person's own email.
                || parse::header(part, "Auto-Submitted")
                    .is_some_and(|v| {
                        let value = v.split([';', '(', ' ']).find(|s| !s.is_empty());
                        !value.is_some_and(|s| s.trim().eq_ignore_ascii_case("no"))
                    }),
        }
    }

    /// Whether a list or a program sent it, by any header, signed or not.
    /// Never for unsubscribing (`automatic`).
    pub(crate) fn is_from_list(&self) -> bool {
        self.automatic || self.list_id.is_some() || self.web.is_some() || self.mailto.is_some()
    }

    /// How the app would unsubscribe, best first, or `None` if it can't.
    pub fn kind(&self) -> Option<UnsubscribeKind> {
        if !self.signed {
            return None;
        }
        let web = self.web.as_deref();
        let https = web.is_some_and(|w| url::Url::parse(w).is_ok_and(|u| u.scheme() == "https"));
        if self.one_click && self.post_signed && https {
            Some(UnsubscribeKind::OneClick)
        } else if self.mailto.is_some() {
            Some(UnsubscribeKind::Email)
        } else if web.is_some() {
            Some(UnsubscribeKind::Website)
        } else {
            None
        }
    }

    /// What "this list" is, to remember leaving it: its `List-Id`, else
    /// the sender's address.
    pub(crate) fn key(&self, from_email: &str) -> String {
        self.list_id
            .clone()
            .unwrap_or_else(|| from_email.trim().to_lowercase())
    }
}

/// How an email's list is left.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UnsubscribeKind {
    /// The app sends the list's one-click request.
    OneClick,
    /// The app sends an email to the list's address.
    Email,
    /// The list's page opens in the browser.
    Website,
}

/// Whether an email offers Unsubscribe, for the reader.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Unsubscribe {
    /// Synced before sync asked for the list headers: `fill` asks Gmail.
    Unknown,
    /// Not from a list the app can leave (or in Spam or Trash).
    None,
    Offered {
        kind: UnsubscribeKind,
    },
    /// Left from this computer, at this time (Unix milliseconds).
    Done {
        at: i64,
    },
}

/// What unsubscribing did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The request or the email went: the list is remembered as left.
    Unsubscribed,
    /// The list's page, to open in the browser.
    Website(String),
}

/// What the reader shows for an email, from its row: `list_json` as kept,
/// and whether it's in Spam or Trash.
pub fn state(
    conn: &Connection,
    account: AccountId,
    from_email: &str,
    list_json: Option<&str>,
    spam_or_trash: bool,
) -> Result<Unsubscribe> {
    let Some(json) = list_json else {
        return Ok(Unsubscribe::Unknown);
    };
    let headers: ListHeaders = serde_json::from_str(json).unwrap_or_default();
    let Some(kind) = headers.kind().filter(|_| !spam_or_trash) else {
        return Ok(Unsubscribe::None);
    };
    if kind != UnsubscribeKind::Website {
        if let Some(at) = left_at(conn, account, &headers.key(from_email))? {
            return Ok(Unsubscribe::Done { at });
        }
    }
    Ok(Unsubscribe::Offered { kind })
}

pub(crate) fn left_at(conn: &Connection, account: AccountId, key: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT unsubscribed_at FROM unsubscribed WHERE account_id = ?1 AND list_key = ?2",
            params![account, key],
            |r| r.get(0),
        )
        .optional()?)
}

/// An email's row, as unsubscribing needs it.
struct Row {
    account: AccountId,
    gmail_id: String,
    from_email: String,
    list_json: Option<String>,
    spam_or_trash: bool,
}

fn row(conn: &Connection, message: MessageId) -> Result<Row> {
    conn.query_row(
        "SELECT m.account_id, m.gmail_message_id, m.from_email, m.list_json,
                EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                        WHERE ml.message_id = m.id AND l.gmail_label_id IN ('SPAM', 'TRASH'))
         FROM messages m WHERE m.id = ?1",
        [message],
        |r| {
            Ok(Row {
                account: r.get(0)?,
                gmail_id: r.get(1)?,
                from_email: r.get(2)?,
                list_json: r.get(3)?,
                spam_or_trash: r.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("message {}", message.0)))
}

/// Asks Gmail for the list headers of an email synced before sync asked
/// for them, keeps them, and says what the reader offers now. Nothing is
/// asked for one already known.
pub async fn fill(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<Unsubscribe> {
    // Bound first: never hold the lock in an `if`/`match` header.
    let found = row(&db.conn(), message)?;
    if found.list_json.is_some() {
        return row_state(&db.conn(), &found);
    }
    let meta = gmail.message_headers(&found.gmail_id, &HEADERS).await?;
    // No headers at all says nothing: kept unknown, to ask again later.
    let payload = meta
        .payload
        .ok_or_else(|| CoreError::Other("Gmail sent no headers for the email".into()))?;
    let json = serde_json::to_string(&ListHeaders::from_part(&payload))?;
    // A sync may have replaced the row meanwhile (SQLite can reuse its
    // ID), so only the same email is updated, and only if still unknown.
    db.conn().execute(
        "UPDATE messages SET list_json = ?4
         WHERE id = ?1 AND account_id = ?2 AND gmail_message_id = ?3 AND list_json IS NULL",
        params![message, found.account, found.gmail_id, json],
    )?;
    let conn = db.conn();
    row_state(&conn, &row(&conn, message)?)
}

fn row_state(conn: &Connection, found: &Row) -> Result<Unsubscribe> {
    state(
        conn,
        found.account,
        &found.from_email,
        found.list_json.as_deref(),
        found.spam_or_trash,
    )
}

/// Sends the one-click request: HTTPS only, public addresses only (the
/// image client's resolver), no proxy, no redirect followed, no cookies.
#[derive(Debug, Clone)]
pub struct OneClick {
    http: reqwest::Client,
    /// Where the request goes, given its (HTTPS) address: itself, except
    /// in tests, whose stand-in server only speaks plain HTTP.
    post_to: fn(&str) -> String,
    /// Demo mode: nothing is sent, and it counts as done. Its lists are
    /// made up, on names that don't exist.
    pretend: bool,
}

impl OneClick {
    pub fn new() -> Result<Self> {
        Self::with_client(Self::builder())
    }

    /// The app's settings for the request: the image client's, so no
    /// proxy, which would resolve the address itself and skip the
    /// public-only check.
    fn builder() -> reqwest::ClientBuilder {
        crate::mail::prefetch::public_client_builder().https_only(true)
    }

    /// For demo mode: sends nothing.
    pub fn pretend() -> Result<Self> {
        Ok(Self {
            pretend: true,
            ..Self::new()?
        })
    }

    fn with_client(builder: reqwest::ClientBuilder) -> Result<Self> {
        let http = builder
            .timeout(TIMEOUT)
            // RFC 8058 asks for the answer itself; a redirect would lead
            // to a page for people, which the browser is for.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| CoreError::Other(format!("unsubscribe client: {e}")))?;
        Ok(Self {
            http,
            post_to: str::to_string,
            pretend: false,
        })
    }

    /// RFC 8058's request. Any answer below 400 counts: the RFC asks for
    /// none in particular, and some lists answer with a redirect to a
    /// confirmation page. The error never carries the address, which holds
    /// the list's token for the reader.
    async fn send(&self, url: &str) -> Result<()> {
        if self.pretend {
            return Ok(());
        }
        let response = self
            .http
            .post((self.post_to)(url))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body("List-Unsubscribe=One-Click")
            .send()
            .await
            .map_err(|e| CoreError::Network(e.without_url().to_string()))?;
        let status = response.status();
        if status.as_u16() >= 400 {
            return Err(CoreError::Api {
                status: status.as_u16(),
                message: "the list’s server refused the request".into(),
            });
        }
        Ok(())
    }
}

/// Unsubscribes from an email's list as `state` offers it. The owner has
/// confirmed it first (the reader's dialog).
pub async fn run(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    one_click: &OneClick,
    message: MessageId,
) -> Result<Outcome> {
    let found = row(&db.conn(), message)?;
    let headers: ListHeaders = found
        .list_json
        .as_deref()
        .and_then(|j| serde_json::from_str(j).ok())
        .unwrap_or_default();
    let kind = headers
        .kind()
        .filter(|_| !found.spam_or_trash)
        .ok_or_else(|| CoreError::Invalid("This email has no way to unsubscribe.".into()))?;
    let key = headers.key(&found.from_email);
    // A second confirmation (a reader that hadn't caught up yet) sends
    // nothing more.
    // Bound first: never hold the lock in an `if` header.
    let already = left_at(&db.conn(), found.account, &key)?;
    if kind != UnsubscribeKind::Website && already.is_some() {
        return Ok(Outcome::Unsubscribed);
    }
    match kind {
        UnsubscribeKind::OneClick => {
            let url = headers.web.as_deref().unwrap_or_default();
            one_click.send(url).await?;
        }
        UnsubscribeKind::Email => {
            let mailto = headers.mailto.as_deref().unwrap_or_default();
            let account = crate::db::accounts::get(&db.conn(), found.account)?;
            // The server's or the composer's own words could quote the
            // list's address, which carries its token: say it plainly.
            compose::send(db, gmail, secrets, &unsubscribe_email(&account, mailto)?)
                .await
                .map_err(|e| match e {
                    CoreError::Invalid(_) => {
                        CoreError::Invalid("The list’s unsubscribe address isn’t valid.".into())
                    }
                    CoreError::Api { status, .. } => CoreError::Api {
                        status,
                        message: "the mail server refused the unsubscribe email".into(),
                    },
                    other => other,
                })?;
        }
        UnsubscribeKind::Website => {
            return Ok(Outcome::Website(headers.web.unwrap_or_default()));
        }
    }
    db.conn().execute(
        "INSERT INTO unsubscribed (account_id, list_key, unsubscribed_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, list_key) DO UPDATE SET unsubscribed_at = excluded.unsubscribed_at",
        params![found.account, key, now_millis()],
    )?;
    Ok(Outcome::Unsubscribed)
}

/// The email a `mailto:` list asks for, from the account's own address:
/// the subject and text it gives, or "unsubscribe" for each it leaves out.
fn unsubscribe_email(account: &crate::model::Account, mailto: &str) -> Result<OutgoingMessage> {
    // The composer's own check quotes a bad address in its error; this
    // one says nothing about it.
    let (link, to) = mailto_recipients(mailto)
        .ok_or_else(|| CoreError::Invalid("The list’s unsubscribe address isn’t valid.".into()))?;
    let or_default = |s: String| {
        if s.trim().is_empty() {
            "unsubscribe".to_string()
        } else {
            s
        }
    };
    Ok(OutgoingMessage {
        account_id: account.id,
        from: Address {
            name: account.display_name.clone(),
            email: account.email.clone(),
        },
        to,
        cc: Vec::new(),
        bcc: Vec::new(),
        subject: or_default(link.subject),
        text: or_default(link.body),
        html: None,
        attachments: Vec::new(),
        draft: None,
        forwarded: Vec::new(),
        inline_images: Vec::new(),
        replying_to: None,
    })
}

/// The first usable web and `mailto:` addresses in `List-Unsubscribe`
/// (RFC 2369): `<…>` entries, comma-separated, with (comments) between
/// them skipped. Anything else ends the list there. A web address must
/// name a public host, and a `mailto:` address valid recipients.
fn addresses(value: &str) -> (Option<String>, Option<String>) {
    let mut entries = Vec::new();
    let mut inside: Option<String> = None;
    let mut depth = 0usize;
    let mut expecting = true;
    for c in value.chars() {
        if let Some(entry) = inside.as_mut() {
            if c == '>' {
                entries.extend(inside.take());
                expecting = false;
            } else {
                entry.push(c);
            }
            continue;
        }
        match c {
            '(' => depth += 1,
            ')' if depth > 0 => depth -= 1,
            _ if depth > 0 => {}
            '<' if expecting => inside = Some(String::new()),
            ',' => expecting = true,
            c if c.is_whitespace() => {}
            _ => break,
        }
    }
    let mut web = None;
    let mut mailto = None;
    for entry in entries {
        // Folded headers can leave spaces inside the brackets.
        let entry: String = entry.chars().filter(|c| !c.is_whitespace()).collect();
        if entry.is_empty() || entry.len() > MAX_ADDRESS {
            continue;
        }
        let lower = entry.to_ascii_lowercase();
        if lower.starts_with("mailto:") {
            if mailto.is_none() && mailto_recipients(&entry).is_some() {
                mailto = Some(entry);
            }
        } else if (lower.starts_with("https://") || lower.starts_with("http://"))
            && public_web(&entry)
        {
            web.get_or_insert(entry);
        }
    }
    (web, mailto)
}

/// A `mailto:` address and its recipients, if there is at least one and
/// each entry is exactly one valid address (nothing dropped on the way).
fn mailto_recipients(mailto: &str) -> Option<(crate::mail::mailto::Mailto, Vec<Address>)> {
    let link = crate::mail::mailto::parse(mailto)?;
    let mut to = Vec::new();
    for entry in &link.to {
        let parsed = parse::parse_address_list(entry);
        match parsed.as_slice() {
            [one] if compose::mime::valid_email(&one.email) => to.push(one.clone()),
            _ => return None,
        }
    }
    (!to.is_empty()).then_some((link, to))
}

/// A web address on a public host: never the reader's own computer or
/// network ("Images from local or private hosts" has the same rule).
fn public_web(address: &str) -> bool {
    url::Url::parse(address).is_ok_and(|u| {
        matches!(u.scheme(), "https" | "http")
            && u.username().is_empty()
            && u.password().is_none()
            && u.host().is_some_and(|h| !is_local_host(&h))
    })
}

/// `List-Id`'s identifier: the part in angle brackets (RFC 2919), else the
/// whole value, lower case.
fn list_id(value: &str) -> Option<String> {
    let inner = match (value.rfind('<'), value.rfind('>')) {
        (Some(start), Some(end)) if start < end => &value[start + 1..end],
        _ => value,
    };
    let id = inner.trim().to_lowercase();
    (!id.is_empty() && id.len() <= MAX_ADDRESS).then_some(id)
}

/// How many times a header appears.
fn count(part: &MessagePart, name: &str) -> usize {
    part.headers
        .iter()
        .filter(|h| h.name.eq_ignore_ascii_case(name))
        .count()
}

/// For each DKIM signature Gmail passed, the headers (lower case) it
/// covers: the `h=` of the `DKIM-Signature` that Gmail's
/// `Authentication-Results` names in a `dkim=pass`. Gmail puts its
/// `Authentication-Results` above every header that came with the email,
/// so only the first one counts: a sender can write any below it. A pass
/// names its signature by the start of its `b=` (`header.b`); one that
/// doesn't, or names it ambiguously, counts for nothing.
fn signed_headers(part: &MessagePart) -> Vec<Vec<String>> {
    let Some(first) = part
        .headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("Authentication-Results"))
    else {
        return Vec::new();
    };
    let mut results = result_parts(&first.value).into_iter();
    let server = results.next().unwrap_or_default();
    if !words(&server)
        .first()
        .is_some_and(|w| w.eq_ignore_ascii_case("mx.google.com"))
    {
        return Vec::new();
    }
    let signatures: Vec<Signature> = part
        .headers
        .iter()
        .filter(|h| h.name.eq_ignore_ascii_case("DKIM-Signature"))
        .map(|h| Signature::read(&h.value))
        .collect();
    results
        .filter_map(|r| Pass::read(&r))
        .filter_map(|pass| {
            // Anyone can add a signature that fails but starts like the one
            // that passed: when several match, only what all of them cover
            // counts.
            let mut matching = signatures.iter().filter(|sig| pass.names(sig));
            let mut common = matching.next()?.headers.clone();
            for other in matching {
                common.retain(|h| other.headers.contains(h));
            }
            Some(common)
        })
        .collect()
}

/// An `Authentication-Results` value (RFC 8601) split at its top-level
/// `;`, unfolded, with (comments) taken out. A quoted string is kept
/// whole, whatever it holds.
fn result_parts(value: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let (mut depth, mut quoted, mut escaped) = (0usize, false, false);
    for c in value.chars() {
        let last = parts.len() - 1;
        if escaped {
            escaped = false;
            if depth == 0 {
                parts[last].push(c);
            }
            continue;
        }
        match c {
            '\\' if quoted || depth > 0 => {
                escaped = true;
                if depth == 0 {
                    parts[last].push(c);
                }
            }
            '"' if depth == 0 => {
                quoted = !quoted;
                parts[last].push(c);
            }
            '(' if !quoted => depth += 1,
            ')' if !quoted && depth > 0 => depth -= 1,
            _ if depth > 0 => {}
            ';' if !quoted => parts.push(String::new()),
            c if c.is_whitespace() => parts[last].push(' '),
            c => parts[last].push(c),
        }
    }
    parts.into_iter().map(|p| p.trim().to_string()).collect()
}

/// A result's words, a quoted string being one, with any spaces around
/// `=` closed up: `dkim = pass` is `dkim=pass`.
fn words(result: &str) -> Vec<String> {
    let mut raw = vec![String::new()];
    let (mut quoted, mut escaped) = (false, false);
    for c in result.chars() {
        let last = raw.len() - 1;
        if escaped {
            escaped = false;
        } else if c == '\\' && quoted {
            escaped = true;
        } else if c == '"' {
            quoted = !quoted;
        } else if c == ' ' && !quoted {
            raw.push(String::new());
            continue;
        }
        raw[last].push(c);
    }
    let mut out: Vec<String> = Vec::new();
    for word in raw.into_iter().filter(|w| !w.is_empty()) {
        match out.last_mut() {
            Some(prev) if prev.ends_with('=') || word.starts_with('=') => prev.push_str(&word),
            _ => out.push(word),
        }
    }
    out
}

/// One `dkim=pass` in `Authentication-Results`.
struct Pass {
    /// `header.b`: the start of the signature's `b=`, lower case.
    b: String,
    /// `header.d`, `header.i` and `header.s`, when given, lower case.
    domain: Option<String>,
    identity: Option<String>,
    selector: Option<String>,
}

impl Pass {
    /// `None` for any other result, or one that names its signature
    /// ambiguously: no `header.b`, or a property twice. A quoted value is
    /// read without its quotes: Gmail quotes a `header.b` holding a `/`.
    fn read(result: &str) -> Option<Self> {
        let words = words(result);
        let (first, props) = words.split_first()?;
        if !first.eq_ignore_ascii_case("dkim=pass") {
            return None;
        }
        let mut b = None;
        let (mut domain, mut identity, mut selector) = (None, None, None);
        for prop in props {
            let Some((key, value)) = prop.split_once('=') else {
                continue;
            };
            let slot = match key.to_ascii_lowercase().as_str() {
                "header.b" => &mut b,
                "header.d" => &mut domain,
                "header.i" => &mut identity,
                "header.s" => &mut selector,
                _ => continue,
            };
            let value = unquote(value);
            if slot.is_some() || value.is_empty() {
                return None;
            }
            *slot = Some(value.to_ascii_lowercase());
        }
        Some(Pass {
            b: b?,
            domain,
            identity,
            selector,
        })
    }

    /// Whether this pass is for that signature: its `b=` starts with
    /// `header.b`, and every other property given agrees with it.
    fn names(&self, sig: &Signature) -> bool {
        sig.b.to_ascii_lowercase().starts_with(&self.b)
            && self
                .domain
                .as_ref()
                .is_none_or(|d| sig.domain.as_ref() == Some(d))
            && self
                .selector
                .as_ref()
                .is_none_or(|s| sig.selector.as_ref() == Some(s))
            && self.identity.as_ref().is_none_or(|i| sig.has_identity(i))
    }
}

/// A property's value without its quotes and escapes, if quoted.
fn unquote(value: &str) -> String {
    let Some(inner) = value.strip_prefix('"').and_then(|v| v.strip_suffix('"')) else {
        return value.to_string();
    };
    let mut out = String::new();
    let mut escaped = false;
    for c in inner.chars() {
        if c == '\\' && !escaped {
            escaped = true;
        } else {
            out.push(c);
            escaped = false;
        }
    }
    out
}

/// The parts of a `DKIM-Signature` (RFC 6376) that say what it signed,
/// lower case except `b=`.
struct Signature {
    domain: Option<String>,
    /// `i=`, if given.
    agent: Option<String>,
    selector: Option<String>,
    /// `b=`, without the folding.
    b: String,
    /// `h=`.
    headers: Vec<String>,
}

impl Signature {
    fn read(value: &str) -> Self {
        let mut sig = Signature {
            domain: None,
            agent: None,
            selector: None,
            b: String::new(),
            headers: Vec::new(),
        };
        for tag in value.split(';') {
            let Some((key, value)) = tag.split_once('=') else {
                continue;
            };
            let value: String = value.chars().filter(|c| !c.is_whitespace()).collect();
            match key.trim() {
                "d" => sig.domain = Some(value.to_ascii_lowercase()),
                "i" => sig.agent = Some(value.to_ascii_lowercase()),
                "s" => sig.selector = Some(value.to_ascii_lowercase()),
                "b" => sig.b = value,
                "h" => {
                    sig.headers = value
                        .split(':')
                        .map(|h| h.to_ascii_lowercase())
                        .filter(|h| !h.is_empty())
                        .collect();
                }
                _ => {}
            }
        }
        sig
    }

    /// Whether `header.i` names the identity it signs for: `i=`, else `@`
    /// and its domain (RFC 6376 §3.5). Gmail reports only the part from
    /// the `@`, so `@mail.x.example` names `i=shop@mail.x.example`.
    fn has_identity(&self, reported: &str) -> bool {
        let Some(identity) = self
            .agent
            .clone()
            .or_else(|| self.domain.as_ref().map(|d| format!("@{d}")))
        else {
            return false;
        };
        let domain = |i: &str| i.rfind('@').map(|at| i[at..].to_string());
        reported == identity
            || (reported.starts_with('@') && domain(&identity).as_deref() == Some(reported))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gmail::types::Header;
    use wiremock::matchers::{body_string, header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn part(headers: &[(&str, &str)]) -> MessagePart {
        MessagePart {
            part_id: None,
            mime_type: "text/plain".into(),
            filename: String::new(),
            headers: headers
                .iter()
                .map(|(n, v)| Header {
                    name: n.to_string(),
                    value: v.to_string(),
                })
                .collect(),
            body: None,
            parts: Vec::new(),
        }
    }

    const GMAIL_PASS: (&str, &str) = (
        "Authentication-Results",
        "mx.google.com; dkim=pass header.i=@news.x.example header.s=s1 header.b=Q1w2E3r4; spf=pass",
    );

    /// The signature `GMAIL_PASS` passed, covering both list headers.
    const SIGNED: (&str, &str) = (
        "DKIM-Signature",
        "v=1; a=rsa-sha256; d=news.x.example; s=s1;\r\n h=from:subject:list-id:list-unsubscribe:\r\n list-unsubscribe-post; bh=abc=;\r\n b=Q1w2E3r4 T5y6U7i8=",
    );

    #[test]
    fn reads_both_addresses_and_one_click() {
        let h = ListHeaders::from_part(&part(&[
            GMAIL_PASS,
            SIGNED,
            (
                "List-Unsubscribe",
                "<mailto:leave@news.x.example?subject=stop>,\r\n <https://news.x.example/u?t=abc>",
            ),
            ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click"),
            ("List-Id", "Harbor Weekly <weekly.news.x.example>"),
        ]));
        assert_eq!(h.web.as_deref(), Some("https://news.x.example/u?t=abc"));
        assert_eq!(
            h.mailto.as_deref(),
            Some("mailto:leave@news.x.example?subject=stop")
        );
        assert!(h.one_click && h.signed && h.post_signed);
        assert_eq!(h.list_id.as_deref(), Some("weekly.news.x.example"));
        assert_eq!(h.kind(), Some(UnsubscribeKind::OneClick));
    }

    #[test]
    fn best_kind_first() {
        let base = ListHeaders {
            signed: true,
            post_signed: true,
            ..Default::default()
        };
        let web = Some("https://x.example/u".to_string());
        let mailto = Some("mailto:u@x.example".to_string());
        // A web address without one-click: the email wins, then the page.
        let both = ListHeaders {
            web: web.clone(),
            mailto: mailto.clone(),
            ..base.clone()
        };
        assert_eq!(both.kind(), Some(UnsubscribeKind::Email));
        let page = ListHeaders {
            web: web.clone(),
            ..base.clone()
        };
        assert_eq!(page.kind(), Some(UnsubscribeKind::Website));
        // One-click only over HTTPS.
        let plain = ListHeaders {
            web: Some("http://x.example/u".into()),
            one_click: true,
            ..base.clone()
        };
        assert_eq!(plain.kind(), Some(UnsubscribeKind::Website));
        // The scheme in any case.
        let upper = ListHeaders {
            web: Some("HTTPS://x.example/u".into()),
            one_click: true,
            ..base.clone()
        };
        assert_eq!(upper.kind(), Some(UnsubscribeKind::OneClick));
        // One-click only when the signature covers List-Unsubscribe-Post.
        let post_unsigned = ListHeaders {
            post_signed: false,
            ..upper
        };
        assert_eq!(post_unsigned.kind(), Some(UnsubscribeKind::Website));
        assert_eq!(base.kind(), None);
        // Nothing when no passing signature covers List-Unsubscribe.
        let forged = ListHeaders {
            signed: false,
            ..both
        };
        assert_eq!(forged.kind(), None);
    }

    #[test]
    fn local_and_odd_addresses_are_skipped() {
        let (web, mailto) = addresses(
            "<https://127.0.0.1/u>, <http://router/u>, <https://user:pw@x.example/u>, \
             <ftp://x.example/u>, <https://printer.local/u>, <https://x.example/ok>",
        );
        assert_eq!(web.as_deref(), Some("https://x.example/ok"));
        assert_eq!(mailto, None);
        let long = format!("<https://x.example/{}>", "a".repeat(MAX_ADDRESS));
        assert_eq!(addresses(&long), (None, None));
        // Unclosed or empty brackets end quietly.
        assert_eq!(addresses("<> <https://x.example/u"), (None, None));
        // An address inside a comment isn't one of the list's.
        let (web, _) = addresses("(see <https://other.x.example/u>) <https://x.example/u>");
        assert_eq!(web.as_deref(), Some("https://x.example/u"));
        // Anything but entries ends the list.
        assert_eq!(addresses("junk <https://x.example/u>"), (None, None));
        // Every recipient must be usable, none dropped.
        assert_eq!(addresses("<mailto:leave@x.example,nobody>").1, None);
        // A `mailto:` that can't be sent to gives way to the next.
        let (web, mailto) = addresses(
            "<mailto:not an address>, <mailto:>, <mailto:leave@x.example>, <https://x.example/u>",
        );
        assert_eq!(mailto.as_deref(), Some("mailto:leave@x.example"));
        assert_eq!(web.as_deref(), Some("https://x.example/u"));
        assert_eq!(addresses("<mailto:a@b@x.example>").1, None);
    }

    /// Every header some passing signature covers.
    fn signed(headers: &[(&str, &str)]) -> Vec<String> {
        signed_headers(&part(headers)).concat()
    }

    #[test]
    fn only_gmails_own_first_result_counts() {
        assert!(signed(&[GMAIL_PASS, SIGNED]).contains(&"list-unsubscribe".to_string()));
        let fail = (
            "Authentication-Results",
            "mx.google.com; dkim=fail header.i=@news.x.example header.s=s1 header.b=Q1w2E3r4",
        );
        assert!(signed(&[fail, SIGNED]).is_empty());
        // A sender's own header below Gmail's is ignored.
        let none = (
            "Authentication-Results",
            "mx.google.com; dkim=none; spf=softfail",
        );
        assert!(signed(&[none, GMAIL_PASS, SIGNED]).is_empty());
        let other = (
            "Authentication-Results",
            "mx.x.example; dkim=pass header.b=Q1w2E3r4",
        );
        assert!(signed(&[other, SIGNED]).is_empty());
        assert!(signed(&[]).is_empty());
    }

    #[test]
    fn the_passing_signature_must_cover_the_list_headers() {
        let list = (
            "List-Unsubscribe",
            "<https://news.x.example/u>, <mailto:leave@news.x.example>",
        );
        let post = ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
        let read = |headers: &[(&str, &str)]| ListHeaders::from_part(&part(headers));
        assert_eq!(
            read(&[GMAIL_PASS, SIGNED, list, post]).kind(),
            Some(UnsubscribeKind::OneClick)
        );
        // A signature over other headers only: a signed email replayed
        // with list headers added.
        let other_headers = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=s1; h=from:subject; b=Q1w2E3r4T5y6",
        );
        assert_eq!(read(&[GMAIL_PASS, other_headers, list, post]).kind(), None);
        // List-Unsubscribe signed, the POST header not: no one-click.
        let list_only = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=s1; h=from:list-unsubscribe; b=Q1w2E3r4T5y6",
        );
        assert_eq!(
            read(&[GMAIL_PASS, list_only, list, post]).kind(),
            Some(UnsubscribeKind::Email)
        );
        // A second List-Unsubscribe added above the signed one.
        let added = ("List-Unsubscribe", "<https://elsewhere.x.example/u>");
        assert_eq!(read(&[GMAIL_PASS, SIGNED, added, list, post]).kind(), None);
        // A failing signature made to start like the passing one counts
        // only for what both cover.
        let lookalike = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=s1; h=from:list-unsubscribe:list-unsubscribe-post; b=Q1w2E3r4zzzz",
        );
        assert_eq!(
            read(&[GMAIL_PASS, other_headers, lookalike, list, post]).kind(),
            None
        );
        // A pass with no header.b can't say which signature it was for.
        let by_name = (
            "Authentication-Results",
            "mx.google.com; dkim=pass header.i=@news.x.example header.s=s1",
        );
        assert_eq!(read(&[by_name, SIGNED, list, post]).kind(), None);
        // Every property given must agree with the signature.
        let wrong_selector = (
            "Authentication-Results",
            "mx.google.com; dkim=pass header.i=@news.x.example header.s=s2 header.b=Q1w2E3r4",
        );
        assert_eq!(read(&[wrong_selector, SIGNED, list, post]).kind(), None);
        let twice = (
            "Authentication-Results",
            "mx.google.com; dkim=pass header.b=Q1w2E3r4 header.b=Zz",
        );
        assert_eq!(read(&[twice, SIGNED, list, post]).kind(), None);
    }

    #[test]
    fn header_i_is_the_signatures_identity_not_its_domain() {
        let list = ("List-Unsubscribe", "<mailto:leave@news.x.example>");
        let read = |headers: &[(&str, &str)]| ListHeaders::from_part(&part(headers));
        let with_agent = (
            "DKIM-Signature",
            "v=1; d=x.example; i=@news.x.example; s=s1; h=from:list-unsubscribe; b=Q1w2E3r4T5",
        );
        let pass = |i: &str| {
            format!("mx.google.com; dkim=pass header.i={i} header.s=s1 header.b=Q1w2E3r4")
        };
        let same = pass("@news.x.example");
        let other = pass("@x.example");
        assert!(read(&[("Authentication-Results", &same), with_agent, list]).signed);
        assert!(!read(&[("Authentication-Results", &other), with_agent, list]).signed);

        // Gmail reports only the part from the `@` of an `i=` with a name
        // before it.
        let named = (
            "DKIM-Signature",
            "v=1; d=x.example; i=shop@news.x.example; s=s1; h=from:list-unsubscribe; b=Q1w2E3r4T5",
        );
        assert!(read(&[("Authentication-Results", &same), named, list]).signed);
        assert!(!read(&[("Authentication-Results", &other), named, list]).signed);
        let full = pass("shop@news.x.example");
        assert!(read(&[("Authentication-Results", &full), named, list]).signed);
        let someone_else = pass("info@news.x.example");
        assert!(!read(&[("Authentication-Results", &someone_else), named, list]).signed);
    }

    #[test]
    fn a_store_email_through_a_sending_service_offers_one_click() {
        // Two passes, as Gmail writes them for a store that sends through
        // a service: the store's signature with a named `i=`, and the
        // service's, whose `header.b` holds a `/` and so is quoted.
        let results = (
            "Authentication-Results",
            "mx.google.com;\r\n       dkim=pass header.i=@mail.x.example header.s=k1 header.b=Ab12Cd34;\r\n       dkim=pass header.i=@send.relay.example header.s=r9 header.b=\"Zz9/Yy8+\";\r\n       spf=pass (example) smtp.mailfrom=bounce@mail.x.example",
        );
        let store = (
            "DKIM-Signature",
            "v=1; a=rsa-sha256; c=relaxed/relaxed; s=k1; d=mail.x.example;\r\n h=From:To:Subject:Date:List-Unsubscribe:List-Unsubscribe-Post:MIME-Version:\r\n Reply-To:Message-ID:Content-Type; i=shop@mail.x.example;\r\n bh=AAAA=;\r\n b=Ab12Cd34Ef56\r\n   Gh78==",
        );
        let service = (
            "DKIM-Signature",
            "v=1; a=rsa-sha256; c=relaxed/relaxed; s=r9; d=send.relay.example;\r\n h=From:To:Subject:Date:List-Unsubscribe:List-Unsubscribe-Post:MIME-Version:\r\n Reply-To:Message-ID:Content-Type;\r\n bh=AAAA=;\r\n b=Zz9/Yy8+Xx7\r\n   Ww6==",
        );
        let list = (
            "List-Unsubscribe",
            "<https://mail.x.example/u?t=abc>, <mailto:leave-123@mail.x.example>",
        );
        let post = ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
        for headers in [
            [results, store, service, list, post],
            // Only the service's pass, quoted, carries it too.
            [
                (
                    "Authentication-Results",
                    "mx.google.com; dkim=pass header.i=@send.relay.example header.s=r9 header.b=\"Zz9/Yy8+\"",
                ),
                store,
                service,
                list,
                post,
            ],
        ] {
            let h = ListHeaders::from_part(&part(&headers));
            assert_eq!(h.kind(), Some(UnsubscribeKind::OneClick));
        }
    }

    #[test]
    fn one_click_needs_both_headers_under_one_signature() {
        let list = (
            "List-Unsubscribe",
            "<https://news.x.example/u>, <mailto:leave@news.x.example>",
        );
        let post = ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
        let results = (
            "Authentication-Results",
            "mx.google.com; dkim=pass header.b=Aaaa1111; dkim=pass header.b=Bbbb2222",
        );
        let first = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=a; h=from:list-unsubscribe; b=Aaaa1111xx",
        );
        let second = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=b; h=from:list-unsubscribe-post; b=Bbbb2222xx",
        );
        let h = ListHeaders::from_part(&part(&[results, first, second, list, post]));
        assert_eq!(h.kind(), Some(UnsubscribeKind::Email));
    }

    #[test]
    fn comments_and_quoted_text_dont_make_a_result() {
        let list = ("List-Unsubscribe", "<mailto:leave@news.x.example>");
        let read = |results: &str| {
            ListHeaders::from_part(&part(&[("Authentication-Results", results), SIGNED, list]))
                .signed
        };
        // A pass only inside a comment, or inside a quoted address.
        assert!(!read(
            "mx.google.com; spf=pass (; dkim=pass header.b=Q1w2E3r4)"
        ));
        assert!(!read(
            "mx.google.com; spf=pass smtp.mailfrom=\"a;dkim=pass header.b=Q1w2E3r4\"@x.example"
        ));
        // A comment before a real pass, and spaces around `=`, are fine.
        assert!(read(
            "mx.google.com; (checked) dkim = pass header.b = Q1w2E3r4 (good); spf=pass"
        ));
        // A quoted value counts without its quotes, as Gmail writes a
        // `header.b` holding a `/`.
        assert!(read("mx.google.com; dkim=pass header.b=\"Q1w2E3r4\""));
    }

    #[test]
    fn an_unsigned_list_id_doesnt_name_the_list() {
        let list = ("List-Unsubscribe", "<mailto:leave@news.x.example>");
        let id = ("List-Id", "<weekly.news.x.example>");
        let read = |headers: &[(&str, &str)]| ListHeaders::from_part(&part(headers));
        // A signature that doesn't cover List-Id: the sender stands for
        // the list.
        let without_id = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=s1; h=from:list-unsubscribe; b=Q1w2E3r4T5",
        );
        let unsigned = read(&[GMAIL_PASS, without_id, list, id]);
        assert_eq!(unsigned.list_id, None);
        assert_eq!(unsigned.key("News@News.x.example"), "news@news.x.example");
        let with_id = (
            "DKIM-Signature",
            "v=1; d=news.x.example; s=s1; h=from:list-id:list-unsubscribe; b=Q1w2E3r4T5",
        );
        let signed = read(&[GMAIL_PASS, with_id, list, id]);
        assert_eq!(signed.list_id.as_deref(), Some("weekly.news.x.example"));
    }

    #[test]
    fn list_ids_and_keys() {
        assert_eq!(list_id("<A.B.example>").as_deref(), Some("a.b.example"));
        assert_eq!(list_id(" a.b.example ").as_deref(), Some("a.b.example"));
        assert_eq!(list_id("  "), None);
        let none = ListHeaders::default();
        assert_eq!(none.key(" News@X.example "), "news@x.example");
    }

    #[test]
    fn mailto_email_defaults_to_unsubscribe() {
        let account = crate::model::Account {
            id: AccountId(1),
            email: "maya@x.example".into(),
            display_name: Some("Maya Chen".into()),
            avatar_url: None,
            color: "#5b8def".into(),
            oauth_client: "default".into(),
            missing_permissions: Vec::new(),
            writing_style: String::new(),
            moving: false,
            notify_about: crate::model::NotifyAbout::Inbox,
            notifications: true,
            in_all: true,
            active: true,
        };
        let msg = unsubscribe_email(&account, "mailto:leave@news.x.example").unwrap();
        assert_eq!(msg.to[0].email, "leave@news.x.example");
        assert_eq!(msg.from.email, "maya@x.example");
        assert_eq!(
            (msg.subject.as_str(), msg.text.as_str()),
            ("unsubscribe", "unsubscribe")
        );
        let msg = unsubscribe_email(
            &account,
            "mailto:leave@news.x.example?subject=Remove%20me&body=list%2042",
        )
        .unwrap();
        assert_eq!(
            (msg.subject.as_str(), msg.text.as_str()),
            ("Remove me", "list 42")
        );
        assert!(unsubscribe_email(&account, "mailto:?subject=x").is_err());
    }

    /// The stand-in server is plain HTTP, named as the list's host.
    fn one_click(server: &MockServer) -> OneClick {
        let builder = crate::mail::prefetch::public_client_builder()
            .resolve("news.x.example", *server.address());
        OneClick {
            post_to: |url| url.replacen("https://", "http://", 1),
            ..OneClick::with_client(builder).unwrap()
        }
    }

    #[tokio::test]
    async fn the_one_click_request_is_rfc_8058s() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/u"))
            .and(header("content-type", "application/x-www-form-urlencoded"))
            .and(body_string("List-Unsubscribe=One-Click"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let url = format!("https://news.x.example:{}/u", server.address().port());
        one_click(&server).send(&url).await.unwrap();
    }

    #[tokio::test]
    async fn a_redirect_is_an_answer_not_followed_and_an_error_is_one() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/moved"))
            .respond_with(
                ResponseTemplate::new(302).insert_header("location", "http://127.0.0.1/thanks"),
            )
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/gone"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let base = format!("https://news.x.example:{}", server.address().port());
        let client = one_click(&server);
        client
            .send(&format!("{base}/moved?t=secret"))
            .await
            .unwrap();
        let err = client
            .send(&format!("{base}/gone?t=secret"))
            .await
            .unwrap_err();
        assert!(matches!(err, CoreError::Api { status: 404, .. }));
        assert!(!err.to_string().contains("secret"));
    }

    struct Token;

    #[async_trait::async_trait]
    impl crate::gmail::TokenSource for Token {
        async fn access_token(&self) -> Result<String> {
            Ok("token".into())
        }
        async fn invalidate(&self) {}
    }

    /// Through `run`: the request goes, and the list is remembered, so the
    /// email says "Unsubscribed" (Gmail isn't asked for anything).
    #[tokio::test]
    async fn one_click_through_run_remembers_the_list() {
        use crate::db::{accounts, query, store};
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/u"))
            .respond_with(ResponseTemplate::new(204))
            .expect(1)
            .mount(&server)
            .await;
        let db = Db::open_in_memory().unwrap();
        let account = accounts::upsert(
            &db.conn(),
            &accounts::NewAccount {
                google_sub: "a",
                email: "maya@x.example",
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id;
        let url = format!("https://news.x.example:{}/u", server.address().port());
        let incoming = crate::db::store::IncomingThread {
            gmail_thread_id: "t1".into(),
            messages: vec![crate::db::store::IncomingMessage {
                gmail_message_id: "m1".into(),
                from: Some(Address {
                    name: None,
                    email: "news@news.x.example".into(),
                }),
                list: Some(ListHeaders::from_part(&part(&[
                    GMAIL_PASS,
                    SIGNED,
                    ("List-Unsubscribe", &format!("<{url}>")),
                    ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click"),
                ]))),
                ..Default::default()
            }],
        };
        let thread = store::upsert_thread(&mut db.conn(), account, &incoming).unwrap();
        let shown =
            |db: &Db| query::thread_detail(&db.conn(), thread).unwrap().messages[0].unsubscribe;
        assert_eq!(
            shown(&db),
            Unsubscribe::Offered {
                kind: UnsubscribeKind::OneClick
            }
        );
        let message = query::thread_detail(&db.conn(), thread).unwrap().messages[0].id;
        let gmail = GmailClient::with_base_url(
            reqwest::Client::new(),
            std::sync::Arc::new(Token),
            &server.uri(),
        );
        let unsubscribe = || async {
            run(
                &db,
                &gmail,
                &crate::auth::tokens::MemoryStore::default(),
                &one_click(&server),
                message,
            )
            .await
            .unwrap()
        };
        assert_eq!(unsubscribe().await, Outcome::Unsubscribed);
        assert!(matches!(shown(&db), Unsubscribe::Done { .. }));
        // A second confirmation, from a reader that hadn't caught up,
        // sends nothing more (the stand-in expects one request).
        assert_eq!(unsubscribe().await, Outcome::Unsubscribed);
    }

    #[tokio::test]
    async fn the_app_client_refuses_plain_http() {
        // The app's own settings, with the name pointed at a stand-in that
        // would answer plain HTTP: the request must never reach it.
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&server)
            .await;
        let client =
            OneClick::with_client(OneClick::builder().resolve("news.x.example", *server.address()))
                .unwrap();
        let url = format!("http://news.x.example:{}/u", server.address().port());
        let err = client.send(&url).await.unwrap_err();
        assert!(matches!(err, CoreError::Network(_)));
    }
}
