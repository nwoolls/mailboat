//! Builds the RFC 5322 message Gmail sends, with `mail-builder` (Stalwart's
//! maintained builder) doing the encoding: RFC 2047 for non-ASCII names and
//! subjects, quoted-printable bodies, line folding.

use mail_builder::headers::address::Address as MimeAddress;
use mail_builder::mime::MimePart;
use mail_builder::MessageBuilder;

use crate::error::{CoreError, Result};
use crate::model::Address;

/// What goes into one outgoing message, already checked.
#[derive(Debug, Clone, Default)]
pub struct MimeMessage {
    pub from: Address,
    /// Where replies go instead of From. Gmail adds it for its own
    /// aliases; an address sent through its own server sets it here.
    pub reply_to: Option<Address>,
    pub to: Vec<Address>,
    pub cc: Vec<Address>,
    pub bcc: Vec<Address>,
    pub subject: String,
    pub text: String,
    /// The formatted version; sent alongside the text as
    /// `multipart/alternative`, so plain-text readers still get the text.
    pub html: Option<String>,
    /// Files: (name, MIME type, bytes).
    pub attachments: Vec<(String, String, Vec<u8>)>,
    /// Images the HTML shows itself as `cid:…`: (Content-ID without
    /// brackets, MIME type, bytes).
    pub inline: Vec<(String, String, Vec<u8>)>,
    /// Message-IDs (with angle brackets) of the message being answered.
    pub in_reply_to: Option<String>,
    /// The whole chain, oldest first, ending with `in_reply_to`.
    pub references: Vec<String>,
    /// This emoji as one of Gmail's reactions, with `text` as what apps
    /// that don't know them show. No `html` or files go with one.
    pub reaction: Option<String>,
}

/// A calendar reply email (RFC 6047): a line of text for people, and the
/// `METHOD:REPLY` calendar part calendars read, as `multipart/alternative`
/// (the shape Apple Mail and Outlook send).
pub fn build_calendar_reply(
    from: &Address,
    to: &Address,
    subject: &str,
    text: &str,
    ics: &str,
) -> Result<Vec<u8>> {
    use mail_builder::headers::content_type::ContentType;
    let calendar = ContentType::new("text/calendar")
        .attribute("method", "REPLY")
        .attribute("charset", "utf-8");
    MessageBuilder::new()
        .from(mime_address(from))
        .to(mime_address(to))
        .subject(one_line(subject))
        .message_id(new_message_id(&from.email))
        .body(MimePart::new(
            "multipart/alternative",
            vec![
                MimePart::new("text/plain", normalize_newlines(text)),
                MimePart::new(calendar, ics.to_string()),
            ],
        ))
        .write_to_vec()
        .map_err(|e| CoreError::Other(format!("could not build the reply: {e}")))
}

/// Serializes the message. Gmail reads Bcc from the raw message for
/// delivery and strips it before anyone else sees it.
pub fn build(msg: &MimeMessage) -> Result<Vec<u8>> {
    let mut builder = MessageBuilder::new()
        .from(mime_address(&msg.from))
        .subject(one_line(&msg.subject))
        .message_id(new_message_id(&msg.from.email))
        .text_body(normalize_newlines(&msg.text));
    if let Some(html) = msg.html.as_deref().filter(|h| !h.trim().is_empty()) {
        builder = builder.html_body(html.to_string());
    }
    for (cid, mime_type, bytes) in &msg.inline {
        builder = builder.inline(mime_type.clone(), one_line(cid), bytes.clone());
    }
    for (name, mime_type, bytes) in &msg.attachments {
        builder = builder.attachment(mime_type.clone(), one_line(name), bytes.clone());
    }
    if let Some(emoji) = &msg.reaction {
        // The plain text first and the HTML last, as Google asks: some apps
        // show the last part whether or not they know its type.
        let json = serde_json::json!({ "emoji": emoji, "version": 1 }).to_string();
        let html = format!("<p>{}</p>", crate::vacation::escape(&msg.text));
        builder = builder.body(MimePart::new(
            "multipart/alternative",
            vec![
                MimePart::new("text/plain", normalize_newlines(&msg.text)),
                MimePart::new(crate::mail::reaction::MIME_TYPE, json),
                MimePart::new("text/html", html),
            ],
        ));
    }
    if let Some(reply_to) = &msg.reply_to {
        builder = builder.reply_to(mime_address(reply_to));
    }
    if !msg.to.is_empty() {
        builder = builder.to(mime_list(&msg.to));
    }
    if !msg.cc.is_empty() {
        builder = builder.cc(mime_list(&msg.cc));
    }
    if !msg.bcc.is_empty() {
        builder = builder.bcc(mime_list(&msg.bcc));
    }
    if let Some(id) = &msg.in_reply_to {
        builder = builder.in_reply_to(bare_id(id));
    }
    if !msg.references.is_empty() {
        builder = builder.references(
            msg.references
                .iter()
                .map(|r| bare_id(r))
                .collect::<Vec<_>>(),
        );
    }
    builder
        .write_to_vec()
        .map_err(|e| CoreError::Other(format!("could not build the message: {e}")))
}

/// Whether a Message-ID header is one good ID (`<left@right>`), which a
/// reply can name.
pub(crate) fn is_message_id(header: &str) -> bool {
    let id = bare_id(header);
    let sides = id.split_once('@');
    matches!(&message_ids(header)[..], [one] if one == header.trim())
        && !id.contains(['<', '>'])
        && sides.is_some_and(|(left, right)| !left.is_empty() && !right.is_empty())
}

/// The Message-IDs in a References or In-Reply-To header, in order.
pub fn message_ids(header: &str) -> Vec<String> {
    header
        .split(|c: char| c.is_whitespace() || c == ',')
        .map(str::trim)
        .filter(|s| s.starts_with('<') && s.ends_with('>') && s.len() > 2)
        .map(str::to_string)
        .collect()
}

/// Header text can't hold line breaks (they would start new headers).
pub fn one_line(s: &str) -> String {
    s.split(['\r', '\n'])
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// A usable email address: one `@`, something either side, and nothing
/// that could break out of the header (spaces, brackets, commas, controls).
pub fn valid_email(email: &str) -> bool {
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.is_empty()
        && !domain.contains('@')
        && !email
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "<>,;:\"()[]\\".contains(c))
}

fn mime_address(a: &Address) -> MimeAddress<'static> {
    let name = a
        .name
        .as_deref()
        .map(one_line)
        .filter(|n| !n.trim().is_empty());
    MimeAddress::new_address(name, a.email.clone())
}

fn mime_list(list: &[Address]) -> MimeAddress<'static> {
    MimeAddress::new_list(list.iter().map(mime_address).collect())
}

/// `mail-builder` adds the angle brackets itself.
fn bare_id(id: &str) -> String {
    id.trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .to_string()
}

fn new_message_id(from_email: &str) -> String {
    let domain = from_email.rsplit_once('@').map_or("localhost", |(_, d)| d);
    format!(
        "m.{:016x}{:016x}@{domain}",
        fastrand::u64(..),
        fastrand::u64(..)
    )
}

/// Bodies come from a text area (`\n`); mail lines end in CRLF.
fn normalize_newlines(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\n', "\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn addr(name: Option<&str>, email: &str) -> Address {
        Address {
            name: name.map(str::to_string),
            email: email.to_string(),
        }
    }

    fn built(msg: &MimeMessage) -> String {
        String::from_utf8(build(msg).unwrap()).unwrap()
    }

    #[test]
    fn plain_message_has_the_expected_headers() {
        let raw = built(&MimeMessage {
            from: addr(Some("Me Myself"), "me@x.example"),
            to: vec![addr(None, "a@y.example"), addr(Some("Bee"), "b@y.example")],
            cc: vec![addr(None, "c@y.example")],
            bcc: vec![addr(None, "secret@y.example")],
            subject: "Hello".into(),
            text: "Line one\nLine two".into(),
            ..Default::default()
        });
        assert!(raw.contains("From: \"Me Myself\" <me@x.example>"), "{raw}");
        assert!(
            raw.contains("To: <a@y.example>, \"Bee\" <b@y.example>"),
            "{raw}"
        );
        assert!(raw.contains("Cc: <c@y.example>"), "{raw}");
        assert!(raw.contains("Bcc: <secret@y.example>"), "{raw}");
        assert!(raw.contains("Subject: Hello"), "{raw}");
        assert!(raw.contains("Message-ID: <m."), "{raw}");
        assert!(raw.contains("@x.example>"), "{raw}");
        assert!(raw.contains("Line one\r\nLine two"), "{raw}");
        assert!(!raw.contains("In-Reply-To"), "{raw}");
    }

    #[test]
    fn a_reactions_html_is_the_text_escaped() {
        let raw = built(&MimeMessage {
            text: "Alex <Al> reacted".into(),
            reaction: Some("🎉".into()),
            ..Default::default()
        });
        assert!(raw.contains("<p>Alex &lt;Al&gt; reacted</p>"), "{raw}");
    }

    #[test]
    fn replies_carry_threading_headers() {
        let raw = built(&MimeMessage {
            from: addr(None, "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Re: Plans".into(),
            text: "ok".into(),
            in_reply_to: Some("<two@y.example>".into()),
            references: vec!["<one@y.example>".into(), "<two@y.example>".into()],
            ..Default::default()
        });
        assert!(raw.contains("In-Reply-To: <two@y.example>"), "{raw}");
        assert!(
            raw.contains("References: <one@y.example> <two@y.example>"),
            "{raw}"
        );
    }

    #[test]
    fn line_breaks_cannot_inject_headers() {
        let raw = built(&MimeMessage {
            from: addr(Some("Evil\r\nBcc: x@evil.example"), "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Hi\r\nBcc: victim@evil.example".into(),
            text: "body".into(),
            ..Default::default()
        });
        assert!(!raw.contains("\r\nBcc:"), "{raw}");
    }

    #[test]
    fn non_ascii_subjects_and_names_are_encoded() {
        let raw = built(&MimeMessage {
            from: addr(Some("Zoë"), "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Café ☕".into(),
            text: "Grüße".into(),
            ..Default::default()
        });
        assert!(raw.contains("Subject: =?utf-8?"), "{raw}");
        assert!(raw.contains("From: =?utf-8?"), "{raw}");
        assert!(raw.is_ascii(), "the whole message is 7-bit after encoding");
    }

    #[test]
    fn attachments_are_attached() {
        let raw = built(&MimeMessage {
            from: addr(None, "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Files".into(),
            text: "see attached".into(),
            attachments: vec![(
                "report.pdf".into(),
                "application/pdf".into(),
                b"%PDF-1".to_vec(),
            )],
            ..Default::default()
        });
        assert!(raw.contains("multipart/mixed"), "{raw}");
        assert!(raw.contains("application/pdf"), "{raw}");
        assert!(raw.contains("report.pdf"), "{raw}");
    }

    #[test]
    fn inline_images_keep_their_content_id() {
        let raw = built(&MimeMessage {
            from: addr(None, "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Logo".into(),
            text: "see".into(),
            html: Some(r#"<img src="cid:logo@x">"#.into()),
            inline: vec![("logo@x".into(), "image/png".into(), vec![1, 2, 3])],
            ..Default::default()
        });
        assert!(raw.contains("Content-ID: <logo@x>"), "{raw}");
        assert!(raw.contains("image/png"), "{raw}");
    }

    #[test]
    fn formatted_mail_carries_both_versions() {
        let raw = built(&MimeMessage {
            from: addr(None, "me@x.example"),
            to: vec![addr(None, "a@y.example")],
            subject: "Hi".into(),
            text: "Hello there".into(),
            html: Some("<p>Hello <b>there</b></p>".into()),
            ..Default::default()
        });
        assert!(raw.contains("multipart/alternative"), "{raw}");
        assert!(raw.contains("text/plain"), "{raw}");
        assert!(raw.contains("text/html"), "{raw}");
        assert!(raw.contains("<b>there</b>"), "{raw}");
    }

    #[test]
    fn message_ids_are_read_from_headers() {
        assert_eq!(
            message_ids("<a@x>  <b@y>\r\n <c@z>"),
            vec!["<a@x>", "<b@y>", "<c@z>"]
        );
        assert!(message_ids("").is_empty());
    }

    #[test]
    fn email_validation_rejects_header_breakers() {
        assert!(valid_email("a.b+c@mail.x.example"));
        for bad in [
            "",
            "a",
            "@x.example",
            "a@",
            "a b@x.example",
            "a@x.example>",
            "a@x.example,b@y",
            "a\r\n@x",
        ] {
            assert!(!valid_email(bad), "{bad:?}");
        }
    }
}
