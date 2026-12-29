//! Turns Gmail API messages into the store's input types.

use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::Engine;

use super::types::{Message, MessagePart, Thread};
use crate::db::store::{IncomingAttachment, IncomingMessage, IncomingThread, StoredBody};
use crate::model::Address;

/// Gmail encodes bodies as base64url, sometimes with and sometimes without padding.
const B64URL: GeneralPurpose = GeneralPurpose::new(
    &alphabet::URL_SAFE,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

pub fn decode_base64url(data: &str) -> Option<Vec<u8>> {
    B64URL.decode(data.trim()).ok()
}

/// base64url with padding, as Gmail's `raw` fields take it.
pub fn encode_base64url(data: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE.encode(data)
}

pub fn header<'a>(part: &'a MessagePart, name: &str) -> Option<&'a str> {
    part.headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str())
}

pub fn thread_to_incoming(thread: &Thread) -> IncomingThread {
    IncomingThread {
        gmail_thread_id: thread.id.clone(),
        messages: thread.messages.iter().map(message_to_incoming).collect(),
    }
}

pub fn message_to_incoming(msg: &Message) -> IncomingMessage {
    let part = msg.payload.as_ref();
    let h = |name: &str| part.and_then(|p| header(p, name)).map(str::to_string);
    IncomingMessage {
        gmail_message_id: msg.id.clone(),
        label_ids: msg.label_ids.clone(),
        internal_date: msg.internal_date.unwrap_or(0) as i64,
        snippet: decode_entities(&msg.snippet),
        subject: h("Subject").unwrap_or_default(),
        from: h("From").and_then(|v| parse_address_list(&v).into_iter().next()),
        to: h("To").map(|v| parse_address_list(&v)).unwrap_or_default(),
        cc: h("Cc").map(|v| parse_address_list(&v)).unwrap_or_default(),
        bcc: h("Bcc").map(|v| parse_address_list(&v)).unwrap_or_default(),
        reply_to: h("Reply-To")
            .map(|v| parse_address_list(&v))
            .unwrap_or_default(),
        rfc822_message_id: h("Message-ID"),
        in_reply_to: h("In-Reply-To"),
        references: h("References"),
        has_attachments: part.is_some_and(has_attachments),
        list: part.map(crate::unsubscribe::ListHeaders::from_part),
    }
}

/// Sync only fetches headers (`format=metadata`), which leave out the
/// message's parts, so a `multipart/mixed` message counts as having
/// attachments (that's how mail clients send files). Once the body is
/// fetched, the real attachment list replaces this guess
/// (`store::set_body`). Full payloads are checked part by part.
fn has_attachments(part: &MessagePart) -> bool {
    part.mime_type.eq_ignore_ascii_case("multipart/mixed") || has_attachment_parts(part)
}

fn has_attachment_parts(part: &MessagePart) -> bool {
    let inline = header(part, "Content-Disposition")
        .is_some_and(|d| d.trim_start().to_ascii_lowercase().starts_with("inline"));
    (!part.filename.is_empty() && !inline) || part.parts.iter().any(has_attachment_parts)
}

/// Gmail snippets arrive HTML-escaped ("&#39;", "&amp;").
fn decode_entities(s: &str) -> String {
    s.replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

/// Parses an address header such as
/// `"Doe, Jane" <jane@x.example>, bob@y.example, Ann <ann@z.example>`.
/// Headers from the Gmail API are already decoded to UTF-8.
pub fn parse_address_list(value: &str) -> Vec<Address> {
    let mut items = Vec::new();
    let mut current = String::new();
    let (mut in_quotes, mut in_angle) = (false, false);
    for c in value.chars() {
        match c {
            '"' if !in_angle => in_quotes = !in_quotes,
            '<' if !in_quotes => in_angle = true,
            '>' if !in_quotes => in_angle = false,
            ',' | ';' if !in_quotes && !in_angle => {
                items.push(std::mem::take(&mut current));
                continue;
            }
            _ => {}
        }
        current.push(c);
    }
    items.push(current);
    items
        .iter()
        .filter_map(|item| parse_address(item))
        .collect()
}

fn parse_address(item: &str) -> Option<Address> {
    let item = item.trim();
    // Drop RFC 5322 group names such as "undisclosed-recipients:".
    let item = match item.split_once(':') {
        Some((group, rest)) if !group.contains('@') && !group.contains('<') => rest.trim(),
        _ => item,
    };
    if let (Some(start), Some(end)) = (item.rfind('<'), item.rfind('>')) {
        if start < end {
            let email = item[start + 1..end].trim().to_string();
            let name = item[..start]
                .trim()
                .trim_matches('"')
                .trim()
                .replace("\\\"", "\"");
            return email.contains('@').then(|| Address {
                name: (!name.is_empty()).then_some(name),
                email,
            });
        }
    }
    let email = item.trim_matches('"').trim();
    email.contains('@').then(|| Address {
        name: None,
        email: email.to_string(),
    })
}

/// Pulls the HTML and plain-text bodies out of a `format=full` payload.
pub fn extract_body(payload: &MessagePart) -> StoredBody {
    let mut html = None;
    let mut text = None;
    walk_bodies(payload, &mut html, &mut text);
    let text = text.or_else(|| html.as_deref().map(html_to_text));
    StoredBody { html, text }
}

fn walk_bodies(part: &MessagePart, html: &mut Option<String>, text: &mut Option<String>) {
    let mime = part.mime_type.to_ascii_lowercase();
    let is_attachment = !part.filename.is_empty();
    if !is_attachment && (mime == "text/html" || mime == "text/plain") {
        let slot = if mime == "text/html" {
            &mut *html
        } else {
            &mut *text
        };
        if slot.is_none() {
            if let Some(bytes) = part
                .body
                .as_ref()
                .and_then(|b| b.data.as_deref())
                .and_then(decode_base64url)
            {
                let charset = header(part, "Content-Type").and_then(charset_of);
                *slot = Some(decode_charset(&bytes, charset.as_deref()));
            }
        }
    }
    for child in &part.parts {
        walk_bodies(child, html, text);
    }
}

/// Where a message's calendar part (a meeting invitation, update,
/// cancellation or answer) is: inline, or an attachment to download.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CalendarPart {
    Inline(String),
    Attachment { attachment_id: String },
}

/// The message's calendar part, read by `mail::invite`. An inline
/// `text/calendar` part (Google and Outlook send one) wins over an
/// attached `.ics` file.
pub fn calendar_part(payload: &MessagePart) -> Option<CalendarPart> {
    inline_calendar(payload)
        .map(CalendarPart::Inline)
        .or_else(|| {
            attached_calendar(payload)
                .map(|attachment_id| CalendarPart::Attachment { attachment_id })
        })
}

/// The emoji, when the message is one of Gmail's reactions
/// (`mail::reaction`): the message itself or one of its parts. Not in a file
/// or an email attached to it, and not when it brings an invitation or files
/// of its own, which the emoji alone would hide.
pub fn reaction(payload: &MessagePart, attachments: &[IncomingAttachment]) -> Option<String> {
    use crate::mail::reaction::{read, MIME_TYPE};
    let part = inline_part(payload, MIME_TYPE, &|part| {
        let attached = header(part, "Content-Disposition").is_some_and(|d| {
            let kind = d.split(';').next().unwrap_or_default();
            kind.trim().eq_ignore_ascii_case("attachment")
        });
        attached
            || !part.filename.is_empty()
            || part.mime_type.eq_ignore_ascii_case("message/rfc822")
    })?;
    // The emoji's own part is listed as a file when it has a Content-ID.
    let brings_files = attachments
        .iter()
        .any(|a| !a.inline && part.part_id.as_ref() != Some(&a.part_id));
    if brings_files || calendar_part(payload).is_some() {
        return None;
    }
    read(&part_text(part)?)
}

fn inline_calendar(part: &MessagePart) -> Option<String> {
    part_text(inline_part(part, "text/calendar", &|_| false)?)
}

/// The first part of a type that came with its text in the payload, leaving
/// out the parts `skip` names and everything in them.
fn inline_part<'a>(
    part: &'a MessagePart,
    mime: &str,
    skip: &dyn Fn(&MessagePart) -> bool,
) -> Option<&'a MessagePart> {
    if skip(part) {
        return None;
    }
    if part.mime_type.eq_ignore_ascii_case(mime) && part_text(part).is_some() {
        return Some(part);
    }
    part.parts.iter().find_map(|p| inline_part(p, mime, skip))
}

fn part_text(part: &MessagePart) -> Option<String> {
    let data = part.body.as_ref()?.data.as_deref()?;
    let bytes = decode_base64url(data)?;
    let charset = header(part, "Content-Type").and_then(charset_of);
    Some(decode_charset(&bytes, charset.as_deref()))
}

fn attached_calendar(part: &MessagePart) -> Option<String> {
    let mime = part.mime_type.to_ascii_lowercase();
    let is_calendar = mime == "text/calendar"
        || mime == "application/ics"
        || part.filename.to_ascii_lowercase().ends_with(".ics");
    if is_calendar {
        if let Some(id) = part.body.as_ref().and_then(|b| b.attachment_id.clone()) {
            return Some(id);
        }
    }
    part.parts.iter().find_map(attached_calendar)
}

/// The attachment parts of a `format=full` payload: every part with a file
/// name, plus unnamed parts with a Content-ID (inline images). A part is
/// `inline` when the HTML body refers to it as `cid:…`; those are shown in
/// the email rather than listed as files.
pub fn extract_attachments(payload: &MessagePart, html: Option<&str>) -> Vec<IncomingAttachment> {
    let html = html.map(str::to_ascii_lowercase).unwrap_or_default();
    let mut out = Vec::new();
    walk_attachments(payload, &html, &mut out);
    out
}

fn walk_attachments(part: &MessagePart, html_lower: &str, out: &mut Vec<IncomingAttachment>) {
    let content_id = header(part, "Content-ID")
        .or_else(|| header(part, "X-Attachment-Id"))
        .map(|v| {
            v.trim()
                .trim_start_matches('<')
                .trim_end_matches('>')
                .trim()
                .to_string()
        })
        .filter(|v| !v.is_empty());
    let mime = part.mime_type.to_ascii_lowercase();
    let is_container = mime.starts_with("multipart/");
    let has_data = part
        .body
        .as_ref()
        .is_some_and(|b| b.attachment_id.is_some() || b.data.is_some());
    let named = !part.filename.is_empty();
    if !is_container && has_data && (named || content_id.is_some()) {
        let referenced = content_id
            .as_deref()
            .is_some_and(|cid| html_lower.contains(&format!("cid:{}", cid.to_ascii_lowercase())));
        if let Some(part_id) = part.part_id.clone() {
            out.push(IncomingAttachment {
                part_id,
                gmail_attachment_id: part.body.as_ref().and_then(|b| b.attachment_id.clone()),
                filename: if named {
                    part.filename.clone()
                } else {
                    content_id.clone().unwrap_or_default()
                },
                mime_type: part.mime_type.clone(),
                size: part.body.as_ref().map_or(0, |b| b.size),
                content_id,
                inline: referenced,
            });
        }
    }
    for child in &part.parts {
        walk_attachments(child, html_lower, out);
    }
}

/// The decoded data of one part, if it came inline in the payload (small
/// parts do; larger ones need `messages.attachments.get`).
pub fn part_data(payload: &MessagePart, part_id: &str) -> Option<Vec<u8>> {
    if payload.part_id.as_deref() == Some(part_id) {
        return payload
            .body
            .as_ref()
            .and_then(|b| b.data.as_deref())
            .and_then(decode_base64url);
    }
    payload.parts.iter().find_map(|p| part_data(p, part_id))
}

/// The Gmail attachment ID a part has in this fetch (they change between
/// fetches).
pub fn part_attachment_id(payload: &MessagePart, part_id: &str) -> Option<String> {
    if payload.part_id.as_deref() == Some(part_id) {
        return payload.body.as_ref().and_then(|b| b.attachment_id.clone());
    }
    payload
        .parts
        .iter()
        .find_map(|p| part_attachment_id(p, part_id))
}

fn charset_of(content_type: &str) -> Option<String> {
    content_type.split(';').skip(1).find_map(|p| {
        let (k, v) = p.split_once('=')?;
        k.trim()
            .eq_ignore_ascii_case("charset")
            .then(|| v.trim().trim_matches('"').to_string())
    })
}

/// A text part's bytes as a string. Gmail often hands a part over already
/// converted to UTF-8 while its header still names the original charset
/// (`iso-8859-1`, say), so decoding by the header alone turns a `×` into
/// `Ã—` and a non-breaking space into `Â `, and Japanese under a
/// `Windows-31J` header into other Japanese characters (#380). Under any
/// header whose charset keeps ASCII as it is (the single-byte ones, and
/// Shift_JIS, EUC-JP, GBK, Big5, EUC-KR and the like), bytes that are
/// valid UTF-8 and not plain ASCII are read as UTF-8 (a byte-order mark
/// dropped, as the header's decoder would): text really in one of those
/// charsets, beyond ASCII, is almost never valid UTF-8. ISO-2022-JP too:
/// it's written in 7-bit bytes, so any byte beyond ASCII means UTF-8.
/// UTF-16 goes by its header, since UTF-16 text without a byte-order mark
/// can be valid UTF-8 too.
fn decode_charset(bytes: &[u8], charset: Option<&str>) -> String {
    let declared = charset
        .and_then(|c| encoding_rs::Encoding::for_label(c.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    let may_be_utf8 = declared.is_ascii_compatible() || declared == encoding_rs::ISO_2022_JP;
    if may_be_utf8 && !bytes.is_ascii() && std::str::from_utf8(bytes).is_ok() {
        return encoding_rs::UTF_8
            .decode_with_bom_removal(bytes)
            .0
            .into_owned();
    }
    declared.decode(bytes).0.into_owned()
}

/// Crude HTML → text for the search index only (never displayed).
pub fn html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let mut in_tag = false;
    let lower = html.to_ascii_lowercase();
    let mut skip_until: Option<&str> = None;
    let mut i = 0;
    let bytes = html.as_bytes();
    while i < bytes.len() {
        if let Some(end) = skip_until {
            match lower[i..].find(end) {
                Some(pos) => {
                    i += pos + end.len();
                    skip_until = None;
                    in_tag = false;
                    continue;
                }
                None => break,
            }
        }
        let c = bytes[i];
        if c == b'<' {
            if lower[i..].starts_with("<style") {
                skip_until = Some("</style>");
            } else if lower[i..].starts_with("<script") {
                skip_until = Some("</script>");
            }
            in_tag = true;
            out.push(' ');
        } else if c == b'>' && in_tag {
            in_tag = false;
        } else if !in_tag {
            // Push the whole UTF-8 character starting here.
            let ch_len = html[i..].chars().next().map_or(1, char::len_utf8);
            out.push_str(&html[i..i + ch_len]);
            i += ch_len;
            continue;
        }
        i += 1;
    }
    decode_entities(&out.replace("&nbsp;", " "))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tricky_address_lists() {
        let list = parse_address_list(
            r#""Doe, Jane" <jane@x.example>, bob@y.example, Ann Lee <ann@z.example>"#,
        );
        assert_eq!(
            list,
            vec![
                Address {
                    name: Some("Doe, Jane".into()),
                    email: "jane@x.example".into()
                },
                Address {
                    name: None,
                    email: "bob@y.example".into()
                },
                Address {
                    name: Some("Ann Lee".into()),
                    email: "ann@z.example".into()
                },
            ]
        );
        assert!(parse_address_list("undisclosed-recipients:;").is_empty());
        assert_eq!(
            parse_address_list("<solo@x.example>")[0].email,
            "solo@x.example"
        );
    }

    #[test]
    fn multipart_mixed_headers_count_as_attachments() {
        let msg = |mime: &str| -> Message {
            serde_json::from_value(serde_json::json!({
                "id": "m", "threadId": "t", "payload": { "mimeType": mime, "headers": [] }
            }))
            .unwrap()
        };
        assert!(message_to_incoming(&msg("multipart/mixed")).has_attachments);
        assert!(!message_to_incoming(&msg("multipart/alternative")).has_attachments);
        assert!(!message_to_incoming(&msg("multipart/related")).has_attachments);
    }

    #[test]
    fn finds_an_inline_calendar_part() {
        let ics = encode_base64url(b"BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n");
        let payload: MessagePart = serde_json::from_value(serde_json::json!({
            "mimeType": "multipart/mixed",
            "parts": [
                { "mimeType": "multipart/alternative", "parts": [
                    { "mimeType": "text/plain", "body": { "data": encode_base64url(b"hi") } },
                    { "mimeType": "text/calendar",
                      "headers": [{ "name": "Content-Type", "value": "text/calendar; charset=\"UTF-8\"; method=REQUEST" }],
                      "body": { "data": ics } }
                ]},
                { "mimeType": "application/ics", "filename": "invite.ics",
                  "body": { "attachmentId": "A1", "size": 900 } }
            ]
        }))
        .unwrap();
        assert_eq!(
            calendar_part(&payload),
            Some(CalendarPart::Inline(
                "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n".into()
            ))
        );
        // Only an attached .ics: download it.
        let attached: MessagePart = serde_json::from_value(serde_json::json!({
            "mimeType": "multipart/mixed",
            "parts": [
                { "mimeType": "text/plain", "body": { "data": encode_base64url(b"hi") } },
                { "mimeType": "application/octet-stream", "filename": "Meeting.ICS",
                  "body": { "attachmentId": "A2", "size": 900 } }
            ]
        }))
        .unwrap();
        assert_eq!(
            calendar_part(&attached),
            Some(CalendarPart::Attachment {
                attachment_id: "A2".into()
            })
        );
        let plain: MessagePart =
            serde_json::from_value(serde_json::json!({ "mimeType": "text/plain" })).unwrap();
        assert_eq!(calendar_part(&plain), None);
    }

    #[test]
    fn decodes_base64url_with_or_without_padding() {
        assert_eq!(decode_base64url("aGk").unwrap(), b"hi");
        assert_eq!(decode_base64url("aGk=").unwrap(), b"hi");
        assert_eq!(decode_base64url("Pz8-").unwrap(), b"??>");
    }

    #[test]
    fn html_to_text_drops_tags_styles_and_scripts() {
        let t =
            html_to_text("<style>p{}</style><p>Hello&nbsp;<b>wörld</b></p><script>x()</script>!");
        assert_eq!(t, "Hello wörld !");
    }

    #[test]
    fn decodes_latin1_bodies() {
        assert_eq!(
            decode_charset(&[0x63, 0x61, 0x66, 0xe9], Some("iso-8859-1")),
            "café"
        );
        assert_eq!(
            charset_of("text/plain; charset=\"ISO-8859-1\"").unwrap(),
            "ISO-8859-1"
        );
    }

    /// Gmail can send a part already in UTF-8 under its original
    /// `iso-8859-1` header: it's read as UTF-8, not decoded twice.
    #[test]
    fn utf8_bytes_under_a_latin1_header_stay_utf8() {
        let utf8 = "Pen\u{a0}× 1".as_bytes();
        assert_eq!(decode_charset(utf8, Some("iso-8859-1")), "Pen\u{a0}× 1");
        assert_eq!(decode_charset(utf8, Some("windows-1252")), "Pen\u{a0}× 1");
        // Real Latin-1 bytes for the same text still decode by the header.
        assert_eq!(
            decode_charset(
                &[b'P', b'e', b'n', 0xa0, 0xd7, b' ', b'1'],
                Some("iso-8859-1")
            ),
            "Pen\u{a0}× 1"
        );
    }

    /// A byte-order mark is dropped on every path, so an inline invitation
    /// still starts with `BEGIN:VCALENDAR`.
    #[test]
    fn a_utf8_byte_order_mark_is_dropped() {
        let mut bytes = vec![0xef, 0xbb, 0xbf];
        bytes.extend_from_slice("BEGIN:VCALENDAR\r\nSUMMARY:Café".as_bytes());
        for header in [Some("iso-8859-1"), Some("utf-8"), None] {
            assert_eq!(
                decode_charset(&bytes, header),
                "BEGIN:VCALENDAR\r\nSUMMARY:Café",
                "{header:?}"
            );
        }
    }

    /// Gmail can send Japanese, Chinese or Korean already in UTF-8 under
    /// the original multi-byte header (#380): read as UTF-8. Text really
    /// in that charset still decodes by the header. Made-up text.
    #[test]
    fn utf8_bytes_under_a_multibyte_header_stay_utf8() {
        for (text, labels) in [
            (
                "会議は木曜 3 時から",
                &["windows-31j", "shift_jis", "euc-jp"][..],
            ),
            ("会议在周四下午", &["gbk", "gb2312", "gb18030"][..]),
            ("會議在週四下午", &["big5"][..]),
            ("회의는 목요일 오후", &["euc-kr", "windows-949"][..]),
        ] {
            for label in labels {
                assert_eq!(
                    decode_charset(text.as_bytes(), Some(label)),
                    text,
                    "{label}"
                );
                let encoding = encoding_rs::Encoding::for_label(label.as_bytes()).unwrap();
                let (real, _, unmappable) = encoding.encode(text);
                assert!(!unmappable, "{label}");
                assert_eq!(decode_charset(&real, Some(label)), text, "{label} bytes");
            }
        }
        // ISO-2022-JP is 7-bit: UTF-8 bytes under its header are read as
        // UTF-8, and its own escape sequences still decode.
        let text = "会議は木曜";
        assert_eq!(decode_charset(text.as_bytes(), Some("iso-2022-jp")), text);
        let (real, _, _) = encoding_rs::ISO_2022_JP.encode(text);
        assert!(real.is_ascii());
        assert_eq!(decode_charset(&real, Some("iso-2022-jp")), text);
    }

    /// Only an ASCII-keeping header gives way to valid UTF-8: UTF-16 without
    /// a byte-order mark can be valid UTF-8 too, and still decodes as UTF-16.
    #[test]
    fn utf16_without_a_byte_order_mark_goes_by_its_header() {
        let bytes: Vec<u8> = "계 1".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert!(std::str::from_utf8(&bytes).is_ok());
        assert_eq!(decode_charset(&bytes, Some("utf-16le")), "계 1");
    }
}
