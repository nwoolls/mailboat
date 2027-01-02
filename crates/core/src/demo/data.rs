//! The made-up mail, read from `demo/mail.json` at the top of the
//! repository (shared with anything else that needs made-up mail), and
//! turned into real RFC 5322 messages dated relative to now.

use std::collections::HashMap;

use jiff::civil::Date;
use jiff::tz::{AmbiguousOffset, TimeZone};
use jiff::{Span, Timestamp};
use mail_builder::headers::address::Address as MimeAddress;
use mail_builder::headers::raw::Raw;
use mail_builder::mime::MimePart;
use mail_builder::MessageBuilder;
use serde::Deserialize;

use crate::error::{CoreError, Result};

const BUILTIN: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../demo/mail.json"));

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoData {
    /// Everyone who writes, by a short key (`"maya"`). `"me"` is the
    /// account itself.
    pub people: HashMap<String, Person>,
    pub accounts: Vec<AccountData>,
    /// What someone answers to mail that has no reply of its own.
    #[serde(default)]
    pub default_reply: Option<String>,
    /// Templates, saved as if the owner had written them.
    #[serde(default)]
    pub templates: Vec<DemoTemplate>,
    /// Saved searches, saved as if the owner had made them.
    #[serde(default)]
    pub saved_searches: Vec<DemoSavedSearch>,
    /// Addresses sent through their own mail server, as if the owner had
    /// added them. The demo never connects to one.
    #[serde(default)]
    pub mail_servers: Vec<DemoMailServer>,
    /// The people whose mail notifies, and the accounts that only notify
    /// about them (Settings → Notifications).
    #[serde(default)]
    pub notify_people: DemoNotifyPeople,
}

/// Accounts by their address, and people by their key.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoNotifyPeople {
    pub accounts: Vec<String>,
    pub people: Vec<String>,
}

/// An address with its own mail server in the demo's file, on the account
/// with `account` as its address. Its server is made up, so the demo can
/// show the address in Settings and the From list but never send through
/// it: `no_mail_server_in_demo` refuses saving and testing, and sending
/// fails before connecting, since no password for it is kept.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoMailServer {
    pub account: String,
    pub email: String,
    #[serde(default)]
    pub name: Option<String>,
    pub host: String,
    pub port: u16,
    /// `"tls"` or `"starttls"`.
    pub security: crate::smtp::Security,
    pub username: String,
    #[serde(default)]
    pub is_default: bool,
}

/// A saved search in the demo's file: every account's, or the one with
/// `account` as its address.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoSavedSearch {
    pub name: String,
    pub query: String,
    #[serde(default)]
    pub account: Option<String>,
}

/// A template in the demo's file, where what's empty can be left out.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoTemplate {
    pub name: String,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Vec<crate::model::Address>,
    #[serde(default)]
    pub cc: Vec<crate::model::Address>,
    #[serde(default)]
    pub bcc: Vec<crate::model::Address>,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub fields: Vec<DemoField>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoField {
    pub id: String,
    pub name: String,
    pub kind: crate::templates::FieldKind,
    #[serde(default)]
    pub choices: Vec<String>,
    #[serde(default)]
    pub auto: Option<crate::templates::AutoValue>,
    #[serde(default)]
    pub default_day: Option<crate::templates::DayDefault>,
    #[serde(default)]
    pub end_time: bool,
}

impl From<&DemoTemplate> for crate::templates::TemplateInput {
    fn from(t: &DemoTemplate) -> Self {
        Self {
            name: t.name.clone(),
            from: t.from.clone(),
            to: t.to.clone(),
            cc: t.cc.clone(),
            bcc: t.bcc.clone(),
            subject: t.subject.clone(),
            body: t.body.clone(),
            fields: t
                .fields
                .iter()
                .map(|f| crate::templates::TemplateField {
                    id: f.id.clone(),
                    name: f.name.clone(),
                    kind: f.kind,
                    choices: f.choices.clone(),
                    auto: f.auto,
                    default_day: f.default_day,
                    end_time: f.end_time,
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Person {
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountData {
    pub email: String,
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    /// HTML, as Gmail keeps it.
    #[serde(default)]
    pub signature: Option<String>,
    #[serde(default)]
    pub labels: Vec<LabelData>,
    /// Saved contacts, by person key.
    #[serde(default)]
    pub contacts: Vec<String>,
    #[serde(default)]
    pub conversations: Vec<Conversation>,
    /// Gmail filters the account starts with (what the app calls rules).
    #[serde(default)]
    pub rules: Vec<RuleData>,
    /// The vacation reply the account starts with.
    #[serde(default)]
    pub vacation: Option<VacationData>,
    /// A personal Gmail account. Demo addresses are all on made-up domains,
    /// which the app takes for Google Workspace (`compose::outside`); this
    /// has the demo treat the account as a `gmail.com` one instead.
    #[serde(default)]
    pub personal: bool,
}

/// A filter, written the way the app shows a rule: what it matches, then
/// what it does. Labels are named (they must exist on the account).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleData {
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    /// "Has the words": a Gmail search.
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub has_attachment: bool,
    /// Labels to add (user labels by name, or STARRED, IMPORTANT).
    #[serde(default)]
    pub add_labels: Vec<String>,
    /// Skip the inbox.
    #[serde(default)]
    pub archive: bool,
    /// Mark as read.
    #[serde(default)]
    pub mark_read: bool,
}

/// A vacation reply, with its days counted from today.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VacationData {
    pub subject: String,
    pub body: String,
    #[serde(default)]
    pub restrict_to_contacts: bool,
    /// Days from now (negative: it already started).
    pub starts_in_days: i64,
    pub ends_in_days: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelData {
    pub name: String,
    /// Gmail's label colors (`#a4c2f4`-style background, text).
    #[serde(default)]
    pub background: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    /// Gmail label IDs (`INBOX`, `STARRED`, `IMPORTANT`, `SPAM`, `TRASH`)
    /// and user labels by name. Messages you wrote get `SENT` instead of
    /// `INBOX`; `STARRED` goes on the newest message.
    #[serde(default)]
    pub labels: Vec<String>,
    /// The one-line summary shown in the list.
    #[serde(default)]
    pub summary: Option<String>,
    /// The points of the summary above the opened conversation. Short
    /// conversations get none by themselves, so the demo brings its own.
    #[serde(default)]
    pub brief: Vec<String>,
    /// What the other person answers when you reply.
    #[serde(default)]
    pub reply: Option<String>,
    /// Arrives this long after the demo starts, instead of being there
    /// from the start (a sign-in code arriving, say).
    #[serde(default)]
    pub arrive_after_seconds: Option<u64>,
    pub messages: Vec<MessageData>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageData {
    pub from: String,
    /// Defaults to you, or for mail you wrote, the other person.
    #[serde(default)]
    pub to: Option<Vec<String>>,
    #[serde(default)]
    pub cc: Vec<String>,
    /// How long ago it was sent: `"25m"`, `"3h"`, `"2d"`, `"1w"`.
    #[serde(default = "just_now")]
    pub ago: String,
    /// Defaults to the conversation's first subject, with "Re: ".
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub unread: bool,
    /// A draft you haven't sent.
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub attachments: Vec<AttachmentData>,
    /// Mail from a mailing list: its headers, so the email offers
    /// Unsubscribe.
    #[serde(default)]
    pub list: Option<ListData>,
    /// One of Gmail's emoji reactions, in place of `text`: this emoji, on
    /// the last email before it that isn't one.
    #[serde(default)]
    pub reaction: Option<String>,
}

/// A mailing list's headers (RFC 2369, 2919 and 8058).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListData {
    /// `List-Id`'s identifier, without the angle brackets.
    #[serde(default)]
    pub id: Option<String>,
    /// `List-Unsubscribe`'s addresses (`mailto:` or `https:`), best first.
    pub unsubscribe: Vec<String>,
    /// Whether the list takes RFC 8058's one-click request.
    #[serde(default)]
    pub one_click: bool,
}

fn just_now() -> String {
    "0m".into()
}

#[derive(Debug, Clone, Deserialize)]
pub struct AttachmentData {
    pub name: String,
    #[serde(rename = "type")]
    pub mime_type: String,
    /// The file's content, as text. `{{ics:+1d 10:00}}` becomes that local
    /// time as a calendar's UTC time (tomorrow at 10:00).
    pub text: String,
}

impl DemoData {
    /// The made-up mail that ships with the app.
    pub fn builtin() -> Self {
        // Checked by a test, so this can't fail in a build that passed.
        serde_json::from_str(BUILTIN).expect("demo/mail.json is valid")
    }

    pub fn person(&self, key: &str, account: &AccountData) -> Result<Person> {
        if key == "me" {
            return Ok(Person {
                name: account.name.clone(),
                email: account.email.clone(),
            });
        }
        self.people
            .get(key)
            .cloned()
            .ok_or_else(|| CoreError::Invalid(format!("demo mail: nobody called \"{key}\"")))
    }
}

/// `"25m"` → milliseconds.
pub fn ago_ms(ago: &str) -> Result<u64> {
    let bad = || CoreError::Invalid(format!("demo mail: \"{ago}\" isn't like 25m, 3h or 2d"));
    let unit: u64 = match ago.chars().last().ok_or_else(bad)? {
        'm' => 60_000,
        'h' => 3_600_000,
        'd' => 86_400_000,
        'w' => 7 * 86_400_000,
        _ => return Err(bad()),
    };
    let n: u64 = ago[..ago.len() - 1].parse().map_err(|_| bad())?;
    Ok(n * unit)
}

/// One message to build.
pub struct Draft<'a> {
    pub from: &'a Person,
    pub to: &'a [Person],
    pub cc: &'a [Person],
    pub subject: &'a str,
    pub date_ms: u64,
    pub message_id: &'a str,
    /// The conversation so far, oldest first (Message-IDs, no brackets).
    pub references: &'a [String],
    pub text: &'a str,
    pub html: Option<&'a str>,
    pub attachments: &'a [AttachmentData],
    pub list: Option<&'a ListData>,
    pub reaction: Option<&'a str>,
}

pub fn build(d: &Draft<'_>, now_ms: u64) -> Result<Vec<u8>> {
    let address = |p: &Person| MimeAddress::new_address(Some(p.name.clone()), p.email.clone());
    let list = |people: &[Person]| MimeAddress::new_list(people.iter().map(address).collect());
    let mut builder = MessageBuilder::new()
        .from(address(d.from))
        .subject(d.subject.to_string())
        .date((d.date_ms / 1000) as i64)
        .message_id(d.message_id.to_string())
        .text_body(
            expand(d.text, now_ms)
                .replace("\r\n", "\n")
                .replace('\n', "\r\n"),
        );
    if !d.to.is_empty() {
        builder = builder.to(list(d.to));
    }
    if !d.cc.is_empty() {
        builder = builder.cc(list(d.cc));
    }
    if let Some(html) = d.html {
        builder = builder.html_body(expand(html, now_ms));
    }
    if let Some(last) = d.references.last() {
        builder = builder
            .in_reply_to(last.clone())
            .references(d.references.to_vec());
    }
    if let Some(list) = d.list {
        // A signature over the list headers, and Gmail's verdict that it
        // passed, which Unsubscribe needs. The signature is made up: the
        // demo's Gmail doesn't check it.
        let domain = d.from.email.rsplit_once('@').map_or("", |(_, d)| d);
        builder = builder
            .header(
                "Authentication-Results",
                Raw::new(format!(
                    "mx.google.com; dkim=pass header.i=@{domain} header.s=demo header.b=DemoSig0"
                )),
            )
            .header(
                "DKIM-Signature",
                Raw::new(format!(
                    "v=1; a=rsa-sha256; d={domain}; s=demo; \
                     h=from:subject:list-id:list-unsubscribe:list-unsubscribe-post; \
                     bh=DemoBody0=; b=DemoSig0DemoSig0="
                )),
            );
        if let Some(id) = &list.id {
            builder = builder.header("List-Id", Raw::new(format!("<{id}>")));
        }
        let addresses: Vec<String> = list.unsubscribe.iter().map(|a| format!("<{a}>")).collect();
        builder = builder.header("List-Unsubscribe", Raw::new(addresses.join(", ")));
        if list.one_click {
            builder = builder.header(
                "List-Unsubscribe-Post",
                Raw::new("List-Unsubscribe=One-Click"),
            );
        }
    }
    if let Some(emoji) = d.reaction {
        // As Gmail writes one, with its line for apps that don't show them.
        let line = format!("{} reacted via Gmail", d.from.name);
        let json = serde_json::json!({ "emoji": emoji, "version": 1 }).to_string();
        builder = builder.body(MimePart::new(
            "multipart/alternative",
            vec![
                MimePart::new("text/plain", format!("{emoji} {line}")),
                MimePart::new(crate::mail::reaction::MIME_TYPE, json),
                MimePart::new("text/html", format!("<p>{emoji}</p><p>{line}</p>")),
            ],
        ));
    }
    for a in d.attachments {
        let content = expand(&a.text, now_ms);
        builder = builder.attachment(a.mime_type.clone(), a.name.clone(), content.into_bytes());
    }
    builder
        .write_to_vec()
        .map_err(|e| CoreError::Other(format!("demo mail: {e}")))
}

/// Fills in `{{ics:+1d 10:00}}` placeholders, and `{{date:+2d}}`: that
/// many days from today as a local date (`2026-12-10`), for markup such as
/// a shipment's expected day.
fn expand(text: &str, now_ms: u64) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            rest = &rest[start..];
            break;
        };
        let inner = &after[..end];
        if let Some(spec) = inner.strip_prefix("ics:") {
            out.push_str(&ics_time(spec, now_ms).unwrap_or_default());
        } else if let Some(spec) = inner.strip_prefix("date:") {
            out.push_str(&local_day(spec, now_ms).unwrap_or_default());
        } else {
            // Not a placeholder: keep its `{{` and look again after it, so
            // one inside it ("{{literal {{ics:…}}") is still found.
            out.push_str("{{");
            rest = after;
            continue;
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

/// `+2d` → the local date that many days from today.
fn days_from_today(spec: &str, now_ms: u64) -> Option<Date> {
    let spec = spec.trim().strip_suffix('d')?;
    let days: i64 = spec.strip_prefix('+').unwrap_or(spec).parse().ok()?;
    let today = Timestamp::from_millisecond(i64::try_from(now_ms).ok()?)
        .ok()?
        .to_zoned_datetime(TimeZone::system())
        .date();
    today.checked_add(Span::new().try_days(days).ok()?).ok()
}

/// `+2d` → `2026-12-10`: that many days from today, as a local date.
fn local_day(spec: &str, now_ms: u64) -> Option<String> {
    Some(
        days_from_today(spec, now_ms)?
            .strftime("%Y-%m-%d")
            .to_string(),
    )
}

/// `+1d 10:00` → `20261027T150000Z`: that many days from today, at that
/// local time.
fn ics_time(spec: &str, now_ms: u64) -> Option<String> {
    let (days, time) = spec.trim().split_once(' ')?;
    let (hour, minute) = time.split_once(':')?;
    let zone = TimeZone::system();
    let day = days_from_today(days, now_ms)?;
    let local = day.at(hour.parse().ok()?, minute.parse().ok()?, 0, 0);
    // A time in a spring-forward gap has none; a fall-back one takes the earlier.
    let ambiguous = zone.to_ambiguous_timestamp(local);
    if matches!(ambiguous.offset(), AmbiguousOffset::Gap { .. }) {
        return None;
    }
    let at = ambiguous.earlier().ok()?;
    Some(at.strftime("%Y%m%dT%H%M%SZ").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_builtin_mail_reads_and_everyone_in_it_is_known() {
        let data = DemoData::builtin();
        assert!(
            data.accounts.len() >= 2,
            "a unified inbox needs two accounts"
        );
        for account in &data.accounts {
            for c in &account.conversations {
                for m in &c.messages {
                    data.person(&m.from, account).unwrap();
                    for key in m.to.iter().flatten().chain(&m.cc) {
                        data.person(key, account).unwrap();
                    }
                    ago_ms(&m.ago).unwrap();
                }
            }
            for key in &account.contacts {
                data.person(key, account).unwrap();
            }
        }
    }

    #[test]
    fn the_demo_has_an_order_and_its_shipment() {
        use crate::mail::shipment::{self, Carrier, ShipmentStatus};
        let data = DemoData::builtin();
        let now = 1_800_000_000_000;
        let cards: Vec<_> = data
            .accounts
            .iter()
            .flat_map(|a| &a.conversations)
            .filter(|c| !c.labels.iter().any(|l| l == "SPAM" || l == "TRASH"))
            .flat_map(|c| &c.messages)
            .filter_map(|m| {
                let html = m.html.as_deref().map(|h| expand(h, now));
                shipment::find(m.subject.as_deref().unwrap_or(""), html.as_deref(), &m.text)
            })
            .collect();
        assert_eq!(cards.len(), 2, "{cards:?}");
        let (ordered, shipped) = (&cards[0], &cards[1]);
        assert_eq!(ordered.status, Some(ShipmentStatus::Ordered));
        assert_eq!(ordered.order_number.as_deref(), Some("PL-20417"));
        assert_eq!(shipped.carrier, Some(Carrier::Ups));
        assert_eq!(shipped.item.as_deref(), Some("Linen planner"));
        assert_eq!(shipped.order_number.as_deref(), Some("PL-20417"));
        assert!(shipped.order_url.is_some());
        let two_days = local_day("+2d", now);
        for card in &cards {
            assert_eq!(card.store.as_deref(), Some("Paperleaf"));
            assert_eq!(card.expected, two_days);
        }
    }

    /// Find in this conversation (docs/DEVELOPMENT.md → Demo mode): a match
    /// in the newest email, which opens, and one in an older, closed one.
    #[test]
    fn the_demo_has_a_conversation_to_find_text_in() {
        let data = DemoData::builtin();
        let lisbon = data
            .accounts
            .iter()
            .flat_map(|a| &a.conversations)
            .find(|c| c.messages[0].subject.as_deref() == Some("Lisbon in May?"))
            .unwrap();
        let (newest, older) = lisbon.messages.split_last().unwrap();
        assert!(newest.text.contains("Tomás"));
        assert!(older.iter().any(|m| m.text.contains("Tomás")));
    }

    #[test]
    fn times_are_relative_to_now() {
        assert_eq!(ago_ms("25m").unwrap(), 25 * 60_000);
        assert_eq!(ago_ms("2d").unwrap(), 2 * 86_400_000);
        assert!(ago_ms("soon").is_err());
        let now = 1_800_000_000_000;
        let filled = expand("DTSTART:{{ics:+1d 10:00}}\r\nX", now);
        assert!(filled.starts_with("DTSTART:20"), "{filled}");
        assert!(filled.ends_with("00Z\r\nX"), "{filled}");
        let inner = expand("é {{literal {{ics:+1d 10:00}} tail", now);
        assert!(
            inner.starts_with("é {{literal 20") && inner.ends_with("00Z tail"),
            "{inner}"
        );
        assert_eq!(
            expand("{{date:++2dd}} {{date:+9223372036854775807d}}", now),
            " "
        );
        let day = expand("\"{{date:+2d}}\" {{other}}", now);
        assert!(
            day.len() == 22 && day.starts_with("\"20") && day.ends_with("\" {{other}}"),
            "{day}"
        );
    }
}
