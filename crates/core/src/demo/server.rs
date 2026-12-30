//! The made-up Google, served over HTTP on this computer only
//! (127.0.0.1, a port the system picks), so the app's own Gmail client
//! talks to it exactly as it talks to Google. Each request names its
//! account by its access token (the account's address, see
//! `DemoTokens`).

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::data::{self, AttachmentData, Conversation, DemoData, Person};
use super::mailbox::Mailbox;
use crate::ai::summaries::SummaryKind;
use crate::db::now_millis;
use crate::error::{CoreError, Result};
use crate::gmail::types::{Filter, FilterAction, FilterCriteria, Vacation};

/// Told which account (by address) has new mail, so the app syncs it now
/// rather than at its next scheduled pass.
/// A conversation's ready-made summary.
#[derive(Debug, Clone)]
pub struct Summary {
    pub account: String,
    /// Its Gmail thread ID.
    pub thread: String,
    pub kind: SummaryKind,
    pub text: String,
}

pub type OnChange = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Debug, Clone)]
pub struct Timing {
    /// How long after you send a message its answer arrives.
    pub reply_after: Duration,
    /// Scales `arriveAfterSeconds` (tests make it zero).
    pub arrivals: f64,
    /// How long Gmail takes to start taking each imported email, so an
    /// import's progress can be seen (Gmail itself takes about that long).
    pub imports: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            reply_after: Duration::from_secs(8),
            arrivals: 1.0,
            imports: Duration::from_millis(300),
        }
    }
}

struct State {
    data: DemoData,
    mailboxes: HashMap<String, Mailbox>,
    /// (account, thread) → what the other person answers.
    replies: HashMap<(String, String), String>,
    summaries: Vec<Summary>,
    /// Conversations still to arrive (account, conversation, seconds),
    /// once the clock starts.
    pending: Vec<(String, Conversation, u64)>,
    /// Imports begun (`messages.import`, resumable): session N is at N - 1.
    uploads: Vec<ImportUpload>,
}

/// An email being imported, as Gmail's resumable upload takes it.
struct ImportUpload {
    account: String,
    labels: BTreeSet<String>,
    total: usize,
    got: Vec<u8>,
    /// Once every byte is in: the email added.
    added: Option<Value>,
}

#[derive(Clone)]
pub struct FakeGoogle {
    state: Arc<Mutex<State>>,
    on_change: Arc<Mutex<Option<OnChange>>>,
    timing: Timing,
    base_url: String,
    /// Where scheduled mail waits (the clock may start outside it).
    runtime: tokio::runtime::Handle,
}

impl FakeGoogle {
    /// Fills the accounts with the demo mail, dated relative to now, and
    /// starts answering. Must run inside a Tokio runtime.
    pub async fn start(data: DemoData, timing: Timing) -> Result<Self> {
        let now = now_millis() as u64;
        let mut state = State {
            data: data.clone(),
            mailboxes: HashMap::new(),
            replies: HashMap::new(),
            summaries: Vec::new(),
            pending: Vec::new(),
            uploads: Vec::new(),
        };
        for (n, account) in data.accounts.iter().enumerate() {
            let mut mailbox = Mailbox::new(&account.email, &account.name, n as u64, now);
            for l in &account.labels {
                mailbox.create_label(&l.name, l.background.clone(), l.text.clone());
            }
            mailbox.signature = account.signature.clone();
            mailbox.vacation = account
                .vacation
                .as_ref()
                .map(|v| vacation_from(v, now))
                .unwrap_or_default();
            for (n, rule) in account.rules.iter().enumerate() {
                let filter = filter_from(rule, n, &mut mailbox);
                mailbox.filters.push(filter);
            }
            for key in &account.contacts {
                let p = data.person(key, account)?;
                mailbox.contacts.push((p.name, p.email));
            }
            state.mailboxes.insert(account.email.clone(), mailbox);
            for c in &account.conversations {
                match c.arrive_after_seconds {
                    Some(after) => state
                        .pending
                        .push((account.email.clone(), c.clone(), after)),
                    None => state.add_conversation(&account.email, c, now)?,
                }
            }
        }
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| CoreError::Other(format!("demo: {e}")))?;
        let port = listener
            .local_addr()
            .map_err(|e| CoreError::Other(format!("demo: {e}")))?
            .port();
        let google = Self {
            state: Arc::new(Mutex::new(state)),
            on_change: Arc::new(Mutex::new(None)),
            timing,
            base_url: format!("http://127.0.0.1:{port}"),
            runtime: tokio::runtime::Handle::current(),
        };
        let serving = google.clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let google = serving.clone();
                tokio::spawn(async move {
                    let _ = google.serve(socket).await;
                });
            }
        });
        Ok(google)
    }

    /// Starts the clock for scheduled mail (`arriveAfterSeconds`): when
    /// the window has loaded, so nothing arrives before anyone can see it.
    /// Only the first call counts.
    pub fn start_clock(&self) {
        let pending = std::mem::take(&mut self.state.lock().unwrap().pending);
        for (email, conversation, after) in pending {
            let google = self.clone();
            let wait = Duration::from_secs_f64(after as f64 * google.timing.arrivals);
            self.runtime.spawn(async move {
                tokio::time::sleep(wait).await;
                let now = now_millis() as u64;
                let added =
                    google
                        .state
                        .lock()
                        .unwrap()
                        .add_conversation(&email, &conversation, now);
                if added.is_ok() {
                    google.changed(&email);
                }
            });
        }
    }

    /// Where the app's Gmail client should send its requests.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn on_change(&self, f: OnChange) {
        *self.on_change.lock().unwrap() = Some(f);
    }

    fn changed(&self, email: &str) {
        let f = self.on_change.lock().unwrap().clone();
        if let Some(f) = f {
            f(email);
        }
    }

    /// Who counts as outside `account`'s organization, as
    /// `compose::outside::rule` says, except that a demo account marked
    /// personal (`AccountData::personal`) is treated as a personal Gmail
    /// account would be: never warned about. Only demo mode asks this.
    pub fn outside_rule(
        &self,
        db: &crate::db::Db,
        account: crate::model::AccountId,
    ) -> Result<crate::compose::outside::OutsideRule> {
        // The database is let go of before this server's own lock is taken.
        let (mut rule, email) = {
            let conn = db.conn();
            let rule = crate::compose::outside::rule(&conn, account)?;
            (rule, crate::db::accounts::get(&conn, account)?.email)
        };
        if self.is_personal(&email) {
            rule.workspace = false;
        }
        Ok(rule)
    }

    /// Whether the demo account at `email` is a personal Gmail account
    /// (`AccountData::personal`).
    pub fn is_personal(&self, email: &str) -> bool {
        let state = self.state.lock().unwrap();
        state
            .data
            .accounts
            .iter()
            .any(|a| a.personal && a.email.eq_ignore_ascii_case(email))
    }

    /// The conversations' summaries, for the list and the reader.
    pub fn summaries(&self) -> Vec<Summary> {
        self.state.lock().unwrap().summaries.clone()
    }

    async fn serve(&self, mut socket: TcpStream) -> std::io::Result<()> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        let head_end = loop {
            let n = socket.read(&mut chunk).await?;
            if n == 0 {
                return Ok(());
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(i) = find(&buf, b"\r\n\r\n") {
                break i;
            }
        };
        let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
        let mut lines = head.split("\r\n");
        let request_line = lines.next().unwrap_or_default().to_string();
        let headers: HashMap<String, String> = lines
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
            .collect();
        let length: usize = headers
            .get("content-length")
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let mut body = buf[head_end + 4..].to_vec();
        while body.len() < length {
            let n = socket.read(&mut chunk).await?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&chunk[..n]);
        }
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or_default().to_string();
        let target = parts.next().unwrap_or("/").to_string();
        if method == "POST" && target.starts_with("/upload/gmail/v1/users/me/messages/import") {
            tokio::time::sleep(self.timing.imports).await;
        }
        let (status, content_type, payload, extra) =
            match self.import_upload(&method, &target, &headers, &body) {
                Some(reply) => reply,
                None => {
                    let (status, content_type, payload) =
                        self.respond(&method, &target, &headers, &body);
                    (status, content_type, payload, String::new())
                }
            };
        let head = format!(
            "HTTP/1.1 {status} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n",
            reason(status),
            payload.len()
        );
        socket.write_all(head.as_bytes()).await?;
        socket.write_all(&payload).await?;
        socket.shutdown().await
    }

    /// Importing mail (`messages.import`): Gmail's resumable upload. The
    /// first request gives the labels and the size and gets the session's
    /// address (`Location`); each piece after it is a `PUT` there, answered
    /// with what has arrived (308 and `Range`) until the email is whole.
    /// `None` for any other request. The extra header lines come back as
    /// one string.
    fn import_upload(
        &self,
        method: &str,
        target: &str,
        headers: &HashMap<String, String>,
        body: &[u8],
    ) -> Option<(u16, String, Vec<u8>, String)> {
        let path = target.split('?').next().unwrap_or_default();
        let account = headers
            .get("authorization")
            .and_then(|a| a.strip_prefix("Bearer "))
            .unwrap_or_default()
            .to_string();
        let plain = |reply| {
            let (status, kind, payload) = json_reply(reply);
            Some((status, kind, payload, String::new()))
        };
        if method == "POST" && path == "/upload/gmail/v1/users/me/messages/import" {
            if !target.contains("uploadType=resumable") {
                return None;
            }
            let metadata: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            let labels = metadata["labelIds"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|l| l.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let total = headers
                .get("x-upload-content-length")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let mut state = self.state.lock().unwrap();
            if !state.mailboxes.contains_key(&account) {
                return plain(Err(error(401, "Not signed in")));
            }
            state.uploads.push(ImportUpload {
                account,
                labels,
                total,
                got: Vec::new(),
                added: None,
            });
            let location = format!("{}/upload-session/{}", self.base_url, state.uploads.len());
            return Some((
                200,
                "application/json; charset=UTF-8".into(),
                b"{}".to_vec(),
                format!("Location: {location}\r\n"),
            ));
        }
        let n: usize = path.strip_prefix("/upload-session/")?.parse().ok()?;
        if method != "PUT" {
            return plain(Err(error(404, "Not found")));
        }
        let range = headers.get("content-range").cloned().unwrap_or_default();
        let mut state = self.state.lock().unwrap();
        let Some(upload) = state.uploads.get_mut(n.wrapping_sub(1)) else {
            return plain(Err(error(404, "Not found")));
        };
        if upload.account != account {
            return plain(Err(error(401, "Not signed in")));
        }
        // A piece (`bytes A-B/N`), or a question of how much has arrived
        // (`bytes */N`, with no body). As Gmail does, both must say the size
        // the upload began with, and a piece must hold exactly the bytes it
        // names; one that starts anywhere but the end of what arrived is
        // left out. Anything else is refused.
        let refused = || plain(Err(error(400, "Content-Range doesn't match the upload")));
        let Some((span, total)) = range.strip_prefix("bytes ").and_then(|r| r.split_once('/'))
        else {
            return refused();
        };
        if total.parse() != Ok(upload.total) {
            return refused();
        }
        if span == "*" {
            if !body.is_empty() {
                return refused();
            }
        } else {
            let Some((from, to)) = span
                .split_once('-')
                .and_then(|(f, t)| Some((f.parse::<usize>().ok()?, t.parse::<usize>().ok()?)))
            else {
                return refused();
            };
            if to < from || to >= upload.total || to - from + 1 != body.len() {
                return refused();
            }
            if from == upload.got.len() && upload.added.is_none() {
                upload.got.extend_from_slice(body);
            }
        }
        if let Some(added) = &upload.added {
            return plain(Ok(added.clone()));
        }
        if upload.got.len() < upload.total {
            let has = match upload.got.len() {
                0 => String::new(),
                len => format!("Range: bytes=0-{}\r\n", len - 1),
            };
            return Some((308, "text/plain".into(), Vec::new(), has));
        }
        let raw = std::mem::take(&mut upload.got);
        let labels = std::mem::take(&mut upload.labels);
        let date = mail_parser::MessageParser::new()
            .parse_headers(&raw)
            .and_then(|m| m.date().map(|d| d.to_timestamp()))
            .filter(|&t| t > 0)
            .map_or_else(|| now_millis() as u64, |t| t as u64 * 1000);
        let mb = state.mailboxes.get_mut(&account)?;
        let (id, _) = mb.add(raw, None, labels.clone(), date);
        // Gmail answers an import with the email's ID alone.
        let added = json!({ "id": id });
        state.uploads[n - 1].added = Some(added.clone());
        drop(state);
        self.changed(&account);
        plain(Ok(added))
    }

    fn respond(
        &self,
        method: &str,
        target: &str,
        headers: &HashMap<String, String>,
        body: &[u8],
    ) -> (u16, String, Vec<u8>) {
        let account = headers
            .get("authorization")
            .and_then(|a| a.strip_prefix("Bearer "))
            .map(str::to_string)
            .unwrap_or_default();
        if !self.state.lock().unwrap().mailboxes.contains_key(&account) {
            return json_reply(Err(error(401, "Not signed in")));
        }
        let parsed = url::Url::parse(&format!("http://demo{target}")); // security-ok: reads the request's path; nothing is fetched
        let Ok(url) = parsed else {
            return json_reply(Err(error(400, "Bad request")));
        };
        let query = Query::new(&url);
        let path = url.path().to_string();
        let content_type = headers.get("content-type").cloned().unwrap_or_default();
        if path == "/batch/gmail/v1" {
            return self.batch(&account, &content_type, body);
        }
        let reply = if let Some(rest) = path.strip_prefix("/upload/gmail/v1/users/me/") {
            self.upload(&account, method, rest, &content_type, body)
        } else if let Some(rest) = path.strip_prefix("/gmail/v1/users/me/") {
            self.gmail(&account, method, rest, &query, body)
        } else if let Some(rest) = path.strip_prefix("/calendar/v3/calendars/primary/") {
            self.calendar(&account, method, rest, &query, body)
        } else if path == "/v1/userinfo" {
            // The made-up Google has no name or picture to change.
            Ok(json!({ "sub": account, "email": account }))
        } else if path == "/v1/people/me/connections" || path == "/v1/otherContacts" {
            Ok(self.people(&account, path == "/v1/otherContacts"))
        } else {
            Err(error(404, "Not found"))
        };
        json_reply(reply)
    }

    fn gmail(
        &self,
        account: &str,
        method: &str,
        rest: &str,
        q: &Query,
        body: &[u8],
    ) -> std::result::Result<Value, (u16, Value)> {
        let segments: Vec<String> = rest
            .split('/')
            .map(|s| {
                percent_encoding::percent_decode_str(s)
                    .decode_utf8_lossy()
                    .to_string()
            })
            .collect();
        let seg: Vec<&str> = segments.iter().map(String::as_str).collect();
        let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let now = now_millis() as u64;
        let mut state = self.state.lock().unwrap();
        let mb = state
            .mailboxes
            .get_mut(account)
            .ok_or_else(|| error(401, "Not signed in"))?;
        let not_found = || error(404, "Requested entity was not found.");
        let strings = |v: &Value| -> Vec<String> {
            v.as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|s| s.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        match (method, seg.as_slice()) {
            ("GET", ["profile"]) => Ok(json!({
                "emailAddress": mb.email,
                "historyId": mb.history_id.to_string(),
                "messagesTotal": mb.messages.len(),
            })),
            ("GET", ["labels"]) => Ok(mb.labels_json()),
            ("POST", ["labels"]) => {
                let name = body["name"].as_str().unwrap_or_default();
                if name.is_empty() || mb.labels.iter().any(|l| l.name == name) {
                    return Err(error(409, "Label name exists or conflicts"));
                }
                let id = mb.create_label(name, None, None);
                mb.label_json(&id).ok_or_else(not_found)
            }
            ("PATCH", ["labels", id]) => {
                let label = mb.labels.iter_mut().find(|l| l.id == *id);
                let label = label.ok_or_else(not_found)?;
                if let Some(name) = body["name"].as_str() {
                    label.name = name.to_string();
                }
                mb.label_json(id).ok_or_else(not_found)
            }
            ("GET", ["labels", id]) => mb.label_json(id).ok_or_else(not_found),
            ("PUT", ["labels", id]) => match mb.update_label(id, &body) {
                true => mb.label_json(id).ok_or_else(not_found),
                false => Err(not_found()),
            },
            ("DELETE", ["labels", id]) => match mb.delete_label(id) {
                true => Ok(json!({})),
                false => Err(not_found()),
            },
            ("GET", ["threads"]) => {
                let ids = mb.find_threads(q.label(), q.get("q"), q.spam_trash(), now);
                Ok(page(ids, q, "threads", |id| json!({ "id": id })))
            }
            ("GET", ["threads", id]) => mb
                .thread_json(
                    id,
                    q.get("format").unwrap_or("full"),
                    &q.all("metadataHeaders"),
                )
                .ok_or_else(not_found),
            ("POST", ["threads", id, action]) => {
                let ids = mb.thread_message_ids(id);
                if ids.is_empty() {
                    return Err(not_found());
                }
                let (add, remove) = match *action {
                    "modify" => (
                        strings(&body["addLabelIds"]),
                        strings(&body["removeLabelIds"]),
                    ),
                    // As Gmail: trashing drops INBOX; untrash leaves it out.
                    "trash" => (vec!["TRASH".to_string()], vec!["INBOX".to_string()]),
                    "untrash" => (Vec::new(), vec!["TRASH".to_string()]),
                    _ => return Err(not_found()),
                };
                mb.modify(&ids, &add, &remove);
                Ok(json!({ "id": id }))
            }
            ("GET", ["messages"]) => {
                let found: Vec<(String, String)> = mb
                    .find(q.label(), q.get("q"), q.spam_trash(), now)
                    .into_iter()
                    .map(|m| (m.id.clone(), m.thread_id.clone()))
                    .collect();
                Ok(page(
                    found,
                    q,
                    "messages",
                    |(id, thread)| json!({ "id": id, "threadId": thread }),
                ))
            }
            ("POST", ["messages", "batchModify"]) => {
                let ids = strings(&body["ids"]);
                mb.modify(
                    &ids,
                    &strings(&body["addLabelIds"]),
                    &strings(&body["removeLabelIds"]),
                );
                Ok(json!({}))
            }
            ("POST", ["messages", id, action]) => {
                if !mb.messages.contains_key(*id) {
                    return Err(not_found());
                }
                let (add, remove) = match *action {
                    "modify" => (
                        strings(&body["addLabelIds"]),
                        strings(&body["removeLabelIds"]),
                    ),
                    // As for a thread.
                    "trash" => (vec!["TRASH".to_string()], vec!["INBOX".to_string()]),
                    "untrash" => (Vec::new(), vec!["TRASH".to_string()]),
                    _ => return Err(not_found()),
                };
                mb.modify(&[id.to_string()], &add, &remove);
                Ok(json!({ "id": id }))
            }
            ("GET", ["messages", id]) => mb
                .message_json(
                    id,
                    q.get("format").unwrap_or("full"),
                    &q.all("metadataHeaders"),
                )
                .ok_or_else(not_found),
            ("GET", ["messages", id, "attachments", attachment]) => {
                let bytes = mb.attachment(id, attachment).ok_or_else(not_found)?;
                Ok(json!({
                    "size": bytes.len(),
                    "data": crate::gmail::parse::encode_base64url(bytes),
                }))
            }
            ("GET", ["drafts"]) => Ok(mb.drafts_json()),
            ("DELETE", ["drafts", id]) => match mb.delete_draft(id) {
                true => Ok(json!({})),
                false => Err(not_found()),
            },
            ("GET", ["history"]) => {
                let start = q
                    .get("startHistoryId")
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
                Ok(mb.history_json(start))
            }
            ("GET", ["settings", "sendAs"]) => Ok(json!({ "sendAs": [send_as(mb)] })),
            ("PATCH", ["settings", "sendAs", email]) if *email == mb.email => {
                mb.signature = body["signature"].as_str().map(str::to_string);
                Ok(send_as(mb))
            }
            ("GET", ["settings", "vacation"]) => Ok(json!(mb.vacation)),
            ("PUT", ["settings", "vacation"]) => {
                mb.vacation = serde_json::from_value(body).unwrap_or_default();
                Ok(json!(mb.vacation))
            }
            ("GET", ["settings", "filters"]) => Ok(json!({ "filter": mb.filters })),
            ("GET", ["settings", "filters", id]) => mb
                .filters
                .iter()
                .find(|f| f.id.as_deref() == Some(*id))
                .map(|f| json!(f))
                .ok_or_else(not_found),
            ("POST", ["settings", "filters"]) => {
                let mut filter: Filter = serde_json::from_value(body).unwrap_or_default();
                filter.id = Some(format!("ANe1Bmj{}", mb.filters.len() + 1));
                mb.filters.push(filter.clone());
                Ok(json!(filter))
            }
            ("DELETE", ["settings", "filters", id]) => {
                let before = mb.filters.len();
                mb.filters.retain(|f| f.id.as_deref() != Some(*id));
                match mb.filters.len() < before {
                    true => Ok(json!({})),
                    false => Err(not_found()),
                }
            }
            _ => Err(not_found()),
        }
    }

    /// Sending and saving drafts: JSON metadata, then the message.
    fn upload(
        &self,
        account: &str,
        method: &str,
        rest: &str,
        content_type: &str,
        body: &[u8],
    ) -> std::result::Result<Value, (u16, Value)> {
        let bad = || error(400, "Bad upload");
        let boundary = boundary(content_type).ok_or_else(bad)?;
        let parts = multipart(body, &boundary);
        let metadata: Value = parts
            .first()
            .and_then(|p| serde_json::from_slice(p).ok())
            .unwrap_or(Value::Null);
        let raw = parts.get(1).ok_or_else(bad)?.to_vec();
        let now = now_millis() as u64;
        match (method, rest) {
            ("POST", "messages/send") => {
                let thread = metadata["threadId"].as_str();
                let (id, thread_id) = {
                    let mut state = self.state.lock().unwrap();
                    let mb = state.mailboxes.get_mut(account).ok_or_else(bad)?;
                    mb.add(raw, thread, BTreeSet::from(["SENT".to_string()]), now)
                };
                self.answer_later(account, &id);
                Ok(json!({ "id": id, "threadId": thread_id, "labelIds": ["SENT"] }))
            }
            ("POST", "drafts") | ("PUT", _) => {
                let draft = rest.strip_prefix("drafts/");
                let thread = metadata["message"]["threadId"].as_str();
                let mut state = self.state.lock().unwrap();
                let mb = state.mailboxes.get_mut(account).ok_or_else(bad)?;
                Ok(mb.save_draft(draft, raw, thread, now))
            }
            _ => Err(error(404, "Not found")),
        }
    }

    /// The person you wrote to answers a little later: with the
    /// conversation's scripted reply, or the general one.
    fn answer_later(&self, account: &str, sent: &str) {
        let google = self.clone();
        let account = account.to_string();
        let sent = sent.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(google.timing.reply_after).await;
            let answered = google.state.lock().unwrap().answer(&account, &sent);
            if answered.is_ok_and(|a| a) {
                google.changed(&account);
            }
        });
    }

    fn batch(&self, account: &str, content_type: &str, body: &[u8]) -> (u16, String, Vec<u8>) {
        let Some(boundary) = boundary(content_type) else {
            return json_reply(Err(error(400, "Bad batch")));
        };
        let mut out = String::new();
        for (i, part) in multipart(body, &boundary).iter().enumerate() {
            let text = String::from_utf8_lossy(part);
            let target = text
                .lines()
                .find_map(|l| l.strip_prefix("GET "))
                .map(|t| t.split_whitespace().next().unwrap_or_default().to_string())
                .unwrap_or_default();
            let headers =
                HashMap::from([("authorization".to_string(), format!("Bearer {account}"))]);
            let (status, _, json) = self.respond("GET", &target, &headers, &[]);
            out.push_str(&format!(
                "--batch_demo\r\nContent-Type: application/http\r\nContent-ID: <response-item{i}>\r\n\r\nHTTP/1.1 {status} {}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{}\r\n",
                reason(status),
                String::from_utf8_lossy(&json)
            ));
        }
        out.push_str("--batch_demo--\r\n");
        (
            200,
            "multipart/mixed; boundary=batch_demo".into(),
            out.into_bytes(),
        )
    }

    fn people(&self, account: &str, others: bool) -> Value {
        let state = self.state.lock().unwrap();
        let Some(mb) = state.mailboxes.get(account) else {
            return json!({});
        };
        let person = |name: &str, email: &str| json!({ "names": [{ "displayName": name }], "emailAddresses": [{ "value": email }] });
        if others {
            let saved: Vec<&str> = mb.contacts.iter().map(|(_, e)| e.as_str()).collect();
            let mut seen = BTreeSet::new();
            let list: Vec<Value> = state
                .data
                .people
                .values()
                .filter(|p| !saved.contains(&p.email.as_str()))
                .filter(|p| {
                    mb.messages
                        .values()
                        .any(|m| m.from_email == p.email || m.to_emails.contains(&p.email))
                })
                .filter(|p| seen.insert(p.email.clone()))
                .map(|p| person(&p.name, &p.email))
                .collect();
            json!({ "otherContacts": list })
        } else {
            let list: Vec<Value> = mb.contacts.iter().map(|(n, e)| person(n, e)).collect();
            json!({ "connections": list })
        }
    }

    fn calendar(
        &self,
        account: &str,
        method: &str,
        rest: &str,
        q: &Query,
        body: &[u8],
    ) -> std::result::Result<Value, (u16, Value)> {
        let mut state = self.state.lock().unwrap();
        let mb = state
            .mailboxes
            .get_mut(account)
            .ok_or_else(|| error(401, "Not signed in"))?;
        let mut body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
        let not_found = || error(404, "Not Found");
        let segments: Vec<&str> = rest.split('/').collect();
        match (method, segments.as_slice()) {
            ("GET", ["events"]) => {
                let items: Vec<&Value> = match q.get("iCalUID") {
                    Some(uid) => mb.events.iter().filter(|e| e["iCalUID"] == uid).collect(),
                    None => {
                        let (from, to) = (q.get("timeMin"), q.get("timeMax"));
                        mb.events.iter().filter(|e| overlaps(e, from, to)).collect()
                    }
                };
                Ok(json!({ "items": items }))
            }
            ("POST", ["events", "import"]) => {
                body["id"] = json!(format!("demoevent{}", mb.events.len() + 1));
                body["status"] = json!("confirmed");
                mb.events.push(body.clone());
                Ok(body)
            }
            ("POST", ["events"]) => {
                if mb.events.iter().any(|e| e["id"] == body["id"]) {
                    return Err(error(409, "The requested identifier already exists."));
                }
                body["htmlLink"] = json!("https://calendar.google.com/calendar/event?eid=demo");
                mb.events.push(body.clone());
                Ok(body)
            }
            ("GET", ["events", id]) => mb
                .events
                .iter()
                .find(|e| e["id"] == *id)
                .cloned()
                .ok_or_else(not_found),
            ("PATCH", ["events", id]) => {
                let event = mb.events.iter_mut().find(|e| e["id"] == *id);
                let event = event.ok_or_else(not_found)?;
                let answer = body["attendees"][0]["responseStatus"].clone();
                if let Some(attendees) = event["attendees"].as_array_mut() {
                    for a in attendees {
                        if a["email"] == account {
                            a["responseStatus"] = answer.clone();
                        }
                    }
                }
                Ok(event.clone())
            }
            ("DELETE", ["events", id]) => {
                mb.events.retain(|e| e["id"] != *id);
                Ok(json!({}))
            }
            _ => Err(not_found()),
        }
    }
}

impl State {
    fn add_conversation(&mut self, email: &str, c: &Conversation, now: u64) -> Result<()> {
        let account = self
            .data
            .accounts
            .iter()
            .find(|a| a.email == email)
            .cloned()
            .ok_or_else(|| CoreError::Invalid(format!("demo mail: no account {email}")))?;
        let people = |keys: &[String]| -> Result<Vec<Person>> {
            keys.iter().map(|k| self.data.person(k, &account)).collect()
        };
        let first_subject = c
            .messages
            .first()
            .and_then(|m| m.subject.clone())
            .unwrap_or_default();
        // Whoever you're writing with: the first other sender, or the
        // first person you wrote to.
        let other = c
            .messages
            .iter()
            .find(|m| m.from != "me")
            .map(|m| m.from.clone())
            .or_else(|| {
                c.messages
                    .iter()
                    .find_map(|m| m.to.as_ref().and_then(|t| t.first().cloned()))
            })
            .unwrap_or_else(|| "me".into());
        let mut references: Vec<String> = Vec::new();
        let mut thread: Option<String> = None;
        let last = c.messages.len().saturating_sub(1);
        for (i, m) in c.messages.iter().enumerate() {
            let mine = m.from == "me";
            let from = self.data.person(&m.from, &account)?;
            let to = match &m.to {
                Some(keys) => people(keys)?,
                None if mine => people(std::slice::from_ref(&other))?,
                None => people(&["me".to_string()])?,
            };
            let cc = people(&m.cc)?;
            let subject = match &m.subject {
                Some(s) => s.clone(),
                None => format!("Re: {first_subject}"),
            };
            let date_ms = now.saturating_sub(data::ago_ms(&m.ago)?);
            let domain = from
                .email
                .rsplit_once('@')
                .map_or("demo.example", |(_, d)| d);
            let message_id = format!("{:016x}.{i}@{domain}", fastrand::u64(..));
            let raw = data::build(
                &data::Draft {
                    from: &from,
                    to: &to,
                    cc: &cc,
                    subject: &subject,
                    date_ms,
                    message_id: &message_id,
                    references: &references,
                    text: &m.text,
                    html: m.html.as_deref(),
                    attachments: &m.attachments,
                    list: m.list.as_ref(),
                    reaction: m.reaction.as_deref(),
                },
                now,
            )?;
            let mailbox = self
                .mailboxes
                .get_mut(email)
                .ok_or_else(|| CoreError::Invalid(format!("demo mail: no account {email}")))?;
            let mut labels = BTreeSet::new();
            if m.draft {
                labels.insert("DRAFT".to_string());
            } else {
                for l in &c.labels {
                    let id = mailbox.label_id(l);
                    let keep = match id.as_str() {
                        "STARRED" => i == last,
                        "INBOX" | "IMPORTANT" => !mine,
                        id if id.starts_with("CATEGORY_") => !mine,
                        _ => true,
                    };
                    if keep {
                        labels.insert(id);
                    }
                }
                if mine {
                    labels.insert("SENT".to_string());
                }
                if m.unread {
                    labels.insert("UNREAD".to_string());
                }
            }
            let (id, thread_id) = mailbox.add(raw, thread.as_deref(), labels, date_ms);
            if m.draft {
                mailbox.register_draft(&id);
            }
            thread = Some(thread_id);
            // The next email answers the last one, never a reaction to it.
            if m.reaction.is_none() {
                references.push(message_id);
            }
        }
        if let Some(thread) = &thread {
            let brief: Vec<String> = c.brief.iter().map(|p| format!("- {p}")).collect();
            let kinds = [
                (SummaryKind::Line, c.summary.clone()),
                (
                    SummaryKind::Full,
                    (!brief.is_empty()).then(|| brief.join("\n")),
                ),
            ];
            for (kind, text) in kinds {
                if let Some(text) = text {
                    self.summaries.push(Summary {
                        account: email.to_string(),
                        thread: thread.clone(),
                        kind,
                        text,
                    });
                }
            }
        }
        if let (Some(reply), Some(thread)) = (&c.reply, thread) {
            self.replies
                .insert((email.to_string(), thread), reply.clone());
        }
        Ok(())
    }

    /// Adds the answer to a message you sent. False if nobody known would
    /// answer it.
    fn answer(&mut self, email: &str, sent: &str) -> Result<bool> {
        let Some(mailbox) = self.mailboxes.get(email) else {
            return Ok(false);
        };
        let Some(m) = mailbox.messages.get(sent) else {
            return Ok(false);
        };
        // Answering an invitation tells the organizer; nobody writes back.
        if find(&m.raw, b"text/calendar").is_some() {
            return Ok(false);
        }
        // Nor does a reaction ask for an answer.
        if find(&m.raw, crate::mail::reaction::MIME_TYPE.as_bytes()).is_some() {
            return Ok(false);
        }
        let thread = m.thread_id.clone();
        let responder = m.to_emails.iter().find_map(|address| {
            self.data
                .people
                .values()
                .find(|p| p.email.eq_ignore_ascii_case(address))
                .cloned()
        });
        let script = self
            .replies
            .get(&(email.to_string(), thread.clone()))
            .cloned()
            .or_else(|| self.data.default_reply.clone());
        let (Some(responder), Some(text)) = (responder, script) else {
            return Ok(false);
        };
        let me = Person {
            name: mailbox.name.clone(),
            email: mailbox.email.clone(),
        };
        let subject = if m.subject_text.to_lowercase().starts_with("re:") {
            m.subject_text.clone()
        } else {
            format!("Re: {}", m.subject_text)
        };
        let mut references = m.references.clone();
        references.extend(m.message_id.clone());
        let now = now_millis() as u64;
        let domain = responder
            .email
            .rsplit_once('@')
            .map_or("demo.example", |(_, d)| d);
        let raw = data::build(
            &data::Draft {
                from: &responder,
                to: std::slice::from_ref(&me),
                cc: &[],
                subject: &subject,
                date_ms: now,
                message_id: &format!("{:016x}.reply@{domain}", fastrand::u64(..)),
                references: &references,
                text: &text.replace("{name}", first_name(&me.name)),
                html: None,
                attachments: &Vec::<AttachmentData>::new(),
                list: None,
                reaction: None,
            },
            now,
        )?;
        let labels = BTreeSet::from(["INBOX".to_string(), "UNREAD".to_string()]);
        if let Some(mailbox) = self.mailboxes.get_mut(email) {
            mailbox.add(raw, Some(&thread), labels, now);
        }
        Ok(true)
    }
}

/// A demo vacation reply, its days counted from `now` (epoch ms).
fn vacation_from(v: &super::data::VacationData, now: u64) -> Vacation {
    let day = 86_400_000_i64;
    let at = |days: i64| (now as i64 + days * day).to_string();
    Vacation {
        enable_auto_reply: true,
        response_subject: Some(v.subject.clone()),
        response_body_plain_text: Some(v.body.clone()),
        restrict_to_contacts: v.restrict_to_contacts,
        start_time: Some(at(v.starts_in_days)),
        end_time: Some(at(v.ends_in_days)),
        ..Vacation::default()
    }
}

/// A demo rule as the Gmail filter the app reads.
fn filter_from(rule: &super::data::RuleData, n: usize, mailbox: &mut Mailbox) -> Filter {
    let mut action = FilterAction::default();
    for name in &rule.add_labels {
        action.add_label_ids.push(mailbox.label_id(name));
    }
    if rule.archive {
        action.remove_label_ids.push("INBOX".into());
    }
    if rule.mark_read {
        action.remove_label_ids.push("UNREAD".into());
    }
    Filter {
        id: Some(format!("ANe1Bmj{}", n + 1)),
        criteria: FilterCriteria {
            from: rule.from.clone(),
            to: rule.to.clone(),
            subject: rule.subject.clone(),
            query: rule.query.clone(),
            has_attachment: rule.has_attachment.then_some(true),
            ..FilterCriteria::default()
        },
        action,
    }
}

fn first_name(name: &str) -> &str {
    name.split_whitespace().next().unwrap_or(name)
}

fn send_as(mb: &Mailbox) -> Value {
    json!({
        "sendAsEmail": mb.email,
        "displayName": mb.name,
        "signature": mb.signature,
        "isPrimary": true,
        "isDefault": true,
    })
}

/// Whether any of an event is between two RFC 3339 times.
fn overlaps(event: &Value, from: Option<&str>, to: Option<&str>) -> bool {
    let parse = |s: &str| s.parse::<jiff::Timestamp>().ok();
    let Some(start) = event["start"]["dateTime"].as_str().and_then(parse) else {
        return false;
    };
    let end = event["end"]["dateTime"].as_str().and_then(parse);
    from.and_then(parse)
        .is_none_or(|f| start >= f || end.is_some_and(|e| e > f))
        && to.and_then(parse).is_none_or(|t| start < t)
}

struct Query(Vec<(String, String)>);

impl Query {
    fn new(url: &url::Url) -> Self {
        Self(
            url.query_pairs()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        )
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    fn all(&self, key: &str) -> Vec<String> {
        self.0
            .iter()
            .filter(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .collect()
    }

    fn label(&self) -> Option<&str> {
        self.get("labelIds")
    }

    fn spam_trash(&self) -> bool {
        self.get("includeSpamTrash") == Some("true")
    }
}

/// One page of a list (`pageToken` is how far in it starts).
fn page<T>(items: Vec<T>, q: &Query, key: &str, to_json: impl Fn(&T) -> Value) -> Value {
    let start: usize = q.get("pageToken").and_then(|t| t.parse().ok()).unwrap_or(0);
    let size: usize = q
        .get("maxResults")
        .and_then(|m| m.parse().ok())
        .unwrap_or(100)
        .max(1);
    let end = (start + size).min(items.len());
    let shown: Vec<Value> = items
        .get(start..end)
        .unwrap_or_default()
        .iter()
        .map(to_json)
        .collect();
    let mut out = json!({ key: shown, "resultSizeEstimate": items.len() });
    if end < items.len() {
        out["nextPageToken"] = json!(end.to_string());
    }
    out
}

fn error(status: u16, message: &str) -> (u16, Value) {
    (
        status,
        json!({ "error": { "code": status, "message": message, "errors": [{ "reason": "demo" }] } }),
    )
}

fn json_reply(reply: std::result::Result<Value, (u16, Value)>) -> (u16, String, Vec<u8>) {
    let (status, value) = match reply {
        Ok(v) => (200, v),
        Err(e) => e,
    };
    (
        status,
        "application/json; charset=UTF-8".into(),
        value.to_string().into_bytes(),
    )
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        308 => "Resume Incomplete",
        409 => "Conflict",
        _ => "Error",
    }
}

fn boundary(content_type: &str) -> Option<String> {
    content_type.split(';').find_map(|p| {
        let (k, v) = p.split_once('=')?;
        k.trim()
            .eq_ignore_ascii_case("boundary")
            .then(|| v.trim().trim_matches('"').to_string())
    })
}

/// The bodies of a multipart body's parts (each part's headers dropped).
fn multipart<'a>(body: &'a [u8], boundary: &str) -> Vec<&'a [u8]> {
    let delimiter = format!("--{boundary}");
    let mut parts = Vec::new();
    let mut rest = body;
    let Some(first) = find(rest, delimiter.as_bytes()) else {
        return parts;
    };
    rest = &rest[first + delimiter.len()..];
    while !rest.starts_with(b"--") {
        let end = find(rest, delimiter.as_bytes()).unwrap_or(rest.len());
        let part = &rest[..end];
        let part = part.strip_prefix(b"\r\n").unwrap_or(part);
        let part = part.strip_suffix(b"\r\n").unwrap_or(part);
        if let Some(i) = find(part, b"\r\n\r\n") {
            parts.push(&part[i + 4..]);
        }
        if end >= rest.len() {
            break;
        }
        rest = &rest[end + delimiter.len()..];
    }
    parts
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}
