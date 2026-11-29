//! Shipments: a package an email says is on its way, for the card at the
//! top of the email. Found on this computer, from the email alone:
//! schema.org markup when the store adds it (a `ParcelDelivery` in
//! JSON-LD), otherwise a number labeled as the tracking number ("Tracking
//! number: …", "tracking #…", "Tracking: …"), or, for Amazon, which gives
//! no number, the link to its own package tracker. No carrier or store is
//! ever asked for the status.
//!
//! "Track package" opens a page the app builds: the carrier's tracking page
//! for the number, or Amazon's tracker on Amazon's own address. Never a
//! link from the email as it stands, so an email pretending to be a
//! delivery notice can't send the reader to a page of its choosing. When
//! the carrier can't be told, the card offers only to copy the number.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use url::Url;

use crate::db::store::{self, StoredBody};
use crate::error::Result;
use crate::model::MessageId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Carrier {
    Ups,
    Usps,
    Fedex,
    Dhl,
    /// Amazon's own tracker, found only by its link in the email.
    Amazon,
}

impl Carrier {
    /// The carrier's public page for one tracking number. The number is
    /// only letters and digits (`plausible_number`), so it needs no
    /// escaping. None for Amazon, whose tracker goes by order, not number.
    pub fn tracking_url(self, number: &str) -> Option<String> {
        Some(match self {
            Carrier::Ups => format!("https://www.ups.com/track?tracknum={number}"),
            Carrier::Usps => {
                format!("https://tools.usps.com/go/TrackConfirmAction?tLabels={number}")
            }
            Carrier::Fedex => format!("https://www.fedex.com/fedextrack/?trknbr={number}"),
            Carrier::Dhl => format!(
                "https://www.dhl.com/global-en/home/tracking.html?tracking-id={number}&submit=1" // privacy-ok: DHL's public tracking page, not a home folder
            ),
            Carrier::Amazon => return None,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShipmentStatus {
    Shipped,
    OutForDelivery,
    Delivered,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Shipment {
    /// None for an Amazon email, which gives only its tracker link.
    pub tracking_number: Option<String>,
    pub carrier: Option<Carrier>,
    /// The page "Track package" opens; none when the carrier isn't known.
    pub track_url: Option<String>,
    pub status: Option<ShipmentStatus>,
    pub order_number: Option<String>,
    /// The store's page for the order: built on Amazon's own site from its
    /// order number, or the email's own "View your order" link.
    pub order_url: Option<String>,
    /// What was shipped, as the email names it (the first item).
    pub item: Option<String>,
    /// How many more items the email lists.
    pub more_items: u32,
    /// The item's picture, as the reader may show it: set by the app
    /// (`message_open`) from `image_source` only when the email's images
    /// load, as a cached copy when there is one.
    pub image: Option<String>,
    /// The item picture's address in the email; never sent to the web view
    /// as is.
    #[serde(skip)]
    pub image_source: Option<String>,
}

/// Amazon's stores whose package tracker the card opens, by host.
const AMAZON_HOSTS: &[&str] = &[
    "www.amazon.com",
    "www.amazon.ca",
    "www.amazon.com.mx",
    "www.amazon.com.br",
    "www.amazon.co.uk",
    "www.amazon.de",
    "www.amazon.fr",
    "www.amazon.it",
    "www.amazon.es",
    "www.amazon.nl",
    "www.amazon.se",
    "www.amazon.in",
    "www.amazon.co.jp",
    "www.amazon.com.au",
];

/// The shipment an email tells of, if any. `html` is the raw HTML part (for
/// its markup and links), `text` the email's text (the plain part, or the
/// HTML's text).
pub fn find(subject: &str, html: Option<&str>, text: &str) -> Option<Shipment> {
    let marked = html.and_then(from_markup);
    let number = marked
        .as_ref()
        .map(|m| m.tracking_number.clone())
        .or_else(|| number_after_tracking(text));
    let amazon = html.and_then(amazon_tracker);
    if number.is_none() && amazon.is_none() {
        return None;
    }
    let scan = html.map(scan).unwrap_or_default();
    let order_url = amazon
        .as_ref()
        .map(AmazonTracker::order_url)
        .or_else(|| scan.order_link());
    let amazon_order = amazon.as_ref().map(|a| a.order_id.clone());
    let (item, more_items, image_source) = scan.item(subject, marked.as_ref());
    let carrier = marked.as_ref().and_then(|m| m.carrier).or_else(|| {
        number
            .as_deref()
            .and_then(|n| carrier_by_format(n).or_else(|| carrier_named_in(text)))
    });
    let (carrier, track_url) = match (carrier, number.as_deref(), amazon) {
        (Some(c), Some(n), _) => (Some(c), c.tracking_url(n)),
        (_, _, Some(tracker)) => (Some(Carrier::Amazon), Some(tracker.url)),
        (c, _, None) => (c, None),
    };
    let status = marked
        .as_ref()
        .and_then(|m| m.status)
        .or_else(|| status_from_subject(subject));
    // The order the buttons open is the one the card names.
    let order_number = marked
        .and_then(|m| m.order_number)
        .or_else(|| amazon_order.clone())
        .or_else(|| order_number_in(subject).or_else(|| order_number_in(text)));
    Some(Shipment {
        tracking_number: number,
        carrier,
        track_url,
        status,
        order_number,
        order_url,
        item,
        more_items,
        image: None,
        image_source,
    })
}

/// The shipment in an opened message, from its cached body. None in Spam
/// and Trash, where a delivery notice is likely a fake one.
pub fn for_message(
    conn: &Connection,
    message: MessageId,
    body: &StoredBody,
) -> Result<Option<Shipment>> {
    Ok(subject_if_shown(conn, message)?.and_then(|subject| from_body(&subject, body)))
}

/// The message's subject, or none when it's in Spam or Trash and gets no
/// card. Apart from `from_body` so the caller can let go of the database
/// before reading the email.
pub fn subject_if_shown(conn: &Connection, message: MessageId) -> Result<Option<String>> {
    let (in_spam, in_trash) = store::message_spam_trash(conn, message)?;
    if in_spam || in_trash {
        return Ok(None);
    }
    Ok(Some(conn.query_row(
        "SELECT subject FROM messages WHERE id = ?1",
        [message],
        |r| r.get(0),
    )?))
}

/// The shipment in a message's body (`find`, with the text taken from the
/// plain part, or the HTML's text).
pub fn from_body(subject: &str, body: &StoredBody) -> Option<Shipment> {
    let html = body.html.as_deref().filter(|h| !h.trim().is_empty());
    let text = match (&body.text, html) {
        (Some(text), _) if !text.trim().is_empty() => text.clone(),
        (_, Some(html)) => crate::gmail::parse::html_to_text(html),
        _ => String::new(),
    };
    find(subject, html, &text)
}

/// What a `ParcelDelivery` in the email's JSON-LD says.
struct Marked {
    tracking_number: String,
    carrier: Option<Carrier>,
    status: Option<ShipmentStatus>,
    order_number: Option<String>,
    /// `itemShipped`: the first item's name and picture, and how many.
    item: Option<String>,
    image: Option<String>,
    items: u32,
}

/// The first `ParcelDelivery` in the email's
/// `<script type="application/ld+json">` blocks.
fn from_markup(html: &str) -> Option<Marked> {
    use lol_html::{element, rewrite_str, text, RewriteStrSettings};
    use std::cell::RefCell;
    // Each JSON-LD script's text; `None` while inside another script.
    let blocks = RefCell::new(Vec::<Option<String>>::new());
    let _ = rewrite_str(
        html,
        RewriteStrSettings::new()
            .append_element_content_handler(element!("script", |el| {
                let json_ld = el
                    .get_attribute("type")
                    .is_some_and(|t| t.trim().eq_ignore_ascii_case("application/ld+json"));
                blocks.borrow_mut().push(json_ld.then(String::new));
                Ok(())
            }))
            .append_element_content_handler(text!("script", |t| {
                if let Some(Some(block)) = blocks.borrow_mut().last_mut() {
                    block.push_str(t.as_str());
                }
                Ok(())
            })),
    );
    blocks
        .into_inner()
        .into_iter()
        .flatten()
        .filter_map(|block| serde_json::from_str::<Value>(&block).ok())
        .find_map(|json| parcel_in(&json))
}

/// The first `ParcelDelivery` in a JSON-LD value, looking inside arrays,
/// `@graph` and the other objects it holds.
fn parcel_in(value: &Value) -> Option<Marked> {
    match value {
        Value::Array(items) => items.iter().find_map(parcel_in),
        Value::Object(map) => {
            if is_type(value, "ParcelDelivery") {
                if let Some(number) = map
                    .get("trackingNumber")
                    .and_then(Value::as_str)
                    .and_then(plausible_number)
                {
                    let carrier = ["carrier", "provider"]
                        .iter()
                        .filter_map(|k| map.get(*k))
                        .find_map(|c| match c {
                            Value::String(name) => carrier_by_name(name),
                            _ => c
                                .get("name")
                                .and_then(Value::as_str)
                                .and_then(carrier_by_name),
                        });
                    let order = map.get("partOfOrder");
                    let status = [
                        map.get("deliveryStatus"),
                        order.and_then(|o| o.get("orderStatus")),
                    ]
                    .into_iter()
                    .flatten()
                    .find_map(status_from_markup);
                    let order_number = order
                        .and_then(|o| o.get("orderNumber"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|n| !n.is_empty() && n.len() <= 40)
                        .map(str::to_string);
                    let shipped: Vec<&Value> = match map.get("itemShipped") {
                        Some(Value::Array(items)) => items.iter().collect(),
                        Some(item) => vec![item],
                        None => Vec::new(),
                    };
                    let first = shipped.first();
                    let text_of = |key: &str| {
                        first
                            .and_then(|i| i.get(key))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    };
                    return Some(Marked {
                        tracking_number: number,
                        carrier,
                        status,
                        order_number,
                        item: text_of("name"),
                        image: text_of("image"),
                        items: u32::try_from(shipped.len()).unwrap_or(u32::MAX),
                    });
                }
            }
            map.values().find_map(parcel_in)
        }
        _ => None,
    }
}

fn is_type(value: &Value, name: &str) -> bool {
    let matches = |t: &Value| {
        t.as_str()
            .is_some_and(|s| s.rsplit('/').next() == Some(name))
    };
    match value.get("@type") {
        Some(Value::Array(types)) => types.iter().any(matches),
        Some(t) => matches(t),
        None => false,
    }
}

/// schema.org's statuses (`OrderDelivered`, `OrderInTransit`, a
/// `DeliveryEvent`'s name), with or without the `http://schema.org/` before.
fn status_from_markup(value: &Value) -> Option<ShipmentStatus> {
    let s = match value {
        Value::String(s) => s.as_str(),
        _ => value.get("name").and_then(Value::as_str)?,
    };
    let s = s.rsplit('/').next().unwrap_or(s).to_ascii_lowercase();
    if s.contains("outfordelivery") || s.contains("out for delivery") {
        Some(ShipmentStatus::OutForDelivery)
    } else if s.contains("delivered") {
        Some(ShipmentStatus::Delivered)
    } else if s.contains("intransit") || s.contains("in transit") || s.contains("shipped") {
        Some(ShipmentStatus::Shipped)
    } else {
        None
    }
}

/// A tracking number as given, without spaces: letters and digits only, of
/// a tracking number's length, with at least eight digits.
fn plausible_number(raw: &str) -> Option<String> {
    let number: String = raw.chars().filter(|c| *c != ' ').collect();
    let digits = number.chars().filter(char::is_ascii_digit).count();
    (number.chars().all(|c| c.is_ascii_alphanumeric())
        && (8..=34).contains(&number.len())
        && digits >= 8)
        .then(|| number.to_ascii_uppercase())
}

/// Words that may stand between "tracking" and its number.
const TRACKING_LABELS: &[&str] = &["number", "no", "nr", "num", "id", "code", "is"];

/// The number labeled as a tracking number ("Tracking number: …",
/// "tracking #…", "USPS tracking number: …", "Tracking: …"): "tracking" as a
/// word of its own, then only label words and punctuation, then the number,
/// read whole.
fn number_after_tracking(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("tracking") {
        let begin = from + at;
        let start = begin + "tracking".len();
        from = start;
        if !stands_alone(&lower, begin, start) {
            continue;
        }
        let rest = skip_labels(&text[start..], TRACKING_LABELS);
        let word: String = rest
            .chars()
            .take_while(char::is_ascii_alphanumeric)
            .collect();
        if let Some(number) = plausible_number(&word) {
            return Some(number);
        }
    }
    None
}

/// Whether `text[begin..end]` is a word of its own.
fn stands_alone(text: &str, begin: usize, end: usize) -> bool {
    !text[..begin]
        .chars()
        .next_back()
        .is_some_and(char::is_alphanumeric)
        && !text[end..]
            .chars()
            .next()
            .is_some_and(char::is_alphanumeric)
}

/// What follows a label, with punctuation (`#`, `:`, `.`), spaces and any of
/// `labels` as whole words ("number", "no.") skipped.
fn skip_labels<'a>(mut rest: &'a str, labels: &[&str]) -> &'a str {
    loop {
        rest = rest.trim_start_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '#' | ':' | '.' | '[' | '\u{200b}' | '\u{200c}' | '\u{feff}'
                )
        });
        let len = rest
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(rest.len());
        if len > 0 && labels.iter().any(|l| rest[..len].eq_ignore_ascii_case(l)) {
            rest = &rest[len..];
        } else {
            return rest;
        }
    }
}

/// Amazon's package tracker among the email's links
/// (`/progress-tracker/package` on one of `AMAZON_HOSTS`, maybe inside
/// Amazon's own redirect `/gp/r.html?U=…`), rebuilt on that host from its
/// order, shipment and package alone.
struct AmazonTracker {
    url: String,
    host: String,
    order_id: String,
}

impl AmazonTracker {
    /// The order's page on the same Amazon site.
    fn order_url(&self) -> String {
        format!(
            "https://{}/gp/your-account/order-details?orderID={}",
            self.host, self.order_id
        )
    }
}

fn amazon_tracker(html: &str) -> Option<AmazonTracker> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("href=") {
        let start = from + at + "href=".len();
        from = start;
        let Some(quote) = html[start..]
            .chars()
            .next()
            .filter(|c| *c == '"' || *c == '\'')
        else {
            continue;
        };
        let Some(len) = html[start + 1..].find(quote) else {
            continue;
        };
        let href = html[start + 1..start + 1 + len].replace("&amp;", "&");
        if let Some(found) = Url::parse(&href)
            .ok()
            .and_then(|u| amazon_package_url(&u, true))
        {
            return Some(found);
        }
    }
    None
}

fn amazon_package_url(url: &Url, may_redirect: bool) -> Option<AmazonTracker> {
    let host = url.host_str()?;
    if url.scheme() != "https" || !AMAZON_HOSTS.contains(&host) {
        return None;
    }
    let query = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    if may_redirect && url.path() == "/gp/r.html" {
        let inner = Url::parse(&query("U")?).ok()?;
        return amazon_package_url(&inner, false);
    }
    if url.path().trim_end_matches('/') != "/progress-tracker/package" {
        return None;
    }
    let safe = |v: &String| {
        !v.is_empty()
            && v.len() <= 64
            && v.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    let order_id = query("orderId").filter(safe)?;
    let mut built = Url::parse(&format!("https://{host}/progress-tracker/package")).ok()?;
    for key in ["orderId", "shipmentId", "packageIndex"] {
        if let Some(v) = query(key).filter(safe) {
            built.query_pairs_mut().append_pair(key, &v);
        }
    }
    Some(AmazonTracker {
        url: built.into(),
        host: host.to_string(),
        order_id,
    })
}

/// The words of a store's link to the order, as its whole label.
const ORDER_LINK_LABELS: &[&str] = &[
    "view your order",
    "view order",
    "view order details",
    "view order status",
    "order details",
    "order status",
];

/// Longest item name kept, in characters.
const ITEM_LIMIT: usize = 120;

/// What the email's links, pictures and item lines say, read once.
#[derive(Default)]
struct Scan {
    /// Each link's address and label.
    links: Vec<(String, String)>,
    /// Each picture's address, its alt text, and whether it is a store's
    /// picture of an item (`product_image`).
    images: Vec<(String, String, bool)>,
    /// Shopify's item lines ("Item name × 1").
    shopify_items: Vec<String>,
}

fn scan(html: &str) -> Scan {
    use lol_html::{element, rewrite_str, text, RewriteStrSettings};
    use std::cell::RefCell;
    let links = RefCell::new(Vec::<(String, String)>::new());
    let images = RefCell::new(Vec::new());
    let items = RefCell::new(Vec::<String>::new());
    let _ = rewrite_str(
        html,
        RewriteStrSettings::new()
            .append_element_content_handler(element!("a[href]", |el| {
                let href = el.get_attribute("href").unwrap_or_default();
                links.borrow_mut().push((href, String::new()));
                Ok(())
            }))
            .append_element_content_handler(text!("a[href]", |t| {
                if let Some(last) = links.borrow_mut().last_mut() {
                    last.1.push_str(t.as_str());
                }
                Ok(())
            }))
            .append_element_content_handler(element!("img[src]", |el| {
                let src = el.get_attribute("src").unwrap_or_default();
                let alt = el.get_attribute("alt").unwrap_or_default();
                let class = el.get_attribute("class").unwrap_or_default();
                let item = product_image(&src, &class);
                images.borrow_mut().push((src, alt, item));
                Ok(())
            }))
            .append_element_content_handler(element!(".order-list__item-title", |_| {
                items.borrow_mut().push(String::new());
                Ok(())
            }))
            .append_element_content_handler(text!(".order-list__item-title", |t| {
                if let Some(last) = items.borrow_mut().last_mut() {
                    last.push_str(t.as_str());
                }
                Ok(())
            })),
    );
    Scan {
        links: links.into_inner(),
        images: images.into_inner(),
        shopify_items: items.into_inner(),
    }
}

/// A store's picture of an item: Shopify's item pictures by their class,
/// Amazon's and Etsy's by where they're kept.
fn product_image(src: &str, class: &str) -> bool {
    let Ok(url) = Url::parse(src.trim()) else {
        return false;
    };
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && (class.contains("order-list__product-image")
            || (host.ends_with("media-amazon.com") && url.path().starts_with("/images/I/"))
            || (host == "i.etsystatic.com" && url.path().contains("/il_")))
}

/// Text from the email's markup as a person reads it: entities decoded,
/// spaces collapsed.
fn plain(raw: &str) -> String {
    numeric_entities(&crate::gmail::parse::html_to_text(raw))
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// `&#215;`, `&#xD7;` and `&times;`, which the text reader leaves as written.
fn numeric_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        // Only a short name before `;` counts, so a long text with many
        // `&` and no `;` is read once, not again from each `&`.
        let end = rest.bytes().take(11).position(|b| b == b';');
        let decoded = end.and_then(|end| {
            let name = &rest[1..end];
            let code = match name.strip_prefix('#') {
                Some(n) => match n.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => n.parse().ok(),
                },
                None if name == "times" => Some(0xD7),
                None => None,
            };
            code.and_then(char::from_u32).map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// At most `ITEM_LIMIT` characters, with "…" when cut.
fn clip(text: &str) -> String {
    if text.chars().count() <= ITEM_LIMIT {
        return text.to_string();
    }
    let cut: String = text.chars().take(ITEM_LIMIT - 1).collect();
    format!("{}…", cut.trim_end())
}

impl Scan {
    /// The email's own link to the order, by its label; web links only.
    /// Tracking parameters are removed, as from the links in the email
    /// (`links::target`).
    fn order_link(&self) -> Option<String> {
        self.links.iter().find_map(|(href, label)| {
            let label = plain(label).to_lowercase();
            if !ORDER_LINK_LABELS.contains(&label.as_str()) {
                return None;
            }
            let target = super::links::target(&href.replace("&amp;", "&"))?;
            (target.scheme() == "https").then(|| target.into())
        })
    }

    /// The first item's name, how many more there are, and its picture.
    fn item(
        &self,
        subject: &str,
        marked: Option<&Marked>,
    ) -> (Option<String>, u32, Option<String>) {
        let picture = self.images.iter().find(|(_, _, item)| *item);
        let more = |n: usize| u32::try_from(n.saturating_sub(1)).unwrap_or(u32::MAX);
        // Only a picture the email shows as an `<img>`: the markup's picture
        // counts when the email shows it too, so the card loads nothing the
        // email's own view wouldn't.
        let shown = |src: &str| self.images.iter().any(|(s, _, _)| s.trim() == src.trim());
        let image = marked
            .and_then(|m| m.image.clone())
            .filter(|src| shown(src))
            .or_else(|| picture.map(|(src, _, _)| src.trim().to_string()))
            .filter(|src| Url::parse(src).is_ok_and(|u| u.scheme() == "https"));
        if let Some(name) = marked.and_then(|m| m.item.as_deref()) {
            let count = marked.map_or(1, |m| m.items as usize);
            return (Some(clip(&plain(name))), more(count), image);
        }
        if let Some(first) = self.shopify_items.first() {
            // "Item name × 2": the name without its count.
            let name = plain(first);
            let name = name.split('×').next().unwrap_or(&name).trim();
            return (
                Some(clip(name)).filter(|n| !n.is_empty()),
                more(self.shopify_items.len()),
                image,
            );
        }
        let name = quoted_item(subject)
            .or_else(|| picture.map(|(_, alt, _)| plain(alt)))
            .filter(|n| !n.is_empty());
        (name.map(|n| clip(&n)), 0, image)
    }
}

/// The item named in quotes after the status in a subject, as Amazon's are
/// written (`Shipped: "Linen planner"`).
fn quoted_item(subject: &str) -> Option<String> {
    let (status, rest) = subject.split_once(':')?;
    status_from_subject(status)?;
    let rest = rest.trim();
    let inner = rest
        .strip_prefix('"')
        .and_then(|r| r.strip_suffix('"'))
        .or_else(|| {
            rest.strip_prefix('\u{201c}')
                .and_then(|r| r.strip_suffix('\u{201d}'))
        })?;
    Some(inner.trim().to_string()).filter(|i| !i.is_empty())
}

/// The carrier a number's own shape gives away; numbers whose length many
/// carriers share are left to the carrier the email names.
fn carrier_by_format(number: &str) -> Option<Carrier> {
    let all_digits = number.chars().all(|c| c.is_ascii_digit());
    let bytes = number.as_bytes();
    if number.len() == 18 && number.starts_with("1Z") {
        Some(Carrier::Ups)
    } else if all_digits && (20..=22).contains(&number.len()) && bytes[0] == b'9' {
        // USPS's 20 to 22 digits (92…, 93…, 94…, 95…).
        Some(Carrier::Usps)
    } else if number.len() == 13
        && number.ends_with("US")
        && bytes[..2].iter().all(u8::is_ascii_alphabetic)
        && bytes[2..11].iter().all(u8::is_ascii_digit)
    {
        // An international parcel handed to USPS ("EC123456789US").
        Some(Carrier::Usps)
    } else {
        None
    }
}

/// The carrier the email names, when it names exactly one.
fn carrier_named_in(text: &str) -> Option<Carrier> {
    let named: Vec<Carrier> = [Carrier::Ups, Carrier::Usps, Carrier::Fedex, Carrier::Dhl]
        .into_iter()
        .filter(|c| names(text, *c))
        .collect();
    match named.as_slice() {
        [one] => Some(*one),
        _ => None,
    }
}

fn carrier_by_name(name: &str) -> Option<Carrier> {
    [Carrier::Usps, Carrier::Ups, Carrier::Fedex, Carrier::Dhl]
        .into_iter()
        .find(|c| names(name, *c) || names(&name.to_ascii_uppercase(), *c))
}

/// Whether `text` names the carrier as a word of its own. "UPS", "USPS" and
/// "DHL" must be in capitals, so "ups" in "pick-ups" doesn't count.
fn names(text: &str, carrier: Carrier) -> bool {
    match carrier {
        Carrier::Ups => has_word(text, "UPS"),
        Carrier::Usps => has_word(text, "USPS"),
        Carrier::Dhl => has_word(text, "DHL"),
        Carrier::Fedex => has_word(&text.to_ascii_lowercase(), "fedex"),
        Carrier::Amazon => false,
    }
}

fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word)
        .any(|(at, _)| stands_alone(text, at, at + word.len()))
}

/// The status a subject gives ("Your order has shipped", "Out for
/// delivery", "Delivered: …"), none when it says the opposite ("hasn't
/// shipped yet", "will be delivered", "undelivered").
fn status_from_subject(subject: &str) -> Option<ShipmentStatus> {
    // An item named in quotes is the item, not the status
    // (`Shipped: "Delivered with care"`).
    let s = without_quoted(&subject.to_ascii_lowercase().replace('\u{2019}', "'"));
    let negated = |word: &str| {
        [
            "not ",
            "n't ",
            "not yet ",
            "n't yet ",
            "not been ",
            "n't been ",
            "be ",
            "un",
        ]
        .iter()
        .any(|n| s.contains(&format!("{n}{word}")))
    };
    if s.contains("out for delivery") {
        Some(ShipmentStatus::OutForDelivery)
    } else if s.contains("delivered") && !negated("delivered") {
        Some(ShipmentStatus::Delivered)
    } else if (s.contains("shipped") && !negated("shipped"))
        || ["on the way", "on its way", "in transit"]
            .iter()
            .any(|w| s.contains(w))
    {
        Some(ShipmentStatus::Shipped)
    } else {
        None
    }
}

/// `text` with anything in double quotes (straight or curly) left out.
fn without_quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut inside = false;
    for c in text.chars() {
        match c {
            '"' | '\u{201c}' | '\u{201d}' => inside = !inside,
            _ if !inside => out.push(c),
            _ => {}
        }
    }
    out
}

/// Words that may stand between "order" and its number.
const ORDER_LABELS: &[&str] = &["number", "no", "nr", "id"];

/// The order number after "order" ("Order #1042", "order number: A-1042",
/// "Order no. 1042"): a word with a digit in it, right after.
fn order_number_in(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find("order") {
        let begin = from + at;
        let start = begin + "order".len();
        from = start;
        if !stands_alone(&lower, begin, start) {
            continue;
        }
        let rest = skip_labels(&text[start..], ORDER_LABELS);
        let word: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
            .collect();
        let word = word.trim_end_matches('-');
        if (4..=30).contains(&word.len()) && word.chars().any(|c| c.is_ascii_digit()) {
            return Some(word.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    // All numbers below are made up in the carriers' shapes.
    const USPS: &str = "9400100000000000000017";
    const UPS: &str = "1Z999AA10123456784";

    fn number(s: &Shipment) -> &str {
        s.tracking_number.as_deref().unwrap()
    }

    #[test]
    fn finds_a_number_after_tracking_and_the_carrier_by_its_shape() {
        let text = format!("Your order is on the way.\nUSPS tracking number: {USPS}\n");
        let s = find("A shipment from order #KX1042 is on the way", None, &text).unwrap();
        assert_eq!(number(&s), USPS);
        assert_eq!(s.carrier, Some(Carrier::Usps));
        assert_eq!(
            s.track_url.as_deref(),
            Some("https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000017")
        );
        assert_eq!(s.status, Some(ShipmentStatus::Shipped));
        assert_eq!(s.order_number.as_deref(), Some("KX1042"));
    }

    #[test]
    fn ups_numbers_are_known_by_their_start() {
        let s = find("Your package", None, &format!("Tracking #: {UPS}")).unwrap();
        assert_eq!(s.carrier, Some(Carrier::Ups));
        assert!(s.track_url.unwrap().starts_with("https://www.ups.com/"));
    }

    #[test]
    fn a_shared_length_takes_the_carrier_the_email_names() {
        let s = find(
            "Shipped",
            None,
            "Shipped with FedEx. Tracking number 123456789012",
        )
        .unwrap();
        assert_eq!(s.carrier, Some(Carrier::Fedex));
    }

    #[test]
    fn no_carrier_when_none_or_several_are_named() {
        let alone = find("", None, "Tracking number 123456789012").unwrap();
        assert_eq!(alone.carrier, None);
        assert_eq!(alone.track_url, None);
        let several = find(
            "",
            None,
            "We ship with UPS, FedEx and DHL. Tracking number 123456789012",
        )
        .unwrap();
        assert_eq!(several.carrier, None);
    }

    #[test]
    fn carrier_words_must_stand_alone() {
        assert_eq!(carrier_named_in("Curbside pick-ups and groups"), None);
        assert_eq!(carrier_named_in("Sent by USPS."), Some(Carrier::Usps));
    }

    #[test]
    fn nothing_without_a_number_labeled_as_tracking() {
        assert_eq!(
            find("Order 1042 shipped", None, "Thanks for your order 1042."),
            None
        );
        assert_eq!(
            find(
                "",
                None,
                "We removed tracking codes from links. Call 555-0142."
            ),
            None
        );
        // Other words between "tracking" and a number: not its number.
        assert_eq!(
            find("", None, "For payment tracking, use invoice 1234567890."),
            None
        );
        assert_eq!(find("", None, "Tracking pixels removed: 12345678901"), None);
        // "tracking" inside another word doesn't count.
        assert_eq!(find("", None, "Backtracking: 12345678901"), None);
    }

    #[test]
    fn a_long_run_is_read_whole_not_cut() {
        // Longer than any tracking number: no card, rather than a cut one.
        let long = "1".repeat(40);
        assert_eq!(find("", None, &format!("Tracking number: {long}")), None);
        let s = find("", None, &format!("Tracking number is:          {USPS}")).unwrap();
        assert_eq!(number(&s), USPS);
    }

    #[test]
    fn reads_the_parcel_delivery_markup_first() {
        let html = format!(
            r#"<html><head><script type="application/ld+json">
            {{"@context":"http://schema.org","@type":"ParcelDelivery",
              "carrier":{{"@type":"Organization","name":"United Parcel Service (UPS)"}},
              "trackingNumber":"{UPS}",
              "partOfOrder":{{"@type":"Order","orderNumber":"A-77120",
                "orderStatus":"http://schema.org/OrderInTransit"}}}}
            </script></head><body>Tracking number 123456789012</body></html>"#
        );
        let s = find("Your order", Some(&html), "Tracking number 123456789012").unwrap();
        assert_eq!(number(&s), UPS);
        assert_eq!(s.carrier, Some(Carrier::Ups));
        assert_eq!(s.order_number.as_deref(), Some("A-77120"));
        assert_eq!(s.status, Some(ShipmentStatus::Shipped));
    }

    #[test]
    fn markup_inside_a_graph_or_list_counts() {
        let html = format!(
            r#"<script type="application/ld+json">{{"@graph":[{{"@type":"Order"}},
               {{"@type":["ParcelDelivery"],"trackingNumber":"{USPS}",
                 "deliveryStatus":{{"@type":"DeliveryEvent","name":"Delivered"}}}}]}}</script>"#
        );
        let s = find("", Some(&html), "").unwrap();
        assert_eq!(s.carrier, Some(Carrier::Usps));
        assert_eq!(s.status, Some(ShipmentStatus::Delivered));
    }

    #[test]
    fn only_a_script_tag_says_where_markup_is() {
        // The words in the text before the real script don't hide it.
        let html = format!(
            r#"<p>We send application/ld+json markup.</p><script>var x = 1;</script>
               <script type="application/ld+json">{{"@type":"ParcelDelivery","trackingNumber":"{UPS}"}}</script>"#
        );
        assert_eq!(number(&find("", Some(&html), "").unwrap()), UPS);
    }

    #[test]
    fn broken_markup_falls_back_to_the_text() {
        let html = r#"<script type="application/ld+json">{ not json</script>"#;
        let s = find("", Some(html), &format!("Tracking: {USPS}")).unwrap();
        assert_eq!(number(&s), USPS);
    }

    #[test]
    fn amazons_tracker_link_is_rebuilt_on_amazon() {
        // As Amazon sends it: its own redirect around the tracker.
        let inner = "https://www.amazon.com/progress-tracker/package?_encoding=UTF8&orderId=111-0000000-0000001&packageIndex=0&shipmentId=Ab12Cd34E&vt=xyz&ref_=trk";
        let redirect = format!(
            "https://www.amazon.com/gp/r.html?C=1&K=2&R=3&U={}&H=4",
            percent_encoding::utf8_percent_encode(inner, percent_encoding::NON_ALPHANUMERIC)
        );
        let html = format!(
            r#"<p>Order # 111-0000000-0000001</p><a href="{}">Track package</a>"#,
            redirect.replace('&', "&amp;")
        );
        let s = find(
            "Shipped: \"Linen planner\"",
            Some(&html),
            "Order # 111-0000000-0000001\nTrack package",
        )
        .unwrap();
        assert_eq!(s.tracking_number, None);
        assert_eq!(s.carrier, Some(Carrier::Amazon));
        assert_eq!(
            s.track_url.as_deref(),
            Some("https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Ab12Cd34E&packageIndex=0")
        );
        assert_eq!(s.status, Some(ShipmentStatus::Shipped));
        assert_eq!(s.order_number.as_deref(), Some("111-0000000-0000001"));
    }

    #[test]
    fn only_amazons_own_hosts_count() {
        for href in [
            "https://www.amazon.example/progress-tracker/package?orderId=1",
            "https://amazon.com.x.example/progress-tracker/package?orderId=1",
            "http://www.amazon.com/progress-tracker/package?orderId=1",
            // A redirect to somewhere else.
            "https://www.amazon.com/gp/r.html?U=https%3A%2F%2Fx.example%2Fprogress-tracker%2Fpackage%3ForderId%3D1",
            // No order to track.
            "https://www.amazon.com/progress-tracker/package?orderId=%3Cb%3E",
        ] {
            let html = format!(r#"<a href="{href}">Track package</a>"#);
            assert_eq!(find("Shipped", Some(&html), ""), None, "{href}");
        }
    }

    #[test]
    fn a_number_wins_over_amazons_link_when_its_carrier_is_known() {
        let html =
            r#"<a href="https://www.amazon.com/progress-tracker/package?orderId=1-2">Track</a>"#;
        let s = find("", Some(html), &format!("Tracking number: {UPS}")).unwrap();
        assert_eq!(s.carrier, Some(Carrier::Ups));
        let unknown = find("", Some(html), "Tracking number: 123456789012").unwrap();
        assert_eq!(unknown.carrier, Some(Carrier::Amazon));
        assert_eq!(number(&unknown), "123456789012");
    }

    #[test]
    fn a_shopify_email_gives_the_item_its_picture_and_the_order_link() {
        // Shaped like Shopify's shipping emails; store and items made up.
        let html = format!(
            r#"<p>Order #PL-20417</p>
            <a class="button__text" href="https://shop.paperleaf.example/_t/c/v3/AAB1?x=1&amp;y=2">View your order</a>
            <a href="https://shop.paperleaf.example/">Visit our store</a>
            <p>USPS tracking number: <a href="https://shop.paperleaf.example/_t/c/v3/AAB2">{USPS}</a></p>
            <img src="https://cdn.shop.example/files/planner.png" class="order-list__product-image" alt="">
            <span class="order-list__item-title">Linen planner&nbsp;&#215;&nbsp;1</span><br>
            <img src="https://cdn.shop.example/files/pen.png" class="order-list__product-image" alt="">
            <span class="order-list__item-title">Brass pen &times; 2</span>"#
        );
        let s = find(
            "A shipment from order #PL-20417 is on the way",
            Some(&html),
            &crate::gmail::parse::html_to_text(&html),
        )
        .unwrap();
        assert_eq!(number(&s), USPS);
        assert_eq!(s.order_number.as_deref(), Some("PL-20417"));
        assert_eq!(
            s.order_url.as_deref(),
            Some("https://shop.paperleaf.example/_t/c/v3/AAB1?x=1&y=2")
        );
        assert_eq!(s.item.as_deref(), Some("Linen planner"));
        assert_eq!(s.more_items, 1);
        assert_eq!(
            s.image_source.as_deref(),
            Some("https://cdn.shop.example/files/planner.png")
        );
        // The picture is never sent as the email gave it.
        assert_eq!(s.image, None);
    }

    #[test]
    fn amazons_order_page_item_and_picture() {
        let html = r#"<a href="https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&amp;shipmentId=Ab1">Track package</a>
            <a href="https://www.amazon.com/dp/B000000"><img src="https://m.media-amazon.com/images/I/41abc.jpg" alt="Linen planner, A5"></a>"#;
        let s = find(
            "Shipped: \"Linen planner, A5...\"",
            Some(html),
            "Order #999-1",
        )
        .unwrap();
        // The tracker's order, which View order opens, not another one.
        assert_eq!(s.order_number.as_deref(), Some("111-0000000-0000001"));
        assert_eq!(
            s.order_url.as_deref(),
            Some(
                "https://www.amazon.com/gp/your-account/order-details?orderID=111-0000000-0000001"
            )
        );
        assert_eq!(s.item.as_deref(), Some("Linen planner, A5..."));
        assert_eq!(
            s.image_source.as_deref(),
            Some("https://m.media-amazon.com/images/I/41abc.jpg")
        );
    }

    #[test]
    fn a_picture_with_alt_text_names_the_item_when_nothing_else_does() {
        let html = format!(
            r#"<a href="https://x.example/r/1"><span>View order</span><!--[if mso]>x<![endif]--></a>
               <p>USPS tracking number: {USPS}</p>
               <img src="https://i.etsystatic.com/1/il_600x600.1.jpg" alt="Hand-thrown mug &amp; saucer">"#
        );
        let s = find(
            "Your order has been delivered",
            Some(&html),
            &format!("USPS tracking number: {USPS}"),
        )
        .unwrap();
        assert_eq!(s.item.as_deref(), Some("Hand-thrown mug & saucer"));
        assert_eq!(s.order_url.as_deref(), Some("https://x.example/r/1"));
    }

    #[test]
    fn markup_names_the_items() {
        let html = format!(
            r#"<script type="application/ld+json">{{"@type":"ParcelDelivery","trackingNumber":"{UPS}",
               "itemShipped":[{{"@type":"Product","name":"Linen planner","image":"https://img.x.example/p.png"}},
                              {{"@type":"Product","name":"Brass pen"}}]}}</script>"#
        );
        let s = find("", Some(&html), "").unwrap();
        assert_eq!(s.item.as_deref(), Some("Linen planner"));
        assert_eq!(s.more_items, 1);
        // Not an `<img>` in the email: see the test below.
        assert_eq!(s.image_source, None);
    }

    #[test]
    fn only_a_web_link_labeled_as_the_order_is_taken() {
        for (href, label) in [
            ("http://x.example/o", "View your order"),
            ("javascript:alert(1)", "View your order"),
            ("https://x.example/o", "View your order history and more"),
            ("https://x.example/o", "Order now"),
        ] {
            let html = format!(r#"<a href="{href}">{label}</a><p>Tracking: {USPS}</p>"#);
            let s = find("", Some(&html), &format!("Tracking: {USPS}")).unwrap();
            assert_eq!(s.order_url, None, "{href} {label}");
        }
    }

    #[test]
    fn hidden_characters_before_a_number_are_skipped() {
        let s = find(
            "",
            None,
            &format!("Tracking Number\n[\u{200b}\u{200b}{USPS}](https://x.example/t)"),
        )
        .unwrap();
        assert_eq!(number(&s), USPS);
    }

    #[test]
    fn a_long_item_name_is_cut() {
        let long = "Planner ".repeat(30);
        let s = find(
            &format!("Shipped: \"{long}\""),
            Some(r#"<a href="https://www.amazon.com/progress-tracker/package?orderId=1-2">x</a>"#),
            "",
        )
        .unwrap();
        let item = s.item.unwrap();
        assert!(
            item.chars().count() <= ITEM_LIMIT && item.ends_with('…'),
            "{item}"
        );
    }

    #[test]
    fn a_script_of_another_type_is_not_markup() {
        let html = format!(
            r#"<script type="text/plain" data-format="application/ld+json">{{"@type":"ParcelDelivery","trackingNumber":"{UPS}"}}</script>"#
        );
        assert_eq!(find("", Some(&html), ""), None);
    }

    #[test]
    fn the_order_link_loses_its_tracking_parameters() {
        let html = format!(
            r#"<a href="https://shop.x.example/o/1?key=abc&amp;utm_source=email&amp;fbclid=123">View your order</a><p>Tracking: {USPS}</p>"#
        );
        let s = find("", Some(&html), &format!("Tracking: {USPS}")).unwrap();
        assert_eq!(
            s.order_url.as_deref(),
            Some("https://shop.x.example/o/1?key=abc")
        );
    }

    #[test]
    fn a_markup_picture_counts_only_when_the_email_shows_it() {
        let markup = format!(
            r#"<script type="application/ld+json">{{"@type":"ParcelDelivery","trackingNumber":"{UPS}",
               "itemShipped":{{"name":"Linen planner","image":"https://img.x.example/p.png"}}}}</script>"#
        );
        let hidden = find("", Some(&markup), "").unwrap();
        assert_eq!(hidden.image_source, None);
        let shown = format!(r#"{markup}<img src="https://img.x.example/p.png">"#);
        assert_eq!(
            find("", Some(&shown), "").unwrap().image_source.as_deref(),
            Some("https://img.x.example/p.png")
        );
    }

    #[test]
    fn many_ampersands_are_read_once() {
        let text = "&".repeat(100_000);
        assert_eq!(numeric_entities(&text), text);
        assert_eq!(numeric_entities("a &#215; b &x; &times;"), "a × b &x; ×");
    }

    #[test]
    fn statuses_from_the_subject() {
        assert_eq!(
            status_from_subject("Out for delivery: your package"),
            Some(ShipmentStatus::OutForDelivery)
        );
        assert_eq!(
            status_from_subject("Delivered: 2 items"),
            Some(ShipmentStatus::Delivered)
        );
        assert_eq!(
            status_from_subject("Your package will be delivered Friday"),
            None
        );
        assert_eq!(
            status_from_subject("Your order has shipped"),
            Some(ShipmentStatus::Shipped)
        );
        assert_eq!(status_from_subject("Your order hasn't shipped yet"), None);
        assert_eq!(
            status_from_subject("Your order hasn\u{2019}t shipped"),
            None
        );
        assert_eq!(status_from_subject("Not yet shipped"), None);
        assert_eq!(
            status_from_subject("Your package hasn't been delivered"),
            None
        );
        assert_eq!(
            status_from_subject("Shipped: \"Delivered with Care\""),
            Some(ShipmentStatus::Shipped)
        );
        assert_eq!(status_from_subject("Thanks for your order"), None);
    }

    #[test]
    fn order_numbers_need_a_digit_and_a_word_of_their_own() {
        assert_eq!(
            order_number_in("Order number: A-1042."),
            Some("A-1042".into())
        );
        assert_eq!(order_number_in("Order no. 55120"), Some("55120".into()));
        assert_eq!(order_number_in("Order No77881"), Some("No77881".into()));
        assert_eq!(order_number_in("Your order is on the way"), None);
        assert_eq!(order_number_in("Reorder 12345 today"), None);
    }

    #[test]
    fn spaced_numbers_are_joined_and_odd_text_is_safe() {
        assert_eq!(
            plausible_number("9400 1000 0000 0000 0000 17"),
            Some(USPS.into())
        );
        assert_eq!(plausible_number("12345678<script>"), None);
        // Non-ASCII text around the word doesn't split a character.
        assert_eq!(
            number(&find("", None, &format!("é Tracking: {USPS} é")).unwrap()),
            USPS
        );
        assert_eq!(find("", None, &"tracking é order ✈︎ ".repeat(30)), None);
        assert_eq!(
            find("", Some("<script type=\"application/ld+json\""), ""),
            None
        );
        assert_eq!(find("", Some("<a href=\"https://www.amazon.com"), ""), None);
    }
}
