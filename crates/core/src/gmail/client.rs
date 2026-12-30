//! Gmail REST client for one account. Handles auth headers, retries with
//! exponential backoff (429, 5xx, rate-limit 403s) and batch requests.

use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;

use super::batch;
use super::pacer::{cost, QuotaPacer};
use super::types::{
    AttachmentBody, DraftList, DraftRef, ErrorEnvelope, Filter, FilterList, HistoryList,
    ImportedRef, LabelList, Message, MessageList, MessageRef, PeoplePage, Profile, RawMessage,
    SendAs, SendAsList, Thread, ThreadList, Vacation,
};
use crate::error::{CoreError, Result};

pub const GMAIL_BASE_URL: &str = "https://gmail.googleapis.com";
pub const PEOPLE_BASE_URL: &str = "https://people.googleapis.com";
pub const CALENDAR_BASE_URL: &str = "https://www.googleapis.com";
/// Google's sign-in profile (name and picture), as read at sign-in.
pub const USERINFO_BASE_URL: &str = "https://openidconnect.googleapis.com";

/// What Google's profile endpoint says about the account.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct UserProfile {
    pub name: Option<String>,
    pub picture: Option<String>,
}

/// Headers requested with `format=metadata`. Gmail charges the same for a
/// metadata request however many it names. The last ones are a mailing
/// list's way out and what else marks automatic mail (`unsubscribe::HEADERS`).
pub const METADATA_HEADERS: [&str; 17] = [
    "From",
    "Reply-To",
    "To",
    "Cc",
    "Bcc",
    "Subject",
    "Date",
    "Message-ID",
    "In-Reply-To",
    "References",
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "List-Id",
    "Authentication-Results",
    "DKIM-Signature",
    "List-Post",
    "Auto-Submitted",
];

/// Supplies access tokens for one account. `invalidate` is called after a
/// 401 so the next `access_token` call refreshes.
#[async_trait]
pub trait TokenSource: Send + Sync {
    async fn access_token(&self) -> Result<String>;
    async fn invalidate(&self);
}

#[derive(Debug, Clone)]
pub struct RetryPolicy {
    pub max_retries: u32,
    pub base_delay: Duration,
    pub max_delay: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_retries: 6,
            base_delay: Duration::from_secs(1),
            max_delay: Duration::from_secs(32),
        }
    }
}

impl RetryPolicy {
    /// Exponential backoff with full jitter, honoring Retry-After if given.
    pub fn delay(&self, attempt: u32, retry_after: Option<Duration>) -> Duration {
        if let Some(after) = retry_after {
            return after.min(self.max_delay);
        }
        let exp = self.base_delay.saturating_mul(1u32 << attempt.min(16));
        let capped = exp.min(self.max_delay);
        let jitter = fastrand::f64() * 0.5 + 0.5; // 50–100% of the step
        capped.mul_f64(jitter)
    }
}

/// How many requests go into one batch call. Google allows 100, but a
/// batch's requests hit the quota all at once, and the per-user limit allows
/// only about 100 units per second. 5 threads.get = 200 units, which the
/// pacer's 200-unit burst holds, so the batch is charged in full.
pub const BATCH_SIZE: usize = 5;

/// How long one piece of an import upload may take, over the client's
/// usual limit: on a slow connection a few megabytes take minutes.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);

/// The piece size of a resumable import (a multiple of 256 KiB, as Google
/// asks).
pub const IMPORT_CHUNK: usize = 8 * 1024 * 1024;

/// Receives diagnostic lines (rate limits, retries) for the sync log.
pub type Logger = Arc<dyn Fn(&str) + Send + Sync>;

/// Says whether the account may be asked anything now; see `with_gate`.
pub type Gate = Arc<dyn Fn() -> Result<()> + Send + Sync>;

#[derive(Clone)]
pub struct GmailClient {
    pub(crate) http: reqwest::Client,
    base_url: String,
    /// Google's People API (contacts), with the same sign-in.
    people_base_url: String,
    /// Google Calendar API (meeting invitations), with the same sign-in.
    pub(crate) calendar_base_url: String,
    /// Google's profile endpoint (`openid`/`profile`, asked at sign-in).
    userinfo_base_url: String,
    tokens: Arc<dyn TokenSource>,
    retry: RetryPolicy,
    /// Shared by every clone of this client, so all calls for the account
    /// draw from one quota budget.
    pacer: QuotaPacer,
    log: Option<Logger>,
    gate: Option<Gate>,
    /// Requests the user is waiting on skip ahead of background sync.
    interactive: bool,
}

impl GmailClient {
    /// Drops the access token kept for this account, so the next request
    /// gets a new one, or the reason it can't.
    pub async fn forget_access_token(&self) {
        self.tokens.invalidate().await;
    }

    pub fn new(http: reqwest::Client, tokens: Arc<dyn TokenSource>) -> Self {
        Self {
            people_base_url: PEOPLE_BASE_URL.into(),
            calendar_base_url: CALENDAR_BASE_URL.into(),
            userinfo_base_url: USERINFO_BASE_URL.into(),
            ..Self::with_base_url(http, tokens, GMAIL_BASE_URL)
        }
    }

    pub fn with_base_url(
        http: reqwest::Client,
        tokens: Arc<dyn TokenSource>,
        base_url: &str,
    ) -> Self {
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
            // Tests point both at one mock server.
            people_base_url: base_url.trim_end_matches('/').to_string(),
            calendar_base_url: base_url.trim_end_matches('/').to_string(),
            userinfo_base_url: base_url.trim_end_matches('/').to_string(),
            tokens,
            retry: RetryPolicy::default(),
            pacer: QuotaPacer::default(),
            log: None,
            gate: None,
            interactive: false,
        }
    }

    pub fn with_pacer(mut self, pacer: QuotaPacer) -> Self {
        self.pacer = pacer;
        self
    }

    /// The same account and quota budget, but for things the user is
    /// waiting on (opening a message): requests go ahead of background sync.
    pub fn interactive(&self) -> Self {
        Self {
            interactive: true,
            ..self.clone()
        }
    }

    pub fn with_logger(mut self, log: Logger) -> Self {
        self.log = Some(log);
        self
    }

    /// Asked before every request, retries included, so clones handed out
    /// earlier stop too.
    pub fn with_gate(mut self, gate: Gate) -> Self {
        self.gate = Some(gate);
        self
    }

    async fn access_token(&self) -> Result<String> {
        let ask = || self.gate.as_ref().map_or(Ok(()), |gate| gate());
        ask()?;
        let token = self.tokens.access_token().await?;
        // Getting it can take a refresh, long enough for the answer to change.
        ask()?;
        Ok(token)
    }

    pub(crate) fn log(&self, line: &str) {
        if let Some(log) = &self.log {
            log(line);
        }
    }

    /// Slows this account down after Google reported a rate limit.
    async fn throttle(&self, what: &str, status: u16, body: &str) {
        // A per-minute quota only resets as its one-minute window rolls
        // forward; requests sent meanwhile are refused (and may count), so
        // stop entirely for a minute. Other limits get a short pause.
        let pause = if body.contains("per minute") {
            Duration::from_secs(60)
        } else {
            Duration::from_secs(5)
        };
        let rate = self.pacer.throttle(pause).await;
        self.log(&format!(
            "rate limited ({what}, HTTP {status}): {}; pausing {}s, then {rate:.0} units/s",
            diagnostic(body),
            pause.as_secs()
        ));
    }

    /// Spends quota before a call, logging usage once a minute.
    async fn spend(&self, units: u32) {
        let report = if self.interactive {
            self.pacer.acquire_now(units).await
        } else {
            self.pacer.acquire(units).await
        };
        if let Some(report) = report {
            self.log(&format!(
                "quota: {} units used in the last minute (rate now {:.0} units/s)",
                report.units, report.rate
            ));
        }
    }

    pub fn with_retry(mut self, retry: RetryPolicy) -> Self {
        self.retry = retry;
        self
    }

    fn url(&self, path: &str) -> String {
        format!("{}/gmail/v1/users/me/{}", self.base_url, path)
    }

    pub async fn profile(&self) -> Result<Profile> {
        self.get_json(&self.url("profile"), &[], cost::PROFILE)
            .await
    }

    pub async fn labels(&self) -> Result<LabelList> {
        self.get_json(&self.url("labels"), &[], cost::LABELS_LIST)
            .await
    }

    /// `labels.create`: a new user label, shown in lists as Gmail does.
    pub async fn create_label(&self, name: &str) -> Result<super::types::Label> {
        let url = self.url("labels");
        let body = serde_json::json!({
            "name": name,
            "labelListVisibility": "labelShow",
            "messageListVisibility": "show",
        });
        let response = self
            .send_with(
                cost::LABELS_CHANGE,
                || self.http.post(&url).json(&body),
                Retry::OnlyUnsent,
            )
            .await?;
        response.json().await.map_err(net_error)
    }

    /// `labels.patch`: renames a user label.
    pub async fn rename_label(&self, id: &str, name: &str) -> Result<()> {
        let url = self.url(&format!("labels/{id}"));
        let body = serde_json::json!({ "name": name });
        self.send_paid(cost::LABELS_CHANGE, || self.http.patch(&url).json(&body))
            .await?;
        Ok(())
    }

    /// `labels.get`: one label as Gmail has it now, every field kept.
    pub async fn get_label(&self, id: &str) -> Result<serde_json::Value> {
        let url = self.url(&format!("labels/{id}"));
        let response = self
            .send_paid(cost::LABELS_GET, || self.http.get(&url))
            .await?;
        response.json().await.map_err(net_error)
    }

    /// `labels.update`: replaces a label with `label` (as `get_label` gave
    /// it, changed). A field left out goes back to Gmail's default, which
    /// is how a color is removed.
    pub async fn update_label(&self, id: &str, label: &serde_json::Value) -> Result<()> {
        let url = self.url(&format!("labels/{id}"));
        self.send_paid(cost::LABELS_CHANGE, || self.http.put(&url).json(label))
            .await?;
        Ok(())
    }

    /// `labels.delete`. Already gone counts as deleted.
    pub async fn delete_label(&self, id: &str) -> Result<()> {
        let url = self.url(&format!("labels/{id}"));
        match self
            .send_paid(cost::LABELS_CHANGE, || self.http.delete(&url))
            .await
        {
            Ok(_) | Err(CoreError::NotFound(_)) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// `threads.list`, newest first. `None` lists All Mail (everything but
    /// Spam and Trash).
    pub async fn list_threads(
        &self,
        label: Option<&str>,
        page_token: Option<&str>,
        max_results: u32,
    ) -> Result<ThreadList> {
        self.search_threads(label, None, false, page_token, max_results)
            .await
    }

    /// `threads.list` with an optional Gmail search (`q`), newest first.
    /// Spam and Trash are left out unless `spam_trash` (or the label is
    /// one of them).
    pub async fn search_threads(
        &self,
        label: Option<&str>,
        q: Option<&str>,
        spam_trash: bool,
        page_token: Option<&str>,
        max_results: u32,
    ) -> Result<ThreadList> {
        let max = max_results.to_string();
        let mut query = vec![("maxResults", max.as_str())];
        if let Some(q) = q {
            query.push(("q", q));
        }
        if let Some(label) = label {
            query.push(("labelIds", label));
        }
        if spam_trash || matches!(label, Some("SPAM" | "TRASH")) {
            query.push(("includeSpamTrash", "true"));
        }
        if let Some(token) = page_token {
            query.push(("pageToken", token));
        }
        self.get_json(&self.url("threads"), &query, cost::THREADS_LIST)
            .await
    }

    /// `messages.list` for a Gmail search, newest first (IDs only).
    pub async fn search_message_ids(
        &self,
        q: &str,
        page_token: Option<&str>,
        max_results: u32,
    ) -> Result<MessageList> {
        let max = max_results.to_string();
        let mut query = vec![("q", q), ("maxResults", max.as_str())];
        if let Some(token) = page_token {
            query.push(("pageToken", token));
        }
        self.get_json(&self.url("messages"), &query, cost::MESSAGES_LIST)
            .await
    }

    /// `messages.list` for one label, Spam and Trash included (IDs only).
    pub async fn label_message_ids(
        &self,
        label: &str,
        page_token: Option<&str>,
        max_results: u32,
    ) -> Result<MessageList> {
        let max = max_results.to_string();
        let mut query = vec![
            ("labelIds", label),
            ("includeSpamTrash", "true"),
            ("maxResults", max.as_str()),
        ];
        if let Some(token) = page_token {
            query.push(("pageToken", token));
        }
        self.get_json(&self.url("messages"), &query, cost::MESSAGES_LIST)
            .await
    }

    /// `threads.get` with `format=metadata`. `Ok(None)` if the thread is gone.
    pub async fn thread_metadata(&self, id: &str) -> Result<Option<Thread>> {
        let mut query = vec![("format", "metadata")];
        query.extend(METADATA_HEADERS.iter().map(|h| ("metadataHeaders", *h)));
        match self
            .get_json(
                &self.url(&format!("threads/{id}")),
                &query,
                cost::THREADS_GET,
            )
            .await
        {
            Ok(t) => Ok(Some(t)),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub async fn message_full(&self, id: &str) -> Result<Message> {
        self.get_json(
            &self.url(&format!("messages/{id}")),
            &[("format", "full")],
            cost::MESSAGES_GET_FULL,
        )
        .await
    }

    /// `messages.get` with `format=raw`: the email exactly as it arrived.
    pub async fn message_raw(&self, id: &str) -> Result<Vec<u8>> {
        let message: RawMessage = self
            .get_json(
                &self.url(&format!("messages/{id}")),
                &[("format", "raw")],
                cost::MESSAGES_GET_FULL,
            )
            .await?;
        super::parse::decode_base64url(&message.raw)
            .ok_or_else(|| CoreError::Other("the original email was not valid base64".into()))
    }

    /// `messages.get` with `format=metadata`: one message's headers.
    pub async fn message_metadata(&self, id: &str) -> Result<Message> {
        let mut query = vec![("format", "metadata")];
        query.extend(METADATA_HEADERS.iter().map(|h| ("metadataHeaders", *h)));
        self.get_json(
            &self.url(&format!("messages/{id}")),
            &query,
            cost::MESSAGES_GET_METADATA,
        )
        .await
    }

    /// One message's headers by name (`format=metadata`), for a header the
    /// sync doesn't keep: Bcc, which Gmail keeps on your own sent copy.
    pub async fn message_headers(&self, id: &str, names: &[&str]) -> Result<Message> {
        let mut query = vec![("format", "metadata")];
        query.extend(names.iter().map(|h| ("metadataHeaders", *h)));
        self.get_json(
            &self.url(&format!("messages/{id}")),
            &query,
            cost::MESSAGES_GET_METADATA,
        )
        .await
    }

    /// `settings.sendAs.list`: the main address and any aliases.
    pub async fn send_as(&self) -> Result<SendAsList> {
        self.get_json(&self.url("settings/sendAs"), &[], cost::SETTINGS_GET)
            .await
    }

    /// `settings.sendAs.patch` with only the signature (the one part of an
    /// address `gmail.settings.basic` may change).
    pub async fn set_signature(&self, email: &str, html: &str) -> Result<SendAs> {
        let url = self.url(&format!("settings/sendAs/{}", path_segment(email)));
        let body = serde_json::json!({ "signature": html });
        let response = self
            .send_paid(cost::SEND_AS_CHANGE, || self.http.patch(&url).json(&body))
            .await?;
        response.json().await.map_err(net_error)
    }

    /// `settings.getVacation`: the vacation responder.
    pub async fn vacation(&self) -> Result<Vacation> {
        self.get_json(&self.url("settings/vacation"), &[], cost::SETTINGS_GET)
            .await
    }

    /// `settings.updateVacation`: replaces the vacation responder settings.
    pub async fn set_vacation(&self, vacation: &Vacation) -> Result<Vacation> {
        let url = self.url("settings/vacation");
        let response = self
            .send_paid(cost::SETTINGS_CHANGE, || self.http.put(&url).json(vacation))
            .await?;
        response.json().await.map_err(net_error)
    }

    /// `settings.filters.list`: the account's rules.
    pub async fn filters(&self) -> Result<FilterList> {
        self.get_json(&self.url("settings/filters"), &[], cost::SETTINGS_GET)
            .await
    }

    /// `settings.filters.get`: one rule. `Ok(None)` if it's gone.
    pub async fn filter(&self, id: &str) -> Result<Option<Filter>> {
        match self
            .get_json(
                &self.url(&format!("settings/filters/{id}")),
                &[],
                cost::SETTINGS_GET,
            )
            .await
        {
            Ok(f) => Ok(Some(f)),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// `settings.filters.create`. Only retried when Google certainly
    /// didn't act, so a retry can't leave two copies.
    pub async fn create_filter(&self, filter: &Filter) -> Result<Filter> {
        let url = self.url("settings/filters");
        let response = self
            .send_with(
                cost::SETTINGS_CHANGE,
                || self.http.post(&url).json(filter),
                Retry::OnlyUnsent,
            )
            .await?;
        response.json().await.map_err(net_error)
    }

    /// `settings.filters.delete`. Already gone counts as deleted.
    pub async fn delete_filter(&self, id: &str) -> Result<()> {
        let url = self.url(&format!("settings/filters/{id}"));
        match self
            .send_paid(cost::SETTINGS_CHANGE, || self.http.delete(&url))
            .await
        {
            Ok(_) | Err(CoreError::NotFound(_)) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// `messages.batchModify`: add/remove labels on up to 1,000 messages.
    pub async fn batch_modify_messages(
        &self,
        ids: &[String],
        add: &[String],
        remove: &[String],
    ) -> Result<()> {
        let url = self.url("messages/batchModify");
        let body = serde_json::json!({
            "ids": ids,
            "addLabelIds": add,
            "removeLabelIds": remove,
        });
        self.send_paid(cost::MESSAGES_BATCH_MODIFY, || {
            self.http.post(&url).json(&body)
        })
        .await?;
        Ok(())
    }

    /// `messages.send` with a complete RFC 5322 message. `thread_id` puts it
    /// in that Gmail thread (the subject and References must match too).
    ///
    /// Never retried after the request may have reached Google (timeouts,
    /// server errors): the mail might have gone, and a retry would send it
    /// twice. Those fail as [`CoreError::MaybeSent`]. Rate limits and
    /// connection failures happen before Gmail accepts anything, so those
    /// still retry.
    pub async fn send_message(&self, raw: &[u8], thread_id: Option<&str>) -> Result<MessageRef> {
        let metadata = match thread_id {
            Some(thread) => serde_json::json!({ "threadId": thread }),
            None => serde_json::json!({}),
        };
        self.upload(
            cost::MESSAGES_SEND,
            Method::POST,
            "messages/send",
            &metadata,
            raw,
            Retry::Mail,
        )
        .await
    }

    /// `messages.insert`: puts a complete message in the mailbox with
    /// `labels`, as if it had arrived, without sending it. For mail sent
    /// another way (`crate::smtp`), so Gmail's Sent has it; `thread_id`
    /// puts it in that conversation, as for [`Self::send_message`].
    ///
    /// Like sending, only retried when Google certainly didn't act: a
    /// retry after a timeout could put a second copy in Sent. The caller
    /// keeps the message and tries again later instead.
    pub async fn insert_message(
        &self,
        raw: &[u8],
        thread_id: Option<&str>,
        labels: &[&str],
    ) -> Result<MessageRef> {
        let mut metadata = serde_json::json!({ "labelIds": labels });
        if let Some(thread) = thread_id {
            metadata["threadId"] = serde_json::json!(thread);
        }
        self.upload(
            cost::MESSAGES_INSERT,
            Method::POST,
            "messages",
            &metadata,
            raw,
            Retry::OnlyUnsent,
        )
        .await
    }

    /// `messages.import`, first step: begins a resumable upload of an email
    /// of `len` bytes, which Gmail will add with `labels` as if it had
    /// arrived, dated by its own `Date` header and never put in Spam.
    /// Returns the upload's address, for [`Self::import_upload`]. Beginning
    /// one adds nothing to the mailbox, so it's retried like a read.
    pub async fn import_session(&self, labels: &[&str], len: usize) -> Result<String> {
        let start = format!(
            "{}/upload/gmail/v1/users/me/messages/import?uploadType=resumable\
             &internalDateSource=dateHeader&neverMarkSpam=true&processForCalendar=false",
            self.base_url
        );
        let metadata = serde_json::json!({ "labelIds": labels });
        let total = len.to_string();
        let response = self
            .send_with(
                cost::MESSAGES_IMPORT,
                || {
                    self.http
                        .post(&start)
                        .header("X-Upload-Content-Type", "message/rfc822")
                        .header("X-Upload-Content-Length", &total)
                        .json(&metadata)
                },
                Retry::Transient,
            )
            .await?;
        let session = response
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| CoreError::Other("Gmail gave no upload address".into()))?;
        // The address gets the sign-in and the email: only Google's.
        if !upload_address_allowed(&self.base_url, &session) {
            return Err(CoreError::Other(
                "Gmail gave an upload address that isn't Google's".into(),
            ));
        }
        Ok(session)
    }

    /// `messages.import`, second step: sends `raw` to the upload at
    /// `session`, in [`IMPORT_CHUNK`] pieces, and returns the email Gmail
    /// added. With `resume`, it first asks Gmail how much it has (the
    /// upload was begun before a quit or a failure), so an email Gmail
    /// already has is never sent again. `progress` hears the bytes Gmail
    /// has before each piece, and ends the upload (`CoreError::Cancelled`,
    /// to go on later with `resume`) by answering false.
    ///
    /// A piece that fails or gets no clear answer is followed by asking
    /// Gmail how much it has; tries that move nothing on are limited. An
    /// upload Gmail no longer knows (they expire after about a week), or an
    /// address that isn't Google's, is `CoreError::NotFound`: the caller
    /// begins a new one.
    pub async fn import_upload(
        &self,
        session: &str,
        raw: &[u8],
        resume: bool,
        progress: &(dyn Fn(u64) -> bool + Send + Sync),
    ) -> Result<ImportedRef> {
        // Checked again here: the address comes from the cache.
        if !upload_address_allowed(&self.base_url, session) {
            return Err(CoreError::NotFound("not a Google upload address".into()));
        }
        let total = raw.len();
        let mut sent = 0usize;
        // Ask Gmail first: the upload was begun before.
        let mut ask = resume;
        let mut stalled = 0u32;
        let mut refreshed = false;
        loop {
            if ask {
                match self.upload_status(session, total).await? {
                    UploadStatus::Done(done) => {
                        progress(total as u64);
                        return Ok(done);
                    }
                    UploadStatus::Has(n) => sent = n,
                }
                ask = false;
            }
            if !progress(sent as u64) {
                return Err(CoreError::Cancelled);
            }
            let before = sent;
            let mut wait = None;
            if sent >= total {
                // Gmail says it has every byte but gave no result: ask again
                // rather than send an empty piece.
                ask = true;
            } else {
                match self.put_piece(session, raw, sent).await? {
                    Piece::Done(done) => {
                        progress(total as u64);
                        return Ok(done);
                    }
                    Piece::Has(n) => sent = n,
                    Piece::SignIn(_) if !refreshed => {
                        self.tokens.invalidate().await;
                        refreshed = true;
                    }
                    Piece::SignIn(message) => return Err(CoreError::Auth(message)),
                    Piece::Unclear(after) => {
                        ask = true;
                        wait = after;
                    }
                }
            }
            if sent > before {
                stalled = 0;
                continue;
            }
            stalled += 1;
            if stalled > self.retry.max_retries {
                return Err(CoreError::Network("the upload stopped moving on".into()));
            }
            tokio::time::sleep(self.retry.delay(stalled - 1, wait)).await;
        }
    }

    /// Sends the piece of `raw` from `sent` to the upload at `session`.
    async fn put_piece(&self, session: &str, raw: &[u8], sent: usize) -> Result<Piece> {
        let total = raw.len();
        let end = (sent + IMPORT_CHUNK).min(total);
        let token = self.access_token().await?;
        let result = self
            .http
            .put(session)
            .timeout(UPLOAD_TIMEOUT)
            .bearer_auth(token)
            .header("Content-Type", "message/rfc822")
            .header("Content-Range", format!("bytes {sent}-{}/{total}", end - 1))
            .body(raw[sent..end].to_vec())
            .send()
            .await;
        let Ok(response) = result else {
            // No answer: Gmail may have the piece.
            return Ok(Piece::Unclear(None));
        };
        let status = response.status().as_u16();
        let after = retry_after(&response);
        match status {
            200 | 201 => Ok(Piece::Done(self.finished(response).await?)),
            308 => Ok(Piece::Has(received(&response, total)?)),
            401 => {
                let body = response.text().await.unwrap_or_default();
                Ok(Piece::SignIn(error_message(&body)))
            }
            404 | 410 => Err(CoreError::NotFound("the upload expired".into())),
            _ => {
                let body = response.text().await.unwrap_or_default();
                // Busy, or no answer in time: Gmail may have the piece.
                if status == 408 || is_retryable(status, &body) {
                    self.log(&format!(
                        "import upload: HTTP {status}, asking how much Gmail has: {}",
                        diagnostic(&body)
                    ));
                    Ok(Piece::Unclear(after))
                } else {
                    // A refusal (of the email, or of the account).
                    Err(api_error(status, &body))
                }
            }
        }
    }

    /// Reads the email Gmail added at the end of an upload. When its
    /// answer can't be read, the log gets its shape ([`answer_shape`]),
    /// never its values.
    async fn finished(&self, response: Response) -> Result<ImportedRef> {
        let status = response.status().as_u16();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let (kind, encoding) = (header("content-type"), header("content-encoding"));
        let body = response.bytes().await.map_err(net_error)?;
        match serde_json::from_slice::<ImportedRef>(&body) {
            Ok(done) => Ok(done),
            Err(e) => {
                self.log(&format!(
                    "import upload: HTTP {status} answer unreadable ({:?}): {}",
                    e.classify(),
                    answer_shape(kind.as_deref(), encoding.as_deref(), &body)
                ));
                Err(CoreError::Network(
                    "Gmail's answer to the upload couldn't be read".into(),
                ))
            }
        }
    }

    /// How much of a resumable upload Gmail has, or its result if it has
    /// it all. Anything but a clear answer is a failure to reach Gmail (to
    /// wait out), never a refusal of the email.
    async fn upload_status(&self, session: &str, total: usize) -> Result<UploadStatus> {
        let mut refreshed = false;
        loop {
            let token = self.access_token().await?;
            let response = self
                .http
                .put(session)
                .bearer_auth(token)
                .header("Content-Range", format!("bytes */{total}"))
                .body(Vec::new())
                .send()
                .await
                .map_err(net_error)?;
            return match response.status().as_u16() {
                200 | 201 => Ok(UploadStatus::Done(self.finished(response).await?)),
                308 => Ok(UploadStatus::Has(received(&response, total)?)),
                401 if !refreshed => {
                    self.tokens.invalidate().await;
                    refreshed = true;
                    continue;
                }
                401 => {
                    let body = response.text().await.unwrap_or_default();
                    Err(CoreError::Auth(error_message(&body)))
                }
                404 | 410 => Err(CoreError::NotFound("the upload expired".into())),
                status => {
                    let body = response.text().await.unwrap_or_default();
                    // Access taken away (not a rate limit): the person has
                    // to act, so say so rather than wait. The upload is kept.
                    if status == 403 && !is_retryable(status, &body) {
                        return Err(api_error(status, &body));
                    }
                    Err(CoreError::Network(format!(
                        "asking how an upload went: HTTP {status}: {}",
                        diagnostic(&body)
                    )))
                }
            };
        }
    }

    /// `drafts.create`: saves a new draft (in `thread_id`'s conversation).
    /// A retried create could leave a second draft, so like sending it
    /// only retries when Google certainly didn't act.
    pub async fn create_draft(&self, raw: &[u8], thread_id: Option<&str>) -> Result<DraftRef> {
        let metadata = serde_json::json!({ "message": thread_message(thread_id) });
        self.upload(
            cost::DRAFTS_CREATE,
            Method::POST,
            "drafts",
            &metadata,
            raw,
            Retry::OnlyUnsent,
        )
        .await
    }

    /// `drafts.update`: replaces a draft's content (safe to retry).
    pub async fn update_draft(
        &self,
        id: &str,
        raw: &[u8],
        thread_id: Option<&str>,
    ) -> Result<DraftRef> {
        let metadata = serde_json::json!({ "id": id, "message": thread_message(thread_id) });
        self.upload(
            cost::DRAFTS_UPDATE,
            Method::PUT,
            &format!("drafts/{id}"),
            &metadata,
            raw,
            Retry::Transient,
        )
        .await
    }

    /// The account's Google profile (name and picture), the same call that
    /// reads it at sign-in, with the same permission. Not Gmail quota, so no
    /// pacing.
    pub async fn user_profile(&self) -> Result<UserProfile> {
        let url = format!("{}/v1/userinfo", self.userinfo_base_url);
        let response = self.send(|| self.http.get(&url)).await?;
        response.json().await.map_err(net_error)
    }

    /// People API `people.connections.list`: the account's saved contacts
    /// (names, addresses and photos). Not Gmail quota, so no pacing.
    pub async fn contacts_page(&self, page_token: Option<&str>) -> Result<PeoplePage> {
        let url = format!("{}/v1/people/me/connections", self.people_base_url);
        let mut query = vec![
            ("personFields", "names,emailAddresses,photos"),
            ("pageSize", "1000"),
        ];
        if let Some(t) = page_token {
            query.push(("pageToken", t));
        }
        let response = self.send(|| self.http.get(&url).query(&query)).await?;
        response.json().await.map_err(net_error)
    }

    /// People API `otherContacts.list`: people Gmail saved automatically
    /// because the account exchanged mail with them. It asks for their
    /// Google profile too (the same permission), since these entries rarely
    /// carry a photo of their own and Gmail shows the profile's.
    pub async fn other_contacts_page(&self, page_token: Option<&str>) -> Result<PeoplePage> {
        let url = format!("{}/v1/otherContacts", self.people_base_url);
        let mut query = vec![
            ("readMask", "names,emailAddresses,photos"),
            ("sources", "READ_SOURCE_TYPE_CONTACT"),
            ("sources", "READ_SOURCE_TYPE_PROFILE"),
            ("pageSize", "1000"),
        ];
        if let Some(t) = page_token {
            query.push(("pageToken", t));
        }
        let response = self.send(|| self.http.get(&url).query(&query)).await?;
        response.json().await.map_err(net_error)
    }

    /// `drafts.list`: one page (up to 500) of drafts, each ID with its
    /// message, from `page_token` on. Drafts in Spam and Trash too, which
    /// Gmail otherwise leaves out: one in the Trash opens in the composer,
    /// as in Gmail on the web.
    pub async fn list_drafts(&self, page_token: Option<&str>) -> Result<DraftList> {
        let mut query = vec![("maxResults", "500"), ("includeSpamTrash", "true")];
        if let Some(token) = page_token {
            query.push(("pageToken", token));
        }
        self.get_json(&self.url("drafts"), &query, cost::DRAFTS_LIST)
            .await
    }

    /// `drafts.get` with `format=minimal`: the message a draft holds now.
    /// `Ok(None)` if the draft is gone.
    pub async fn draft(&self, id: &str) -> Result<Option<DraftRef>> {
        match self
            .get_json(
                &self.url(&format!("drafts/{id}")),
                &[("format", "minimal")],
                cost::DRAFTS_GET,
            )
            .await
        {
            Ok(d) => Ok(Some(d)),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// `drafts.delete`. A draft that's already gone counts as deleted.
    pub async fn delete_draft(&self, id: &str) -> Result<()> {
        let url = self.url(&format!("drafts/{id}"));
        match self
            .send_paid(cost::DRAFTS_DELETE, || self.http.delete(&url))
            .await
        {
            Ok(_) | Err(CoreError::NotFound(_)) => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// A message upload (`uploadType=multipart`: JSON metadata, then the
    /// RFC 5322 message), which takes messages up to 35 MB.
    async fn upload<T: DeserializeOwned>(
        &self,
        units: u32,
        method: Method,
        path: &str,
        metadata: &serde_json::Value,
        raw: &[u8],
        retry: Retry,
    ) -> Result<T> {
        let url = format!(
            "{}/upload/gmail/v1/users/me/{path}?uploadType=multipart",
            self.base_url
        );
        let boundary = format!("upload_boundary_{:016x}", fastrand::u64(..));
        let mut body = format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n--{boundary}\r\nContent-Type: message/rfc822\r\n\r\n"
        )
        .into_bytes();
        body.extend_from_slice(raw);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let content_type = format!("multipart/related; boundary={boundary}");
        let response = self
            .send_with(
                units,
                || {
                    self.http
                        .request(method.clone(), &url)
                        .header("Content-Type", &content_type)
                        .body(body.clone())
                },
                retry,
            )
            .await?;
        response.json().await.map_err(|e| match retry {
            Retry::Mail => maybe_sent(),
            _ => net_error(e),
        })
    }

    /// `threads.modify`: add/remove labels on every message of a thread.
    /// Answers with the thread's emails as Gmail has them now, when its
    /// answer lists them: they can include one the cache hasn't seen.
    pub async fn modify_thread(
        &self,
        id: &str,
        add: &[&str],
        remove: &[&str],
    ) -> Result<Vec<super::types::Message>> {
        let url = self.url(&format!("threads/{id}/modify"));
        let body = serde_json::json!({ "addLabelIds": add, "removeLabelIds": remove });
        let answer = self
            .send_paid(cost::THREADS_MODIFY, || self.http.post(&url).json(&body))
            .await?;
        // The change is made by now, so an answer that can't be read is not
        // a failure.
        Ok(answer
            .json::<super::types::Thread>()
            .await
            .map(|t| t.messages)
            .unwrap_or_default())
    }

    /// `threads.trash`: moves every message of a thread to the Trash.
    pub async fn trash_thread(&self, id: &str) -> Result<()> {
        self.post_empty(&format!("threads/{id}/trash"), cost::THREADS_TRASH)
            .await
    }

    /// `threads.untrash`: takes every message of a thread out of the Trash.
    pub async fn untrash_thread(&self, id: &str) -> Result<()> {
        self.post_empty(&format!("threads/{id}/untrash"), cost::THREADS_UNTRASH)
            .await
    }

    /// `messages.modify`: add/remove labels on one message.
    pub async fn modify_message(&self, id: &str, add: &[&str], remove: &[&str]) -> Result<()> {
        let url = self.url(&format!("messages/{id}/modify"));
        let body = serde_json::json!({ "addLabelIds": add, "removeLabelIds": remove });
        self.send_paid(cost::MESSAGES_MODIFY, || self.http.post(&url).json(&body))
            .await?;
        Ok(())
    }

    /// `messages.trash`: moves one message to the Trash.
    pub async fn trash_message(&self, id: &str) -> Result<()> {
        self.post_empty(&format!("messages/{id}/trash"), cost::MESSAGES_TRASH)
            .await
    }

    /// `messages.untrash`: takes one message out of the Trash.
    pub async fn untrash_message(&self, id: &str) -> Result<()> {
        self.post_empty(&format!("messages/{id}/untrash"), cost::MESSAGES_UNTRASH)
            .await
    }

    async fn post_empty(&self, path: &str, units: u32) -> Result<()> {
        let url = self.url(path);
        self.send_paid(units, || self.http.post(&url)).await?;
        Ok(())
    }

    /// `messages.attachments.get`: an attachment's bytes.
    pub async fn attachment(&self, message_id: &str, attachment_id: &str) -> Result<Vec<u8>> {
        let body: AttachmentBody = self
            .get_json(
                &self.url(&format!(
                    "messages/{message_id}/attachments/{attachment_id}"
                )),
                &[],
                cost::ATTACHMENTS_GET,
            )
            .await?;
        super::parse::decode_base64url(&body.data)
            .ok_or_else(|| CoreError::Other("attachment data was not valid base64".into()))
    }

    /// `history.list`. A 404 means the start ID is too old.
    pub async fn history(
        &self,
        start_history_id: u64,
        page_token: Option<&str>,
    ) -> Result<HistoryList> {
        let start = start_history_id.to_string();
        let mut query = vec![("startHistoryId", start.as_str()), ("maxResults", "500")];
        if let Some(token) = page_token {
            query.push(("pageToken", token));
        }
        match self
            .get_json(&self.url("history"), &query, cost::HISTORY_LIST)
            .await
        {
            Err(CoreError::NotFound(_)) => Err(CoreError::HistoryExpired),
            other => other,
        }
    }

    /// Fetches many threads' metadata using batch requests. Returns one entry
    /// per requested ID, in order; `None` for threads that no longer exist.
    /// Individual parts that were rate limited are retried with backoff.
    pub async fn batch_thread_metadata(&self, ids: &[String]) -> Result<Vec<Option<Thread>>> {
        self.batch_get(ids, cost::THREADS_GET, |id| {
            let mut path = format!("/gmail/v1/users/me/threads/{id}?format=metadata");
            for h in METADATA_HEADERS {
                path.push_str("&metadataHeaders=");
                path.push_str(h);
            }
            path
        })
        .await
    }

    /// Fetches many messages' headers by name (`messages.get` with
    /// `format=metadata`) using batch requests, like
    /// `batch_thread_metadata`: one entry per ID, `None` for a message that
    /// no longer exists.
    pub async fn batch_message_headers(
        &self,
        ids: &[String],
        names: &[&str],
    ) -> Result<Vec<Option<Message>>> {
        self.batch_get(ids, cost::MESSAGES_GET_METADATA, |id| {
            let mut path = format!("/gmail/v1/users/me/messages/{id}?format=metadata");
            for h in names {
                path.push_str("&metadataHeaders=");
                path.push_str(h);
            }
            path
        })
        .await
    }

    /// Sends one `GET` per ID (its path from `path`, each costing `units`)
    /// in batches of `BATCH_SIZE`, retrying the parts that were rate
    /// limited with backoff.
    async fn batch_get<T: DeserializeOwned + Clone>(
        &self,
        ids: &[String],
        units: u32,
        path: impl Fn(&str) -> String,
    ) -> Result<Vec<Option<T>>> {
        let mut results: Vec<Option<Option<T>>> = vec![None; ids.len()];
        for chunk_start in (0..ids.len()).step_by(BATCH_SIZE) {
            let chunk_end = (chunk_start + BATCH_SIZE).min(ids.len());
            let mut pending: Vec<usize> = (chunk_start..chunk_end).collect();
            let mut attempt = 0;
            while !pending.is_empty() {
                let paths: Vec<String> = pending.iter().map(|&i| path(&ids[i])).collect();
                let parts = self.send_batch(&paths, units).await?;
                let mut retry_later = Vec::new();
                let mut limited: Option<(u16, String)> = None;
                for (slot, &index) in pending.iter().enumerate() {
                    match parts.get(slot) {
                        Some(part) if part.status == 200 => {
                            results[index] = Some(Some(serde_json::from_str(&part.body)?));
                        }
                        Some(part) if part.status == 404 => results[index] = Some(None),
                        Some(part) if part.status == 0 || is_retryable(part.status, &part.body) => {
                            if limited.is_none() {
                                limited = Some((part.status, part.body.clone()));
                            }
                            retry_later.push(index)
                        }
                        Some(part) => return Err(api_error(part.status, &part.body)),
                        None => retry_later.push(index),
                    }
                }
                pending = retry_later;
                if !pending.is_empty() {
                    let (status, body) = limited.unwrap_or_default();
                    self.throttle(
                        &format!("{} of {} batch items", pending.len(), paths.len()),
                        status,
                        &body,
                    )
                    .await;
                    if attempt >= self.retry.max_retries {
                        return Err(CoreError::RateLimited(format!(
                            "{} batch items still failing after retries: {}",
                            pending.len(),
                            diagnostic(&body)
                        )));
                    }
                    tokio::time::sleep(self.retry.delay(attempt, None)).await;
                    attempt += 1;
                }
            }
        }
        Ok(results.into_iter().map(|r| r.flatten()).collect())
    }

    async fn send_batch(&self, paths: &[String], each: u32) -> Result<Vec<batch::BatchPart>> {
        // Google charges each request inside a batch separately.
        let units = each * paths.len() as u32;
        let boundary = format!("batch_boundary_{}", fastrand::u64(..));
        let body = batch::build_request(&boundary, paths);
        let url = format!("{}/batch/gmail/v1", self.base_url);
        let response = self
            .send_paid(units, || {
                self.http
                    .post(&url)
                    .header(
                        "Content-Type",
                        format!("multipart/mixed; boundary={boundary}"),
                    )
                    .body(body.clone())
            })
            .await?;
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_string();
        let text = response.text().await.map_err(net_error)?;
        batch::parse_response(&content_type, &text, paths.len())
    }

    async fn get_json<T: DeserializeOwned>(
        &self,
        url: &str,
        query: &[(&str, &str)],
        units: u32,
    ) -> Result<T> {
        let response = self
            .send_paid(units, || self.http.request(Method::GET, url).query(query))
            .await?;
        response.json::<T>().await.map_err(net_error)
    }

    /// Sends a request that isn't Gmail quota (Google's profile, contacts
    /// and calendar), adding auth and retrying transient failures.
    pub(crate) async fn send(&self, build: impl Fn() -> RequestBuilder) -> Result<Response> {
        self.send_with(0, build, Retry::Transient).await
    }

    /// Sends a Gmail request costing `units`, like `send`.
    async fn send_paid(&self, units: u32, build: impl Fn() -> RequestBuilder) -> Result<Response> {
        self.send_with(units, build, Retry::Transient).await
    }

    /// Every attempt pays `units` before it goes out, since Google charges
    /// each request it receives. A retry after a rate limit therefore also
    /// waits out the pacer's pause (unless the user is waiting for it).
    async fn send_with(
        &self,
        units: u32,
        build: impl Fn() -> RequestBuilder,
        retry: Retry,
    ) -> Result<Response> {
        let mut attempt = 0;
        let mut refreshed = false;
        loop {
            if units > 0 {
                self.spend(units).await;
            }
            let token = self.access_token().await?;
            let result = build().bearer_auth(token).send().await;
            let response = match result {
                Ok(r) => r,
                // One that timed out took `CONNECT_TIMEOUT` already: someone
                // waiting to hear whether their mail went is told.
                Err(e)
                    if attempt < self.retry.max_retries
                        && match retry {
                            Retry::Transient => e.is_connect() || e.is_timeout(),
                            Retry::OnlyUnsent | Retry::Mail => e.is_connect() && !e.is_timeout(),
                        } =>
                {
                    tokio::time::sleep(self.retry.delay(attempt, None)).await;
                    attempt += 1;
                    continue;
                }
                Err(e) if retry == Retry::Mail && !e.is_connect() && !e.is_builder() => {
                    self.log(&format!("sending broke off: {}", net_error(e)));
                    return Err(maybe_sent());
                }
                Err(e) => return Err(net_error(e)),
            };
            let status = response.status();
            if status.is_success() {
                return Ok(response);
            }
            if status == StatusCode::UNAUTHORIZED && !refreshed {
                self.tokens.invalidate().await;
                refreshed = true;
                continue;
            }
            let retry_after = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.trim().parse::<u64>().ok())
                .map(Duration::from_secs);
            let body = response.text().await.unwrap_or_default();
            let unsent = matches!(status.as_u16(), 403 | 429);
            if is_retryable(status.as_u16(), &body) && (retry == Retry::Transient || unsent) {
                if matches!(status.as_u16(), 403 | 429) {
                    self.throttle("request", status.as_u16(), &body).await;
                } else {
                    self.log(&format!("HTTP {status}, retrying: {}", diagnostic(&body)));
                }
                if attempt >= self.retry.max_retries {
                    return Err(if status.as_u16() == 429 || status.as_u16() == 403 {
                        CoreError::RateLimited(diagnostic(&body))
                    } else {
                        api_error(status.as_u16(), &body)
                    });
                }
                tokio::time::sleep(self.retry.delay(attempt, retry_after)).await;
                attempt += 1;
                continue;
            }
            if retry == Retry::Mail && status.is_server_error() {
                self.log(&format!(
                    "sending broke off: HTTP {status}: {}",
                    diagnostic(&body)
                ));
                return Err(maybe_sent());
            }
            return Err(match status {
                StatusCode::UNAUTHORIZED => CoreError::Auth(error_message(&body)),
                StatusCode::NOT_FOUND => CoreError::NotFound(error_message(&body)),
                _ => api_error(status.as_u16(), &body),
            });
        }
    }
}

/// An email address as one URL path segment (`+` and `@` are fine, but
/// anything else odd is escaped).
fn path_segment(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'@' | b'.' | b'-' | b'_' | b'+' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn thread_message(thread_id: Option<&str>) -> serde_json::Value {
    match thread_id {
        Some(thread) => serde_json::json!({ "threadId": thread }),
        None => serde_json::json!({}),
    }
}

/// Where a resumable upload stands.
enum UploadStatus {
    Done(ImportedRef),
    /// The bytes Gmail has so far.
    Has(usize),
}

/// Whether a resumable upload's address is Google's: the client's own
/// server (a stand-in, in tests) or an `https` address under
/// `googleapis.com`.
fn upload_address_allowed(base: &str, session: &str) -> bool {
    let (Ok(base), Ok(session)) = (url::Url::parse(base), url::Url::parse(session)) else {
        return false;
    };
    session.origin() == base.origin()
        || (session.scheme() == "https"
            && session
                .host_str()
                .is_some_and(|h| h == "googleapis.com" || h.ends_with(".googleapis.com")))
}

/// What an answer looks like, for the log: its size, and its content
/// type, encoding and JSON field names from fixed lists. Anything else is
/// "other" or only counted, since an answer that isn't Gmail's (a proxy's)
/// could carry text from the request in any of them.
fn answer_shape(kind: Option<&str>, encoding: Option<&str>, body: &[u8]) -> String {
    const KINDS: &[&str] = &["application/json", "text/html", "text/plain"];
    const ENCODINGS: &[&str] = &["gzip", "br", "deflate", "identity"];
    const FIELDS: &[&str] = &["id", "threadId", "labelIds", "error", "kind"];
    let known = |value: Option<&str>, list: &[&'static str]| match value {
        None => "none",
        Some(v) => {
            let v = v
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            list.iter().find(|k| **k == v).copied().unwrap_or("other")
        }
    };
    let fields = match serde_json::from_slice::<serde_json::Value>(body) {
        Ok(serde_json::Value::Object(map)) => {
            let named: Vec<&str> = FIELDS
                .iter()
                .copied()
                .filter(|f| map.contains_key(*f))
                .collect();
            let others = map.len() - named.len();
            format!("JSON fields [{}] and {others} other", named.join(", "))
        }
        Ok(_) => "JSON, not an object".into(),
        Err(_) => "not JSON".into(),
    };
    format!(
        "{} bytes, type {}, encoding {}, {fields}",
        body.len(),
        known(kind, KINDS),
        known(encoding, ENCODINGS)
    )
}

/// What one piece of a resumable upload got.
enum Piece {
    Done(ImportedRef),
    /// The bytes Gmail has so far.
    Has(usize),
    /// The sign-in was refused: Gmail's message.
    SignIn(String),
    /// No clear answer: ask Gmail how much it has (after `Retry-After`).
    Unclear(Option<Duration>),
}

fn retry_after(response: &Response) -> Option<Duration> {
    response
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok())
        .map(Duration::from_secs)
}

/// The bytes a resumable upload's `308` says Gmail has: none without a
/// `Range` header, else `bytes=0-N` with N inside the upload. Anything else
/// is a failure to reach Gmail properly, never a count to trust.
fn received(response: &Response, total: usize) -> Result<usize> {
    let Some(range) = response.headers().get("range") else {
        return Ok(0);
    };
    let last = range
        .to_str()
        .ok()
        .and_then(|r| r.strip_prefix("bytes=0-"))
        .and_then(|n| n.trim().parse::<usize>().ok())
        .filter(|&n| n < total);
    match last {
        Some(n) => Ok(n + 1),
        None => Err(CoreError::Network(
            "Gmail answered the upload with an unexpected range".into(),
        )),
    }
}

/// How long connecting to Google may take, encryption included. Its own
/// limit, so a connection that never opened isn't taken for a request that
/// ran out of time after Google had it (`Retry::Mail`).
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// Which failures a request may be sent again after.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Retry {
    /// Reads and idempotent changes: any transient failure.
    Transient,
    /// Making something new: only failures where Google certainly didn't act.
    OnlyUnsent,
    /// Sending mail: as `OnlyUnsent`, and a failure where Google may have
    /// acted says so (`CoreError::MaybeSent`).
    Mail,
}

/// Sending broke off once Google may have had the email.
fn maybe_sent() -> CoreError {
    CoreError::MaybeSent(
        "Gmail didn't confirm that the email was sent, so it may have gone. Look in Sent before \
         sending it again."
            .into(),
    )
}

/// 429 and 5xx are retryable, and so are 403s whose reason is a rate limit
/// (Gmail reports per-user limits as 403 rateLimitExceeded).
fn is_retryable(status: u16, body: &str) -> bool {
    match status {
        429 | 500 | 502 | 503 | 504 => true,
        403 => serde_json::from_str::<ErrorEnvelope>(body).is_ok_and(|e| {
            e.error
                .errors
                .iter()
                .any(|i| i.reason == "rateLimitExceeded" || i.reason == "userRateLimitExceeded")
        }),
        _ => false,
    }
}

/// Google's documented error reason codes (Gmail, People and Calendar
/// share them). Only these are written out: plain words that aren't one
/// of them could still carry anything (code review R5-06).
const KNOWN_REASONS: &[&str] = &[
    "accessNotConfigured",
    "authError",
    "backendError",
    "badRequest",
    "conflict",
    "dailyLimitExceeded",
    "deleted",
    "domainPolicy",
    "duplicate",
    "failedPrecondition",
    "forbidden",
    "insufficientPermissions",
    "internalError",
    "invalid",
    "invalidArgument",
    "invalidParameter",
    "invalidQuery",
    "limitExceeded",
    "notFound",
    "parseError",
    "quotaExceeded",
    "rateLimitExceeded",
    "required",
    "serviceUnavailable",
    "unauthorized",
    "userRateLimitExceeded",
];

/// Google's reason codes ("rateLimitExceeded", "backendError"): the known
/// ones as they are, anything else as "other".
fn reasons(e: &ErrorEnvelope) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    for item in &e.error.errors {
        if item.reason.is_empty() {
            continue;
        }
        let reason = KNOWN_REASONS
            .iter()
            .find(|k| **k == item.reason)
            .copied()
            .unwrap_or("other");
        if !out.contains(&reason) {
            out.push(reason);
        }
    }
    out
}

/// The message for a returned 4xx error, which the owner sees and the app
/// checks ("insufficient" permission, an API turned off): Google's message
/// and reason codes. Other bodies are never copied: proxy and captive
/// portal pages can echo request paths and queries into the sync log.
fn error_message(body: &str) -> String {
    match serde_json::from_str::<ErrorEnvelope>(body) {
        Ok(e) => {
            let reasons = reasons(&e);
            if reasons.is_empty() {
                e.error.message
            } else {
                format!("{} [{}]", e.error.message, reasons.join(", "))
            }
        }
        Err(_) => NOT_GMAIL.into(),
    }
}

const NOT_GMAIL: &str = "an answer that wasn't from Gmail";

/// For retry, throttle and rate-limit lines and server errors: Google's
/// reason codes only, never its message. An answer in Google's shape isn't
/// proof it came from Google (a proxy can send one, echoing the request),
/// and these say nothing the codes don't (code review R4-03).
fn diagnostic(body: &str) -> String {
    match serde_json::from_str::<ErrorEnvelope>(body) {
        Ok(e) => match reasons(&e).as_slice() {
            [] => "no reason given".into(),
            reasons => format!("[{}]", reasons.join(", ")),
        },
        Err(_) => NOT_GMAIL.into(),
    }
}

fn api_error(status: u16, body: &str) -> CoreError {
    CoreError::Api {
        status,
        message: if status >= 500 {
            format!("Gmail's servers had a problem: {}", diagnostic(body))
        } else {
            error_message(body)
        },
    }
}

/// A request that didn't get an answer, without its address: request URLs
/// carry Gmail IDs and search words, and this text reaches the sync log.
pub(crate) fn net_error(e: reqwest::Error) -> CoreError {
    CoreError::Network(e.without_url().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answers_shape_names_only_what_is_on_its_lists() {
        assert_eq!(
            answer_shape(
                Some("application/json; charset=UTF-8"),
                None,
                br#"{"id":"m1"}"#
            ),
            "11 bytes, type application/json, encoding none, JSON fields [id] and 0 other"
        );
        let body = br#"{"id":"m1","made-up-secret-key":"made-up-secret-value"}"#;
        let shape = answer_shape(
            Some("application/json; made-up-secret-param=1"),
            Some("made-up-secret-encoding"),
            body,
        );
        assert!(!shape.contains("secret"), "{shape}");
        assert!(
            shape.ends_with("type application/json, encoding other, JSON fields [id] and 1 other"),
            "{shape}"
        );
        assert!(
            answer_shape(Some("made-up/secret"), None, b"made-up secret text")
                .ends_with("type other, encoding none, not JSON")
        );
    }

    #[test]
    fn only_googles_upload_addresses_are_used() {
        let base = "https://gmail.googleapis.com";
        assert!(upload_address_allowed(
            base,
            "https://gmail.googleapis.com/upload/x?upload_id=1"
        ));
        assert!(upload_address_allowed(
            base,
            "https://www.googleapis.com/upload/x"
        ));
        assert!(!upload_address_allowed(
            base,
            "http://www.googleapis.com/upload/x"
        ));
        assert!(!upload_address_allowed(
            base,
            "https://googleapis.com.example/x"
        ));
        assert!(!upload_address_allowed(base, "https://x.example/x"));
        assert!(!upload_address_allowed(base, "not an address"));
        // A stand-in on this computer, in tests.
        assert!(upload_address_allowed(
            "http://127.0.0.1:9000",
            "http://127.0.0.1:9000/session/1"
        ));
        assert!(!upload_address_allowed(
            "http://127.0.0.1:9000",
            "http://127.0.0.1:9001/session/1"
        ));
    }

    /// Proxy pages and malformed JSON can echo request paths and queries.
    /// Neither returned errors nor diagnostic detail may copy those bodies.
    #[test]
    fn error_answers_from_others_are_not_copied() {
        for body in [
            "<html>Blocked: GET /gmail/v1/users/me/messages/msgid123?q=secretword</html>",
            r#"{"message":"msgid123 secretword"}"#,
            r#"{"error":"msgid123 secretword"}"#,
            "",
        ] {
            assert_eq!(error_message(body), NOT_GMAIL);
            assert_eq!(diagnostic(body), NOT_GMAIL);
        }
        let google = r#"{"error":{"code":403,"message":"Insufficient Permission"}}"#;
        assert_eq!(error_message(google), "Insufficient Permission");
        let limited =
            r#"{"error":{"message":"Quota exceeded","errors":[{"reason":"rateLimitExceeded"}]}}"#;
        assert_eq!(error_message(limited), "Quota exceeded [rateLimitExceeded]");
    }

    /// Regression: a request that failed kept its URL in the error text,
    /// so the sync log recorded Gmail message IDs.
    #[tokio::test]
    async fn network_errors_leave_the_address_out() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let url =
            format!("http://127.0.0.1:{port}/gmail/v1/users/me/messages/msgid123?q=secretword");
        let err = reqwest::Client::new().get(&url).send().await.unwrap_err();
        assert!(
            err.to_string().contains("msgid123"),
            "reqwest's own text has it"
        );
        let text = net_error(err).to_string();
        assert!(
            !text.contains("msgid123") && !text.contains("secretword"),
            "{text}"
        );
    }
}
