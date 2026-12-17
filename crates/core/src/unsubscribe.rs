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
//! Only for mail Gmail authenticated (its own `Authentication-Results`
//! says `dkim=pass`), as Gmail itself does, and never in Spam or Trash, so
//! a forged email can't make the app contact a server or send an email
//! (owner, 2026-12-17). One-click and email are remembered per list on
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
pub const HEADERS: [&str; 4] = [
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "List-Id",
    "Authentication-Results",
];

/// The longest address kept; a longer one isn't offered.
const MAX_ADDRESS: usize = 2048;

/// How long the one-click request may take.
const TIMEOUT: Duration = Duration::from_secs(20);

/// What an email's headers say about leaving its list, as kept in
/// `messages.list_json` (NULL there: not asked yet).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListHeaders {
    /// `List-Id`'s identifier, lower case, without its angle brackets.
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
    /// Gmail's own `Authentication-Results` says `dkim=pass`.
    #[serde(default)]
    pub authenticated: bool,
}

impl ListHeaders {
    /// Read from a message's headers (`format=metadata` with `HEADERS`, or
    /// `format=full`).
    pub fn from_part(part: &MessagePart) -> Self {
        let (web, mailto) = parse::header(part, "List-Unsubscribe")
            .map(addresses)
            .unwrap_or_default();
        Self {
            list_id: parse::header(part, "List-Id").and_then(list_id),
            web,
            mailto,
            one_click: parse::header(part, "List-Unsubscribe-Post")
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("List-Unsubscribe=One-Click")),
            authenticated: gmail_dkim_pass(part),
        }
    }

    /// How the app would unsubscribe, best first, or `None` if it can't.
    pub fn kind(&self) -> Option<UnsubscribeKind> {
        if !self.authenticated {
            return None;
        }
        let web = self.web.as_deref();
        if self.one_click && web.is_some_and(|w| w.starts_with("https://")) {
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
    fn key(&self, from_email: &str) -> String {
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

fn left_at(conn: &Connection, account: AccountId, key: &str) -> Result<Option<i64>> {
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
/// image client's resolver), no redirect followed, no cookies.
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
        Self::with_client(crate::mail::prefetch::public_client_builder().https_only(true))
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
    match kind {
        UnsubscribeKind::OneClick => {
            let url = headers.web.as_deref().unwrap_or_default();
            one_click.send(url).await?;
        }
        UnsubscribeKind::Email => {
            let mailto = headers.mailto.as_deref().unwrap_or_default();
            let account = crate::db::accounts::get(&db.conn(), found.account)?;
            compose::send(db, gmail, secrets, &unsubscribe_email(&account, mailto)?).await?;
        }
        UnsubscribeKind::Website => {
            return Ok(Outcome::Website(headers.web.unwrap_or_default()));
        }
    }
    db.conn().execute(
        "INSERT INTO unsubscribed (account_id, list_key, unsubscribed_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (account_id, list_key) DO UPDATE SET unsubscribed_at = excluded.unsubscribed_at",
        params![found.account, headers.key(&found.from_email), now_millis()],
    )?;
    Ok(Outcome::Unsubscribed)
}

/// The email a `mailto:` list asks for, from the account's own address:
/// the subject and text it gives, or "unsubscribe" for each it leaves out.
fn unsubscribe_email(account: &crate::model::Account, mailto: &str) -> Result<OutgoingMessage> {
    let link = crate::mail::mailto::parse(mailto)
        .ok_or_else(|| CoreError::Invalid("The list’s unsubscribe address isn’t valid.".into()))?;
    let to = parse::parse_address_list(&link.to.join(", "));
    if to.is_empty() {
        return Err(CoreError::Invalid(
            "The list’s unsubscribe address isn’t valid.".into(),
        ));
    }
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

/// The first usable web and `mailto:` addresses in `List-Unsubscribe`:
/// `<…>` entries, comma-separated. A web address must name a public host;
/// a `mailto:` address is checked when used.
fn addresses(value: &str) -> (Option<String>, Option<String>) {
    let mut web = None;
    let mut mailto = None;
    let mut rest = value;
    while let Some(start) = rest.find('<') {
        let Some(len) = rest[start + 1..].find('>') else {
            break;
        };
        // Folded headers can leave spaces inside the brackets.
        let entry: String = rest[start + 1..start + 1 + len]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        rest = &rest[start + 1 + len + 1..];
        if entry.is_empty() || entry.len() > MAX_ADDRESS {
            continue;
        }
        let lower = entry.to_ascii_lowercase();
        if lower.starts_with("mailto:") {
            mailto.get_or_insert(entry);
        } else if (lower.starts_with("https://") || lower.starts_with("http://"))
            && public_web(&entry)
        {
            web.get_or_insert(entry);
        }
    }
    (web, mailto)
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

/// Whether Gmail's own check passed DKIM. Gmail puts its
/// `Authentication-Results` above every header that came with the email,
/// so only the first one counts: a sender can write any below it.
fn gmail_dkim_pass(part: &MessagePart) -> bool {
    let Some(first) = part
        .headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("Authentication-Results"))
    else {
        return false;
    };
    let mut results = first.value.split(';');
    let server = results.next().unwrap_or_default().trim();
    server.eq_ignore_ascii_case("mx.google.com")
        && results.any(|r| {
            let r = r.trim_start().to_ascii_lowercase();
            r.starts_with("dkim=pass")
        })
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
        "mx.google.com; dkim=pass header.i=@news.x.example header.s=s1; spf=pass",
    );

    #[test]
    fn reads_both_addresses_and_one_click() {
        let h = ListHeaders::from_part(&part(&[
            GMAIL_PASS,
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
        assert!(h.one_click && h.authenticated);
        assert_eq!(h.list_id.as_deref(), Some("weekly.news.x.example"));
        assert_eq!(h.kind(), Some(UnsubscribeKind::OneClick));
    }

    #[test]
    fn best_kind_first() {
        let base = ListHeaders {
            authenticated: true,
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
        assert_eq!(base.kind(), None);
        // Nothing for mail Gmail didn't authenticate.
        let forged = ListHeaders {
            authenticated: false,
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
    }

    #[test]
    fn only_gmails_own_first_result_counts() {
        let pass = part(&[GMAIL_PASS]);
        assert!(gmail_dkim_pass(&pass));
        let fail = part(&[(
            "Authentication-Results",
            "mx.google.com; dkim=fail header.i=@x.example; spf=pass",
        )]);
        assert!(!gmail_dkim_pass(&fail));
        // A sender's own header below Gmail's is ignored.
        let below = part(&[
            (
                "Authentication-Results",
                "mx.google.com; dkim=none; spf=softfail",
            ),
            GMAIL_PASS,
        ]);
        assert!(!gmail_dkim_pass(&below));
        let other = part(&[("Authentication-Results", "mx.x.example; dkim=pass")]);
        assert!(!gmail_dkim_pass(&other));
        assert!(!gmail_dkim_pass(&part(&[])));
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
        let outcome = run(
            &db,
            &gmail,
            &crate::auth::tokens::MemoryStore::default(),
            &one_click(&server),
            message,
        )
        .await
        .unwrap();
        assert_eq!(outcome, Outcome::Unsubscribed);
        assert!(matches!(shown(&db), Unsubscribe::Done { .. }));
    }

    #[tokio::test]
    async fn the_app_client_refuses_plain_http() {
        let err = OneClick::new()
            .unwrap()
            .send("http://news.x.example/u")
            .await
            .unwrap_err();
        assert!(matches!(err, CoreError::Network(_)));
    }
}
