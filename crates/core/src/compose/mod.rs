//! Compose (Milestone 4): sending mail, choosing From, address
//! suggestions, and what a reply or forward needs from the original.
//!
//! Every send goes through the From account's own Gmail client, or, for
//! an address set up with its own mail server, through that server with
//! the copy put in the account's Sent (`crate::smtp`). A reply only joins
//! the original's thread when it's sent from the same account (threads
//! never merge across accounts).

pub mod again;
mod bccd;
pub mod contacts;
pub mod embedded;
pub mod identities;
pub mod kept;
pub mod mime;
pub mod outside;
pub mod react;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::auth::tokens::SecretStore;
use crate::db::now_millis;
use crate::db::{accounts, store, Db};
use crate::error::{CoreError, Result};
use crate::gmail::types::DraftRef;
use crate::gmail::{parse, GmailClient};
use crate::model::{AccountId, Address, Attachment, AttachmentId, DraftId, MessageId, ThreadId};
use crate::smtp;
use crate::sync::fetch_body;
use crate::unsubscribe::ListHeaders;

/// A message the user wants sent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingMessage {
    /// The account it's sent with; `from` must be one of its identities.
    pub account_id: AccountId,
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    /// Plain-text body.
    pub text: String,
    /// Formatted body, if written with formatting.
    pub html: Option<String>,
    /// Files to attach.
    pub attachments: Vec<OutgoingAttachment>,
    /// The saved draft this is (deleted once sent).
    pub draft: Option<DraftId>,
    /// Attachments of the original carried along (forwards), by ID.
    pub forwarded: Vec<AttachmentId>,
    /// Images embedded in the quoted original (`cid:`), sent along so the
    /// quote shows them.
    pub inline_images: Vec<AttachmentId>,
    /// The message this replies to or forwards, for threading.
    pub replying_to: Option<MessageId>,
}

/// A file attached to a message being sent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    pub filename: String,
    pub mime_type: String,
    /// The file's bytes, base64 (standard alphabet).
    pub data: String,
}

/// Files ready to attach: (name, MIME type, bytes); for inline images
/// the first item is the Content-ID.
pub type Files = Vec<(String, String, Vec<u8>)>;

/// Parts of received mail a message carries along, already fetched: a
/// forward's attachments and the quote's embedded images.
#[derive(Debug, Clone, Default)]
pub struct Carried {
    pub forwarded: Files,
    pub inline: Files,
}

/// Fetches what a message carries from received mail, each part with its
/// own account's client, through the attachment cache.
pub async fn carried_parts(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    msg: &OutgoingMessage,
    cache: &crate::sealed::Sealed,
) -> Result<Carried> {
    let mut out = Carried::default();
    for (ids, inline) in [(&msg.forwarded, false), (&msg.inline_images, true)] {
        for &id in ids {
            let a = store::attachment_ref(&db.conn(), id)?;
            let gmail = gmail_for(a.account)?;
            let bytes = crate::attachments::download(db, &gmail, &a, cache).await?;
            if inline {
                if let Some(cid) = a.content_id {
                    out.inline.push((cid, a.mime_type, bytes));
                }
            } else {
                out.forwarded.push((a.filename, a.mime_type, bytes));
            }
        }
    }
    Ok(out)
}

/// Gmail's limit for attachments on one message.
pub const MAX_ATTACHMENTS_BYTES: usize = 25 * 1024 * 1024;

fn decode_attachments(list: &[OutgoingAttachment]) -> Result<Vec<(String, String, Vec<u8>)>> {
    use base64::Engine;
    let mut out = Vec::with_capacity(list.len());
    let mut total = 0usize;
    for a in list {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(a.data.trim())
            .map_err(|_| CoreError::Invalid(format!("“{}” couldn't be read.", a.filename)))?;
        total += bytes.len();
        let mime_type = if a.mime_type.contains('/') {
            a.mime_type.clone()
        } else {
            "application/octet-stream".into()
        };
        out.push((a.filename.clone(), mime_type, bytes));
    }
    if total > MAX_ATTACHMENTS_BYTES {
        return Err(CoreError::Invalid(
            "Attachments are over Gmail's 25 MB limit.".into(),
        ));
    }
    Ok(out)
}

/// What compose needs from a message to reply to or forward it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReplySource {
    pub message_id: MessageId,
    pub account_id: AccountId,
    pub thread_id: ThreadId,
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    /// Where the sender asked replies to go (empty: to From).
    pub reply_to: Vec<Address>,
    pub subject: String,
    /// Unix milliseconds.
    pub date: i64,
    /// The body as plain text, for quoting.
    pub text: String,
    /// The body's HTML, cleaned for quoting in mail sent from here: no
    /// scripts, styles sheets, forms or event handlers (`ammonia`'s
    /// defaults). `None` for plain-text mail.
    pub html: Option<String>,
    /// The original's files (a forward carries them along).
    pub attachments: Vec<Attachment>,
    /// Images embedded in the original (`cid:`), for its quote.
    pub inline_images: Vec<AttachmentId>,
    /// You got it as a Bcc, which Reply all would tell everyone.
    pub bccd: bool,
    /// It's one of Gmail's emoji reactions, which fetching its text can be
    /// the first to show: a reply then answers the email it's on.
    pub reaction: bool,
}

struct Original {
    account: AccountId,
    thread: ThreadId,
    gmail_message_id: String,
    gmail_thread_id: String,
    from: Address,
    to: Vec<Address>,
    cc: Vec<Address>,
    reply_to: Option<Vec<Address>>,
    subject: String,
    date: i64,
    rfc822_message_id: Option<String>,
    references: Option<String>,
    /// What its list headers say; unknown for mail synced before they
    /// were kept.
    list: Option<ListHeaders>,
    /// Gmail's SENT label: your own mail, from an alias since removed too.
    sent: bool,
}

fn original(db: &Db, message: MessageId) -> Result<Original> {
    let conn = db.conn();
    conn.query_row(
        &format!(
            "SELECT m.account_id, m.thread_id, m.gmail_message_id, t.gmail_thread_id,
                m.from_name, m.from_email, m.to_json, m.cc_json, m.reply_to_json,
                m.subject, m.internal_date, m.rfc822_message_id, m.references_header,
                m.list_json, {}
             FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE m.id = ?1",
            crate::db::query::SENT_NOT_DRAFT
        ),
        [message],
        |r| {
            let json = |i: usize| -> rusqlite::Result<Option<String>> { r.get(i) };
            let list = |s: Option<String>| -> Vec<Address> {
                s.and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default()
            };
            Ok(Original {
                account: r.get(0)?,
                thread: r.get(1)?,
                gmail_message_id: r.get(2)?,
                gmail_thread_id: r.get(3)?,
                from: Address {
                    name: r.get(4)?,
                    email: r.get(5)?,
                },
                to: list(json(6)?),
                cc: list(json(7)?),
                reply_to: json(8)?.and_then(|s| serde_json::from_str(&s).ok()),
                subject: r.get(9)?,
                date: r.get(10)?,
                rfc822_message_id: r.get(11)?,
                references: r.get(12)?,
                list: json(13)?.and_then(|s| serde_json::from_str(&s).ok()),
                sent: r.get(14)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| CoreError::NotFound(format!("message {}", message.0)))
}

/// The Bcc of an email you sent, for its Details and Send again: from the
/// cache, or, for one synced before sync asked for Bcc, from Gmail, then
/// kept. Gmail keeps Bcc only on your own sent copy, so another email
/// has none and Gmail isn't asked.
pub async fn message_bcc(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<Vec<Address>> {
    // Bound first: never hold the lock in an `if`/`match` header.
    let cached = {
        let conn = db.conn();
        conn.query_row(
            &format!(
                "SELECT m.account_id, m.gmail_message_id, m.bcc_json, {}
                 FROM messages m WHERE m.id = ?1",
                crate::db::query::SENT_NOT_DRAFT
            ),
            [message],
            |r| {
                Ok((
                    r.get::<_, AccountId>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()?
    };
    let (account, gmail_id, json, sent) =
        cached.ok_or_else(|| CoreError::NotFound(format!("message {}", message.0)))?;
    if let Some(json) = json {
        return Ok(serde_json::from_str(&json).unwrap_or_default());
    }
    if !sent {
        return Ok(Vec::new());
    }
    let meta = gmail.message_headers(&gmail_id, &["Bcc"]).await?;
    // No headers at all says nothing about Bcc: kept unknown, so it's
    // asked again next time, rather than saved as none (review).
    let payload = meta
        .payload
        .ok_or_else(|| CoreError::Other("Gmail sent no headers for the email".into()))?;
    let bcc = parse::header(&payload, "Bcc")
        .map(parse::parse_address_list)
        .unwrap_or_default();
    // While Gmail was asked, a sync may have replaced the row (SQLite can
    // reuse its ID), so only the same email is updated, and only while
    // nothing filled it in meanwhile.
    db.conn().execute(
        "UPDATE messages SET bcc_json = ?4
         WHERE id = ?1 AND account_id = ?2 AND gmail_message_id = ?3 AND bcc_json IS NULL",
        params![message, account, gmail_id, serde_json::to_string(&bcc)?],
    )?;
    Ok(bcc)
}

/// A body as plain text: its own text part, else its HTML as text.
fn body_text(body: crate::db::store::StoredBody) -> String {
    body.text
        .or_else(|| body.html.as_deref().map(parse::html_to_text))
        .unwrap_or_default()
}

/// An email's text, as a reply would quote it (Translate in its menu).
/// The body the reader shows (`open_body`): Gmail is asked only when it
/// isn't cached, or is marked to be fetched again; unlike `reply_source`,
/// nothing else is fetched, so a cached email works offline.
pub async fn message_text(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<String> {
    Ok(body_text(crate::sync::open_body(db, gmail, message).await?))
}

/// An email's Reply-To, asked of Gmail and remembered if it was synced
/// before the app read it.
async fn known_reply_to(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<Vec<Address>> {
    let o = original(db, message)?;
    if let Some(list) = o.reply_to {
        return Ok(list);
    }
    let meta = gmail.message_metadata(&o.gmail_message_id).await?;
    let list = parse::message_to_incoming(&meta).reply_to;
    // Only the same email: a sync may have given its ID to another one.
    db.conn().execute(
        "UPDATE messages SET reply_to_json = ?4
         WHERE id = ?1 AND account_id = ?2 AND gmail_message_id = ?3",
        params![
            message,
            o.account,
            o.gmail_message_id,
            serde_json::to_string(&list)?
        ],
    )?;
    Ok(list)
}

/// Gathers what a reply or forward needs: the original's people, subject,
/// date and text. Messages synced before the app read Reply-To have it
/// fetched now (and remembered); the body is fetched if it isn't cached.
pub async fn reply_source(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<ReplySource> {
    let reply_to = known_reply_to(db, gmail, message).await?;
    let o = original(db, message)?;
    let body = fetch_body(db, gmail, message).await?;
    let html = body.html.as_deref().map(quote_clean);
    let text = body_text(body);
    // One lock, bound first: two `db.conn()` in one expression deadlock.
    let (attachments, inline_images, identities, mains, reaction) = {
        let conn = db.conn();
        let files = store::attachments_for(&conn, message)?;
        let inline: Vec<AttachmentId> = store::inline_parts(&conn, message)?
            .into_iter()
            .filter(|a| a.content_id.is_some())
            .map(|a| a.id)
            .collect();
        let mains: Vec<String> = accounts::list(&conn)?
            .into_iter()
            .map(|a| a.email)
            .collect();
        (
            files,
            inline,
            identities::list(&conn)?,
            mains,
            store::is_reaction(&conn, message)?,
        )
    };
    let bccd = !o.sent
        && bccd::was_bccd(
            o.account,
            &identities,
            &mains,
            &o.from,
            &[&o.to, &o.cc],
            o.list.as_ref(),
        );
    Ok(ReplySource {
        message_id: message,
        account_id: o.account,
        thread_id: o.thread,
        from: o.from,
        to: o.to,
        cc: o.cc,
        reply_to,
        subject: o.subject,
        date: o.date,
        text,
        html,
        attachments,
        inline_images,
        bccd,
        reaction,
    })
}

/// Checks a message before sending; the error says what to fix.
pub fn validate(db: &Db, msg: &OutgoingMessage) -> Result<()> {
    let invalid = |m: String| Err(CoreError::Invalid(m));
    if msg.to.is_empty() && msg.cc.is_empty() && msg.bcc.is_empty() {
        return invalid("Add at least one recipient.".into());
    }
    if let Some(bad) = msg
        .to
        .iter()
        .chain(&msg.cc)
        .chain(&msg.bcc)
        .find(|a| !mime::valid_email(&a.email))
    {
        return invalid(format!("“{}” isn't a valid email address.", bad.email));
    }
    if !identities::owns(&db.conn(), msg.account_id, &msg.from.email)? {
        return invalid(format!(
            "{} isn't an address this account can send from.",
            msg.from.email
        ));
    }
    Ok(())
}

/// Sends a message with its account's Gmail client and caches the thread
/// it lands in, so it shows at once. Returns that thread (`None` if Gmail
/// couldn't be asked for it straight after; sync brings it in later).
/// `secrets` holds the passwords of addresses with their own server.
pub async fn send(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    msg: &OutgoingMessage,
) -> Result<Option<ThreadId>> {
    send_with_files(db, gmail, secrets, msg, &Carried::default()).await
}

/// [`send`], with carried parts already fetched ([`carried_parts`]).
pub async fn send_with_files(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    msg: &OutgoingMessage,
    carried: &Carried,
) -> Result<Option<ThreadId>> {
    let sent = send_out(db, gmail, secrets, msg, carried, None).await;
    if let (Err(CoreError::MaybeSent(note)), Some(draft)) = (&sent, msg.draft) {
        // The failure itself is what the person must hear about.
        let _ = note_maybe_sent(&db.conn(), draft, note);
    }
    sent
}

/// Marks a saved draft as one that may already have been sent, with what to
/// say above it when it's opened again. It goes with the draft: sent for
/// certain, or discarded.
pub fn note_maybe_sent(conn: &Connection, draft: DraftId, note: &str) -> Result<()> {
    conn.execute(
        "UPDATE drafts SET maybe_sent = ?2 WHERE id = ?1",
        params![draft, note],
    )?;
    Ok(())
}

/// [`send_with_files`], or with `reaction` one of Gmail's reactions
/// ([`react::react`]).
async fn send_out(
    db: &Db,
    gmail: &GmailClient,
    secrets: &dyn SecretStore,
    msg: &OutgoingMessage,
    carried: &Carried,
    reaction: Option<&str>,
) -> Result<Option<ThreadId>> {
    validate(db, msg)?;
    // Looked up once: the Reply-To written and the way the email goes come
    // from the same settings, even if they change meanwhile.
    let own_server = smtp::find(&db.conn(), msg.account_id, &msg.from.email)?;
    let (raw, thread) = prepare(
        db,
        msg,
        &msg.to,
        &msg.cc,
        &msg.bcc,
        carried,
        own_server.as_ref(),
        reaction,
    )?;
    let sent = match own_server {
        Some(server) => {
            send_through(&server, secrets, msg, &raw).await?;
            // Gone. The copy in Sent can't fail the send; one Gmail
            // couldn't take now is kept and tried again after each sync.
            smtp::sent_copy::copy_or_keep(db, gmail, msg.account_id, &raw, thread.as_deref()).await
        }
        None => Some(gmail.send_message(&raw, thread.as_deref()).await?),
    };
    // The mail is gone: from here nothing may report a failure (that
    // invited sending it again). Failing to cache it only delays it until
    // sync.
    let Some(sent) = sent else {
        return Ok(None);
    };
    let Ok(Some(t)) = gmail.thread_metadata(&sent.thread_id).await else {
        return Ok(None);
    };
    // One lock, so a reaction is never read as an ordinary email before its
    // emoji is on it.
    let mut conn = db.conn();
    let cached = store::upsert_thread(&mut conn, msg.account_id, &parse::thread_to_incoming(&t));
    if let (Some(emoji), Ok(_)) = (reaction, &cached) {
        // Reading its body would find the same emoji later.
        let marked = conn.execute(
            "UPDATE messages SET reaction = ?3 WHERE account_id = ?1 AND gmail_message_id = ?2",
            params![msg.account_id, sent.id, emoji],
        );
        if !matches!(marked, Ok(1)) {
            return Ok(None);
        }
    }
    Ok(cached.ok())
}

/// Hands the message to the address's own server: every recipient in the
/// envelope, and the message without its Bcc header.
async fn send_through(
    server: &smtp::SmtpIdentity,
    secrets: &dyn SecretStore,
    msg: &OutgoingMessage,
    raw: &[u8],
) -> Result<()> {
    let password = smtp::password(secrets, server)?;
    let recipients = msg.to.iter().chain(&msg.cc).chain(&msg.bcc);
    let envelope = smtp::envelope(&msg.from.email, recipients.map(|a| a.email.as_str()))?;
    smtp::send(
        &smtp::Server {
            host: &server.host,
            port: server.port,
            security: server.security,
            username: &server.username,
            password: &password,
        },
        &envelope,
        &smtp::without_bcc(raw),
    )
    .await
}

/// The RFC 5322 message, and the Gmail thread it joins: a reply joins the
/// original's thread only when sent from the same account (threads never
/// merge across accounts).
#[allow(clippy::too_many_arguments)]
fn prepare(
    db: &Db,
    msg: &OutgoingMessage,
    to: &[Address],
    cc: &[Address],
    bcc: &[Address],
    carried: &Carried,
    own_server: Option<&smtp::SmtpIdentity>,
    reaction: Option<&str>,
) -> Result<(Vec<u8>, Option<String>)> {
    let mut files = decode_attachments(&msg.attachments)?;
    files.extend(carried.forwarded.iter().cloned());
    // Images placed in the body go as inline parts, beside the quote's.
    let (html, mut inline) = match msg.html.as_deref() {
        Some(html) => {
            let (html, parts) = embedded::to_parts(html)?;
            (Some(html), parts)
        }
        None => (None, Vec::new()),
    };
    inline.extend(carried.inline.iter().cloned());
    let total: usize = files.iter().chain(&inline).map(|f| f.2.len()).sum();
    if total > MAX_ATTACHMENTS_BYTES {
        return Err(CoreError::Invalid(
            "Attachments are over Gmail's 25 MB limit.".into(),
        ));
    }
    let original = msg.replying_to.map(|m| original(db, m)).transpose()?;
    let (in_reply_to, references) = match &original {
        Some(o) => {
            let mut refs = o
                .references
                .as_deref()
                .map(mime::message_ids)
                .unwrap_or_default();
            if let Some(id) = &o.rfc822_message_id {
                if !refs.contains(id) {
                    refs.push(id.clone());
                }
            }
            (o.rfc822_message_id.clone(), refs)
        }
        None => (None, Vec::new()),
    };
    let thread = original
        .as_ref()
        .filter(|o| o.account == msg.account_id)
        .map(|o| o.gmail_thread_id.clone());
    // An address with its own server sets its Reply-To itself (Gmail adds
    // its aliases' own when it sends).
    let reply_to = own_server
        .and_then(|s| s.reply_to.clone())
        .map(|email| Address { name: None, email });
    let raw = mime::build(&mime::MimeMessage {
        from: msg.from.clone(),
        reply_to,
        to: to.to_vec(),
        cc: cc.to_vec(),
        bcc: bcc.to_vec(),
        subject: msg.subject.clone(),
        text: msg.text.clone(),
        html,
        attachments: files,
        inline,
        in_reply_to,
        references,
        reaction: reaction.map(str::to_string),
    })?;
    Ok((raw, thread))
}

/// Saves a message being written as a Gmail draft, so it survives quitting
/// and shows in Gmail's Drafts. The first save creates it; later saves
/// replace it. If From moved to another account, the draft moves too: the
/// old account's copy is deleted and the new account gets its own. If the
/// draft is gone from Gmail (deleted or sent somewhere else), the message
/// is saved as a new draft under the same local ID.
/// Returns the local draft ID (Gmail's draft IDs stay in Rust) and whether
/// caching it also brought other mail in ([`SavedDraft`]).
pub async fn save_draft(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    existing: Option<DraftId>,
    msg: &OutgoingMessage,
) -> Result<SavedDraft> {
    save_draft_with_files(db, gmail_for, existing, msg, &Carried::default()).await
}

/// [`save_draft`], with carried parts already fetched.
pub async fn save_draft_with_files(
    db: &Db,
    gmail_for: impl Fn(AccountId) -> Result<GmailClient>,
    existing: Option<DraftId>,
    msg: &OutgoingMessage,
    carried: &Carried,
) -> Result<SavedDraft> {
    if !identities::owns(&db.conn(), msg.account_id, &msg.from.email)? {
        return Err(CoreError::Invalid(format!(
            "{} isn't an address this account can send from.",
            msg.from.email
        )));
    }
    // Half-typed recipients are left out of the saved copy (they can't go
    // into a header safely); the draft on screen keeps them.
    let keep = |list: &[Address]| -> Vec<Address> {
        list.iter()
            .filter(|a| mime::valid_email(&a.email))
            .cloned()
            .collect()
    };
    // Bound first: the lock mustn't be held into `prepare`, which takes it.
    let own_server = smtp::find(&db.conn(), msg.account_id, &msg.from.email)?;
    let (raw, thread) = prepare(
        db,
        msg,
        &keep(&msg.to),
        &keep(&msg.cc),
        &keep(&msg.bcc),
        carried,
        own_server.as_ref(),
        None,
    )?;
    let saved = match existing {
        Some(id) => draft_row(&db.conn(), id)?.map(|row| (id, row)),
        None => None,
    };
    let mut moving_from = None;
    // The local draft whose Gmail draft is gone, that draft's Gmail ID and
    // the message it was cached as.
    let mut gone: Option<(DraftId, String, Option<MessageId>)> = None;
    if let Some((id, (account, gmail_id))) = saved {
        if account == msg.account_id {
            let gmail = gmail_for(account)?;
            // Gmail replaces a draft's message on every save; the old one
            // has to leave the cache too, or it showed as a second copy
            // of the draft until the next sync (owner report, 2026-10-25).
            let replaced = cached_message(&db.conn(), id)?;
            match gmail.update_draft(&gmail_id, &raw, thread.as_deref()).await {
                Ok(saved) => {
                    db.conn().execute(
                        "UPDATE drafts SET updated_at = ?2 WHERE id = ?1",
                        params![id, now_millis()],
                    )?;
                    let other_mail_changed = cache_draft(db, &gmail, account, id, &saved).await;
                    if let Some((_, old)) = replaced.filter(|(_, old)| *old != saved.message.id) {
                        store::delete_messages(&mut db.conn(), account, &[old])?;
                    }
                    return Ok(SavedDraft {
                        id,
                        other_mail_changed,
                    });
                }
                // Not found can also be the conversation it replies in, or
                // an upload that expired, so Gmail is asked about the draft
                // itself: a new one beside one still there would be a copy.
                Err(e @ CoreError::NotFound(_)) => {
                    if !matches!(gmail.draft(&gmail_id).await, Ok(None)) {
                        return Err(e);
                    }
                    // Discarded here while this save was on its way: it
                    // mustn't come back.
                    let row = draft_row(&db.conn(), id)?;
                    if row.is_none() {
                        return Err(e);
                    }
                    gone = Some((id, gmail_id, replaced.map(|(message, _)| message)));
                }
                Err(e) => return Err(e),
            }
        } else {
            // From changed account: the draft moves with it (below).
            moving_from = Some(id);
        }
    }
    let gmail = gmail_for(msg.account_id)?;
    let created = gmail.create_draft(&raw, thread.as_deref()).await?;
    let id = {
        let conn = db.conn();
        let kept = match &gone {
            Some((id, old, _)) => {
                let updated = conn.execute(
                    "UPDATE drafts SET gmail_draft_id = ?2, message_id = NULL, updated_at = ?3
                     WHERE id = ?1 AND gmail_draft_id = ?4",
                    params![id, created.id, now_millis(), old],
                )?;
                (updated > 0).then_some(*id)
            }
            None => None,
        };
        match kept {
            Some(id) => id,
            // Also when the gone draft was discarded here meanwhile (the
            // window deletes the draft this answers with), or another save
            // already gave the row a new one: each draft in Gmail keeps a
            // row of its own.
            None => {
                conn.execute(
                    &format!(
                        "INSERT INTO drafts (id, account_id, gmail_draft_id, updated_at)
                         VALUES ({}, ?1, ?2, ?3)",
                        store::NEXT_DRAFT_ID
                    ),
                    params![msg.account_id, created.id, now_millis()],
                )?;
                DraftId(conn.last_insert_rowid())
            }
        }
    };
    let mut other_mail_changed = cache_draft(db, &gmail, msg.account_id, id, &created).await;
    if let Some((_, _, old)) = gone {
        // The gone draft's conversation becomes Gmail's: without the draft,
        // or with the email it was sent as. Best effort, like `cache_draft`.
        if let Some(old) = old {
            let _ = forget_gone_draft(db, &gmail, old).await;
        }
        other_mail_changed = true;
    }
    // The old account's copy goes only once the new one is saved, so a
    // failure on either side never leaves the draft saved nowhere. If it
    // can't go now, it stays in that account's Drafts: a spare copy the
    // owner can delete, rather than none.
    if let Some(old) = moving_from {
        let _ = delete_draft(db, &gmail_for, old).await;
    }
    Ok(SavedDraft {
        id,
        other_mail_changed,
    })
}

/// A saved draft: its local ID, and whether saving it also brought other
/// mail into the cache (see [`cache_draft`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SavedDraft {
    pub id: DraftId,
    /// Emails other than drafts arrived in or left the draft's conversation
    /// (Gmail had them before the next sync did): the window treats the
    /// save as a mail change, not a drafts-only one.
    pub other_mail_changed: bool,
}

/// Brings a just-saved draft's conversation into the cache, so it shows in
/// Drafts (and its conversation) at once rather than after the next sync,
/// and links the draft to its message. Best effort: sync catches up anyway.
///
/// The whole conversation is stored, so mail that changed in Gmail since
/// the last sync comes in with it. Says whether its emails other than
/// drafts changed (one arrived or left).
async fn cache_draft(
    db: &Db,
    gmail: &GmailClient,
    account: AccountId,
    id: DraftId,
    saved: &DraftRef,
) -> bool {
    let Ok(Some(thread)) = gmail.thread_metadata(&saved.message.thread_id).await else {
        return false;
    };
    let mut conn = db.conn();
    let gmail_thread = &saved.message.thread_id;
    let before = store::thread_emails(&conn, account, gmail_thread).unwrap_or_default();
    if store::upsert_thread(&mut conn, account, &parse::thread_to_incoming(&thread)).is_err() {
        return false;
    }
    let _ = conn.execute(
        "UPDATE drafts SET message_id =
           (SELECT id FROM messages WHERE account_id = ?2 AND gmail_message_id = ?3)
         WHERE id = ?1",
        params![id, account, saved.message.id],
    );
    // Unreadable (it can't be, just written): treated as changed, so the
    // window asks again rather than keep something stale.
    store::thread_emails(&conn, account, gmail_thread).map_or(true, |after| after != before)
}

/// The message a draft is cached as, if it's linked: its local ID and
/// Gmail's.
fn cached_message(conn: &rusqlite::Connection, id: DraftId) -> Result<Option<(MessageId, String)>> {
    Ok(conn
        .query_row(
            "SELECT m.id, m.gmail_message_id
             FROM drafts d JOIN messages m ON m.id = d.message_id
             WHERE d.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

fn draft_row(conn: &rusqlite::Connection, id: DraftId) -> Result<Option<(AccountId, String)>> {
    Ok(conn
        .query_row(
            "SELECT account_id, gmail_draft_id FROM drafts WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

/// Deletes a draft from Gmail (with its own account's client) and here,
/// including its cached message, so it leaves its conversation and the
/// Drafts list at once (not at the next sync, which let it be reopened
/// and deleted a second time). Already gone is fine. Returns the account
/// it was in, if it was still known here.
pub async fn delete_draft(
    db: &Db,
    gmail_for: &impl Fn(AccountId) -> Result<GmailClient>,
    id: DraftId,
) -> Result<Option<AccountId>> {
    let row = draft_row(&db.conn(), id)?;
    let Some((account, gmail_id)) = row else {
        return Ok(None);
    };
    gmail_for(account)?.delete_draft(&gmail_id).await?;
    // A save going on may have just given the row a new draft
    // (`save_draft`): that one and its message aren't what was deleted.
    let mut conn = db.conn();
    if draft_row(&conn, id)?.is_none_or(|(_, now)| now != gmail_id) {
        return Ok(Some(account));
    }
    let cached = cached_message(&conn, id)?;
    if let Some((_, message)) = cached {
        store::delete_messages(&mut conn, account, &[message])?;
    }
    conn.execute("DELETE FROM drafts WHERE id = ?1", [id])?;
    Ok(Some(account))
}

/// Drops empty lines from the end of a signature (Gmail signatures often
/// end with several): breaks, spaces and empty paragraphs. As the
/// composer's `trimSignature`.
pub fn trim_signature(html: &str) -> String {
    fn empty_inside(inner: &str) -> bool {
        let rest = inner
            .replace("&nbsp;", "")
            .replace("<br>", "")
            .replace("<br/>", "")
            .replace("<br />", "");
        rest.trim().is_empty()
    }
    let mut s = html.trim().to_string();
    loop {
        let before = s.len();
        s = s.trim_end().to_string();
        let lower = s.to_lowercase();
        if let Some(cut) = ["<br>", "<br/>", "<br />"]
            .iter()
            .find(|br| lower.ends_with(*br))
            .map(|br| s.len() - br.len())
        {
            s.truncate(cut);
        } else if let Some(tag) = ["p", "div"]
            .iter()
            .find(|t| lower.ends_with(&format!("</{t}>")))
        {
            let close = format!("</{tag}>").len();
            let open = lower[..lower.len() - close].rfind(&format!("<{tag}"));
            match open.and_then(|o| lower[o..].find('>').map(|e| (o, o + e + 1))) {
                Some((start, inner)) if empty_inside(&s[inner..s.len() - close]) => {
                    s.truncate(start)
                }
                _ => break,
            }
        }
        if s.len() == before {
            break;
        }
    }
    s
}

/// A message's text and HTML with the From address's signature below a
/// blank line, in Gmail's wrapper, as the composer saves and sends them.
pub fn with_signature(text: &str, html: &str, signature: Option<&str>) -> (String, String) {
    let signature = trim_signature(signature.unwrap_or_default());
    if signature.is_empty() {
        return (text.to_string(), html.to_string());
    }
    (
        format!(
            "{}\n\n{}",
            text.trim_end(),
            parse::html_to_text(&signature).trim()
        ),
        format!("{html}<div><br></div><div class=\"gmail_signature\">{signature}</div>"),
    )
}

/// Cleans an original for quoting in mail we send: scripts, forms,
/// frames and event handlers go, but its look stays: `<style>` blocks,
/// inline styles and table layout attributes, as Gmail keeps when it
/// quotes. (Plain `ammonia::clean` dropped all styling, so quotes looked
/// nothing like the original.)
pub fn quote_clean(html: &str) -> String {
    ammonia::Builder::default()
        // Embedded images stay as `cid:` links; their parts go along.
        .add_url_schemes(&["cid"])
        .rm_clean_content_tags(&["style"])
        .add_tags(&["style", "center", "font"])
        .add_generic_attributes(&[
            "style",
            "class",
            "align",
            "valign",
            "width",
            "height",
            "bgcolor",
            "color",
            "border",
            "cellpadding",
            "cellspacing",
            "face",
            "size",
        ])
        .clean(html)
        .to_string()
}

/// A saved draft opened for editing: what compose needs to resume it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDraft {
    pub draft: DraftId,
    /// The draft message opened: the one asked for, or the same draft's
    /// current copy when Gmail had replaced that one ([`open_draft`]).
    pub message: MessageId,
    pub account_id: AccountId,
    pub thread_id: ThreadId,
    pub from: Address,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    /// The whole body as saved (signature and quote included).
    pub html: String,
    pub text: String,
    /// The message it answers, when it's a reply in its conversation.
    pub replying_to: Option<MessageId>,
    /// Its `In-Reply-To` header, if any: the email its images follow
    /// ([`crate::mail::images::draft_rule`], read in every account).
    pub in_reply_to: Option<String>,
    /// Its attached files, downloaded, ready to go with it again.
    pub files: Vec<OutgoingAttachment>,
    /// It may already have been sent ([`note_maybe_sent`]): what to say.
    pub maybe_sent: Option<String>,
}

/// The local draft ID for a draft message, recording it if it was made
/// elsewhere (Gmail on the web, a phone): Gmail's draft list is asked
/// which draft holds the message.
pub async fn draft_for_message(
    db: &Db,
    gmail: &GmailClient,
    message: MessageId,
) -> Result<DraftId> {
    let (account, gmail_message_id) = store::message_gmail_ref(&db.conn(), message)?;
    let known: Option<DraftId> = db
        .conn()
        .query_row(
            "SELECT id FROM drafts WHERE account_id = ?1 AND message_id = ?2",
            params![account, message],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = known {
        return Ok(id);
    }
    // Every page, until it's found (code review: with Spam and Trash
    // included, it can fall past the first).
    let mut page_token: Option<String> = None;
    let found = loop {
        let list = gmail.list_drafts(page_token.as_deref()).await?;
        if let Some(d) = list
            .drafts
            .into_iter()
            .find(|d| d.message.id == gmail_message_id)
        {
            break d;
        }
        match list.next_page_token {
            Some(next) => page_token = Some(next),
            None => {
                return Err(CoreError::NotFound(
                    "that draft is no longer in Gmail".into(),
                ))
            }
        }
    };
    let conn = db.conn();
    conn.execute(
        &format!(
            "INSERT INTO drafts (id, account_id, gmail_draft_id, message_id, updated_at)
             VALUES ({}, ?1, ?2, ?3, ?4)
             ON CONFLICT (account_id, gmail_draft_id) DO UPDATE SET message_id = excluded.message_id",
            store::NEXT_DRAFT_ID
        ),
        params![account, found.id, message, now_millis()],
    )?;
    Ok(conn.query_row(
        "SELECT id FROM drafts WHERE account_id = ?1 AND gmail_draft_id = ?2",
        params![account, found.id],
        |r| r.get(0),
    )?)
}

/// Opens a draft message for editing: its people, subject and body from
/// Gmail, and the message it replies to (by In-Reply-To) if that's cached.
///
/// Gmail replaces a draft's message on every save (Gmail on the web saves
/// as soon as the draft is opened there), so the cached copy can be one
/// Gmail no longer has until the next sync. Then its conversation is read
/// again, which takes that copy out of the cache and brings the current
/// one, and the same draft's current copy opens instead (`message` in the
/// answer says which). When that draft isn't known here (or is gone), the
/// answer is NotFound and the window shows the refreshed conversation.
pub async fn open_draft(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<OpenedDraft> {
    let missing = match open_cached_draft(db, gmail, message).await {
        Err(CoreError::NotFound(e)) => e,
        opened => return opened,
    };
    // The Gmail draft this copy belongs to, read before the copy leaves
    // (its link goes with it).
    let known: Option<(DraftId, AccountId, String)> = db
        .conn()
        .query_row(
            "SELECT id, account_id, gmail_draft_id FROM drafts WHERE message_id = ?1",
            [message],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    if !forget_gone_draft(db, gmail, message).await? {
        // Gmail still has the message, so something else was missing (an
        // attached file): not a replaced copy, and nothing is dropped.
        return Err(CoreError::Other(format!("not found: {missing}")));
    }
    if let Some((id, account, gmail_draft)) = known {
        if let Some(now) = gmail.draft(&gmail_draft).await? {
            let current: Option<MessageId> = db
                .conn()
                .query_row(
                    "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                    params![account, now.message.id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(current) = current {
                db.conn().execute(
                    "UPDATE drafts SET message_id = ?2 WHERE id = ?1",
                    params![id, current],
                )?;
                // Once only: a second miss is an error, never another round.
                return match open_cached_draft(db, gmail, current).await {
                    Err(CoreError::NotFound(e)) => Err(CoreError::Other(format!("not found: {e}"))),
                    opened => opened,
                };
            }
        }
    }
    Err(CoreError::NotFound(missing))
}

/// Reads a draft message's conversation again when opening the message
/// failed. If Gmail no longer has the message, the cached conversation
/// becomes Gmail's (the copy leaves it; the whole conversation goes if
/// Gmail has none) and the answer is true. If Gmail still has it, nothing
/// changes and the answer is false. Like `cache_draft`, a sync finishing
/// during the request can be overwritten by this older answer until the
/// conversation next changes.
async fn forget_gone_draft(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<bool> {
    let found: Option<(AccountId, String, String)> = db
        .conn()
        .query_row(
            "SELECT m.account_id, m.gmail_message_id, t.gmail_thread_id
             FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?1",
            [message],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    // Already gone from the cache (a sync got there first).
    let Some((account, gmail_message_id, gmail_thread)) = found else {
        return Ok(true);
    };
    // Asked before the lock is taken (never held across an await).
    let thread = gmail.thread_metadata(&gmail_thread).await?;
    let mut conn = db.conn();
    match thread {
        Some(t) if t.messages.iter().any(|m| m.id == gmail_message_id) => return Ok(false),
        Some(t) => {
            store::upsert_thread(&mut conn, account, &parse::thread_to_incoming(&t))?;
        }
        None => store::delete_thread(&conn, account, &gmail_thread)?,
    }
    Ok(true)
}

async fn open_cached_draft(
    db: &Db,
    gmail: &GmailClient,
    message: MessageId,
) -> Result<OpenedDraft> {
    let draft = draft_for_message(db, gmail, message).await?;
    let (account, gmail_message_id) = store::message_gmail_ref(&db.conn(), message)?;
    let thread: ThreadId = db.conn().query_row(
        "SELECT thread_id FROM messages WHERE id = ?1",
        [message],
        |r| r.get(0),
    )?;
    let full = gmail.message_full(&gmail_message_id).await?;
    let payload = full
        .payload
        .ok_or_else(|| CoreError::Other("the draft came back empty".into()))?;
    let h = |name: &str| {
        parse::header(&payload, name)
            .unwrap_or_default()
            .to_string()
    };
    let list = |name: &str| parse::parse_address_list(&h(name));
    let body = parse::extract_body(&payload);
    // Its files come along as plain attachments: the draft's message (and
    // with it these parts) is replaced the first time it's saved again.
    // Images its body shows (`cid:`), of a type the editor shows, go back
    // into the body; every other part comes along as a file, so saving
    // the draft again keeps it.
    let html = body.html.clone().unwrap_or_default();
    let shown = embedded::referenced_ids(&html);
    let mut files = Vec::new();
    let mut inline: Files = Vec::new();
    for part in parse::extract_attachments(&payload, body.html.as_deref()) {
        let to_body = part.content_id.as_deref().filter(|cid| {
            embedded::goes_inline(&part.mime_type)
                && shown.iter().any(|id| embedded::same_content_id(id, cid))
        });
        let bytes = match parse::part_data(&payload, &part.part_id) {
            Some(bytes) => bytes,
            None => match &part.gmail_attachment_id {
                Some(id) => gmail.attachment(&gmail_message_id, id).await?,
                None => continue,
            },
        };
        if let Some(cid) = to_body {
            inline.push((cid.to_string(), part.mime_type, bytes));
            continue;
        }
        use base64::Engine;
        files.push(OutgoingAttachment {
            filename: part.filename,
            mime_type: part.mime_type,
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        });
    }
    let in_reply_to = h("In-Reply-To");
    let replying_to: Option<MessageId> = if in_reply_to.trim().is_empty() {
        None
    } else {
        db.conn()
            .query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND rfc822_message_id = ?2",
                params![account, in_reply_to.trim()],
                |r| r.get(0),
            )
            .optional()?
    };
    let maybe_sent = db.conn().query_row(
        "SELECT maybe_sent FROM drafts WHERE id = ?1",
        [draft],
        |r| r.get(0),
    )?;
    Ok(OpenedDraft {
        draft,
        message,
        account_id: account,
        thread_id: thread,
        from: list("From").into_iter().next().unwrap_or_default(),
        to: list("To"),
        cc: list("Cc"),
        bcc: list("Bcc"),
        subject: h("Subject"),
        html: embedded::from_parts(&html, &inline),
        text: body.text.unwrap_or_default(),
        replying_to,
        in_reply_to: Some(in_reply_to.trim().to_string()).filter(|id| !id.is_empty()),
        files,
        maybe_sent,
    })
}

/// Discards a draft shown in a conversation (wherever it was made): deleted
/// from Gmail and from the cache at once.
pub async fn discard_draft_message(db: &Db, gmail: &GmailClient, message: MessageId) -> Result<()> {
    let found = store::message_gmail_ref(&db.conn(), message);
    let (account, gmail_message_id) = match found {
        Ok(found) => found,
        // Already removed here (deleting its draft takes the message too).
        Err(CoreError::NotFound(_)) => return Ok(()),
        Err(e) => return Err(e),
    };
    match draft_for_message(db, gmail, message).await {
        Ok(draft) => {
            delete_draft(db, &|_| Ok(gmail.clone()), draft).await?;
        }
        // Already gone from Gmail (deleted, or replaced by a later save):
        // only the cached copy is left to remove.
        Err(CoreError::NotFound(_)) => {}
        Err(e) => return Err(e),
    }
    store::delete_messages(&mut db.conn(), account, &[gmail_message_id])
}

#[cfg(test)]
mod tests {
    use super::{trim_signature, with_signature};

    #[test]
    fn signatures_lose_their_empty_tail_lines() {
        assert_eq!(trim_signature("Jordan<br><br> "), "Jordan");
        assert_eq!(
            trim_signature("<div>Jordan</div><div><br></div><p>&nbsp;</p>"),
            "<div>Jordan</div>"
        );
        assert_eq!(
            trim_signature("<div>Jordan <b>W</b></div>"),
            "<div>Jordan <b>W</b></div>"
        );
        assert_eq!(trim_signature("  <br>  "), "");
    }

    #[test]
    fn a_signature_goes_under_a_blank_line_in_gmails_wrapper() {
        let (text, html) = with_signature("Hi Sam", "<p>Hi Sam</p>", Some("<div>Jordan</div><br>"));
        assert_eq!(text, "Hi Sam\n\nJordan");
        assert_eq!(
            html,
            "<p>Hi Sam</p><div><br></div><div class=\"gmail_signature\"><div>Jordan</div></div>"
        );
        assert_eq!(
            with_signature("Hi", "<p>Hi</p>", None),
            ("Hi".to_string(), "<p>Hi</p>".to_string())
        );
    }

    use super::*;

    #[test]
    fn attachments_over_gmails_limit_or_unreadable_are_refused() {
        use base64::Engine;
        let file = |bytes: usize| OutgoingAttachment {
            filename: "a.bin".into(),
            mime_type: "".into(),
            data: base64::engine::general_purpose::STANDARD.encode(vec![0u8; bytes]),
        };
        let ok = decode_attachments(&[file(10)]).unwrap();
        assert_eq!(ok[0].1, "application/octet-stream");
        let big = decode_attachments(&[
            file(MAX_ATTACHMENTS_BYTES / 2 + 1),
            file(MAX_ATTACHMENTS_BYTES / 2),
        ]);
        assert!(matches!(big, Err(CoreError::Invalid(_))));
        let bad = OutgoingAttachment {
            data: "%%%".into(),
            ..file(1)
        };
        assert!(matches!(
            decode_attachments(&[bad]),
            Err(CoreError::Invalid(_))
        ));
    }

    #[test]
    fn quoted_html_keeps_embedded_image_links() {
        let clean = super::quote_clean(r#"<img src="cid:logo@x"><img src="javascript:x()">"#);
        assert!(clean.contains(r#"src="cid:logo@x""#), "{clean}");
        assert!(!clean.contains("javascript"), "{clean}");
    }

    #[test]
    fn quoted_html_keeps_its_look_but_not_scripts() {
        let clean = super::quote_clean(
            r#"<style>.x{color:red}</style><table><tr><td style="color:blue" align="center">k</td></tr></table>"#,
        );
        assert!(
            clean.contains(".x{color:red}") && clean.contains(r#"style="color:blue""#),
            "{clean}"
        );
    }

    #[test]
    fn quoted_html_keeps_formatting_but_not_scripts() {
        let clean = super::quote_clean(
            r#"<table><tr><td><b>Hi</b></td></tr></table><script>x()</script><a href="https://x.example" onclick="y()">l</a>"#,
        );
        assert!(
            clean.contains("<table>") && clean.contains("<b>Hi</b>"),
            "{clean}"
        );
        assert!(
            !clean.contains("script") && !clean.contains("onclick"),
            "{clean}"
        );
    }
}
