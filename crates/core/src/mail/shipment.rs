//! Shipments: a package an email says is on its way, or an order it
//! confirms, for the card at the top of the email. Found on this computer:
//! schema.org markup when the store adds it (a `ParcelDelivery` or an
//! `Order`, in JSON-LD or microdata), otherwise a number labeled as the
//! tracking number ("Tracking number: …", "tracking #…", "Tracking: …"),
//! or, for Amazon, which gives no number, the link to its own package
//! tracker. The account's other cached emails about the same package fill
//! the card in (`join`). No carrier or store is ever asked for the status.
//!
//! "Track package" opens a page the app builds: the carrier's tracking page
//! for the number, or Amazon's tracker on Amazon's own address. Only when
//! the carrier can't be told does it open the email's own link labeled as
//! tracking (https only, through `links::target`), and the button names its
//! site, as "View order" does. No card shows in Spam or Trash, where a
//! delivery notice is likely a fake one.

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
    CanadaPost,
    RoyalMail,
    Ontrac,
    AustraliaPost,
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
            Carrier::CanadaPost => format!(
                "https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor={number}"
            ),
            Carrier::RoyalMail => {
                format!("https://www.royalmail.com/track-your-item#/tracking-results/{number}")
            }
            Carrier::Ontrac => format!("https://www.ontrac.com/tracking/?number={number}"),
            Carrier::AustraliaPost => {
                format!("https://auspost.com.au/mypost/track/details/{number}")
            }
            Carrier::Amazon => return None,
        })
    }
}

/// Every carrier but Amazon, which is never named or numbered.
const NAMED_CARRIERS: [Carrier; 8] = [
    Carrier::Usps,
    Carrier::Ups,
    Carrier::Fedex,
    Carrier::Dhl,
    Carrier::CanadaPost,
    Carrier::RoyalMail,
    Carrier::Ontrac,
    Carrier::AustraliaPost,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShipmentStatus {
    /// An order confirmed but not yet shipped: only from the store's
    /// markup, so a receipt without it gets no card.
    Ordered,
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
    /// The page "Track package" opens: the carrier's, built from the
    /// number, or, when the carrier isn't known, the email's own tracking
    /// link (`track_from_email`).
    pub track_url: Option<String>,
    /// Whether `track_url` is the email's own link, so the button says
    /// which site it opens, as "View order" does.
    pub track_from_email: bool,
    pub status: Option<ShipmentStatus>,
    pub order_number: Option<String>,
    /// The store's page for the order: built on Amazon's own site from its
    /// order number, or the email's own "View your order" link.
    pub order_url: Option<String>,
    /// What was shipped, as the email names it (the first item).
    pub item: Option<String>,
    /// How many more items the email lists.
    pub more_items: u32,
    /// The store, as its markup names it (the seller or merchant).
    pub store: Option<String>,
    /// The latest expected delivery day the store's markup gives, as
    /// `YYYY-MM-DD`; the reader leaves it out once it has passed or the
    /// package is delivered.
    pub expected: Option<String>,
    /// How many emails the card was built from: this one, and those in the
    /// same account about the same package or order (`join`).
    pub emails: u32,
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
    let amazon = html.and_then(amazon_tracker);
    // A "Shipping number" is read only when nothing better is there: no
    // tracking number and no Amazon tracker, whose link it would replace.
    let number = marked
        .as_ref()
        .and_then(|m| m.tracking_number.clone())
        .or_else(|| number_after_tracking(text))
        .or_else(|| {
            amazon
                .is_none()
                .then(|| number_after_shipping(text))
                .flatten()
        });
    let has_tracker = amazon.is_some();
    let markup_status = marked.as_ref().and_then(|m| m.status);
    // An order confirmation has no number yet: only the store's markup
    // saying so makes a card of it.
    let ordered = markup_status == Some(ShipmentStatus::Ordered);
    if number.is_none() && amazon.is_none() && !ordered {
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
    // A carrier the app can't build a page for: the email's own tracking
    // link, if it has one, with its site shown on the button.
    let email_track = if track_url.is_none() {
        scan.track_link()
    } else {
        None
    };
    let track_from_email = email_track.is_some();
    let track_url = track_url.or(email_track);
    // A number or a package tracker means it has shipped, whatever the
    // order's markup says.
    let status = markup_status
        .filter(|s| !(*s == ShipmentStatus::Ordered && (number.is_some() || has_tracker)))
        .or_else(|| status_from_subject(subject));
    let (store, expected) = marked
        .as_ref()
        .map(|m| (m.store.clone(), m.expected.clone()))
        .unwrap_or_default();
    // The order the buttons open is the one the card names: Amazon's
    // tracker gives the link, so its order wins over the markup's.
    let order_number = amazon_order
        .clone()
        .or_else(|| marked.and_then(|m| m.order_number))
        .or_else(|| order_number_in(subject).or_else(|| order_number_in(text)));
    Some(Shipment {
        tracking_number: number,
        carrier,
        track_url,
        track_from_email,
        status,
        order_number,
        order_url,
        item,
        more_items,
        store,
        expected,
        emails: 1,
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

/// How far either side of an email the app looks for others about the
/// same package or order: 120 days.
const JOIN_WINDOW_MS: i64 = 120 * 24 * 60 * 60 * 1000;

/// Most other emails read for one card in each round, newest first.
const JOIN_LIMIT: u32 = 20;

/// Most emails whose bodies are searched for the numbers in each round:
/// those nearest the opened email in time, so the database is held for a
/// bounded time however many order and delivery emails the account has.
const JOIN_SCAN: u32 = 200;

/// Shortest order number that joins emails on its own, so a short number
/// that turns up in an unrelated email's markup can't.
const JOIN_ORDER_MIN: usize = 6;

/// The card for `message`, built from it and the other emails in its
/// account about the same package: the same tracking number, or the same
/// order where one side has no tracking number yet ("ordered", then
/// "shipped", then "delivered" in separate conversations). Only emails
/// whose bodies are cached take part, and none in Spam, Trash, Drafts or
/// Sent. Two rounds, so an order confirmation finds the shipping email
/// by its order, and then the delivery email by the tracking number that
/// gave. The database is taken only to read and let go before the emails
/// are read.
pub fn join(db: &crate::db::Db, message: MessageId, shipment: Shipment) -> Result<Shipment> {
    let (account, date): (crate::model::AccountId, i64) = db.conn().query_row(
        "SELECT account_id, internal_date FROM messages WHERE id = ?1",
        [message],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    // Every email read so far, parsed once, and whether it has joined. One
    // that didn't match in a round is compared again once the card knows
    // more (a tracking number learned from another email).
    let mut read: Vec<(MessageId, i64, Option<Shipment>, bool)> = Vec::new();
    let mut searched = Keys::default();
    let mut card = shipment.clone();
    for _ in 0..2 {
        let keys = join_keys(&card).without(&searched);
        if keys.is_empty() {
            break;
        }
        searched.add(&keys);
        let found = related(&db.conn(), account, message, date, &keys)?;
        for (id, when, subject, body) in found {
            if !read.iter().any(|(seen, ..)| *seen == id) {
                read.push((id, when, from_body(&subject, &body), false));
            }
        }
        // An email naming no package whose order shipped as more than one
        // package can't say which is its own: it keeps its own card. Checked
        // before joining, as joining one package would hide the other.
        if package_id(&shipment).is_none() {
            let packages: std::collections::HashSet<&String> = read
                .iter()
                .filter_map(|(_, _, other, _)| other.as_ref())
                .filter(|o| same_package(&shipment, o))
                .filter_map(package_id)
                .collect();
            if packages.len() > 1 {
                return Ok(shipment);
            }
        }
        loop {
            let next = read.iter().position(|(_, _, other, joined)| {
                !joined && other.as_ref().is_some_and(|o| same_package(&card, o))
            });
            let Some(i) = next else { break };
            read[i].3 = true;
            let others: Vec<(i64, Shipment)> = read
                .iter()
                .filter(|(.., joined)| *joined)
                .filter_map(|(_, when, other, _)| other.clone().map(|o| (*when, o)))
                .collect();
            card = merge(&shipment, date, &others);
        }
    }
    Ok(card)
}

/// What the emails about a package are searched for: its tracking number
/// (found however its letters' case and spaces are written) and its order
/// number (found exactly as written).
#[derive(Default)]
struct Keys {
    tracking: Vec<String>,
    orders: Vec<String>,
}

impl Keys {
    fn is_empty(&self) -> bool {
        self.tracking.is_empty() && self.orders.is_empty()
    }
    fn without(self, done: &Keys) -> Keys {
        Keys {
            tracking: self
                .tracking
                .into_iter()
                .filter(|k| !done.tracking.contains(k))
                .collect(),
            orders: self
                .orders
                .into_iter()
                .filter(|k| !done.orders.contains(k))
                .collect(),
        }
    }
    fn add(&mut self, more: &Keys) {
        self.tracking.extend(more.tracking.iter().cloned());
        self.orders.extend(more.orders.iter().cloned());
    }
}

/// What another email about the same package would hold: the tracking
/// number, and the order number when it's long enough to tell orders apart.
fn join_keys(s: &Shipment) -> Keys {
    Keys {
        tracking: s.tracking_number.iter().cloned().collect(),
        orders: s
            .order_number
            .iter()
            .filter(|o| o.len() >= JOIN_ORDER_MIN)
            .cloned()
            .collect(),
    }
}

/// Words, one of which the subject of an email about an order or a package
/// holds ("Your order has shipped", "Delivered: …", "Out for delivery",
/// "Your parcel is on its way"). Only those emails' bodies are read, so a
/// large cache isn't read through while the database is held.
const JOIN_SUBJECT_WORDS: &[&str] = &[
    "order",
    "ship",
    "deliver",
    "package",
    "parcel",
    "track",
    "arriv",
    "on its way",
    "on the way",
    "dispatch",
];

/// Cached emails in `account` near `date` (other than `message`, and none
/// in Spam, Trash, Drafts or Sent) whose subject reads as about an order or
/// a package (`JOIN_SUBJECT_WORDS`), of the `JOIN_SCAN` nearest such with a
/// cached body, and whose subject or body holds one of `keys`, newest
/// first.
#[allow(clippy::type_complexity)]
fn related(
    conn: &Connection,
    account: crate::model::AccountId,
    message: MessageId,
    date: i64,
    keys: &Keys,
) -> Result<Vec<(MessageId, i64, String, StoredBody)>> {
    use rusqlite::types::Value as Sql;
    // A tracking number is kept in capitals without spaces
    // (`plausible_number`, `groups_at`), so the text is compared the
    // same way, without the spaces a number's groups may be written with;
    // an order number as written.
    let squeezed = |col: &str| {
        format!(
            "replace(replace(replace(replace(upper(coalesce({col}, '')), ' ', ''), \
             char(160), ''), char(8201), ''), char(8239), '')"
        )
    };
    let tracking = keys.tracking.iter().enumerate().map(|(i, _)| {
        let k = i + 5;
        format!(
            "instr({}, ?{k}) OR instr({}, ?{k}) OR instr({}, ?{k})",
            squeezed("b.html"),
            squeezed("b.text"),
            squeezed("m.subject")
        )
    });
    let orders = keys.orders.iter().enumerate().map(|(i, _)| {
        let k = i + 5 + keys.tracking.len();
        format!("instr(b.html, ?{k}) OR instr(b.text, ?{k}) OR instr(m.subject, ?{k})")
    });
    let holds = tracking.chain(orders).collect::<Vec<_>>().join(" OR ");
    let about = JOIN_SUBJECT_WORDS
        .iter()
        .map(|w| format!("m.subject LIKE '%{w}%'"))
        .collect::<Vec<_>>()
        .join(" OR ");
    // First the nearest emails that may be about the package (by date,
    // through `messages_by_account_date`), then their bodies.
    let sql = format!(
        "WITH near AS (
           SELECT m.id FROM messages m
           WHERE m.account_id = ?1 AND m.id != ?2
             AND m.internal_date BETWEEN ?3 - {JOIN_WINDOW_MS} AND ?3 + {JOIN_WINDOW_MS}
             AND ({about})
             AND EXISTS (SELECT 1 FROM message_bodies b WHERE b.message_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                             WHERE ml.message_id = m.id AND l.kind = 'system'
                               AND l.gmail_label_id IN ('SPAM', 'TRASH', 'DRAFT', 'SENT'))
           ORDER BY abs(m.internal_date - ?3), m.id DESC LIMIT {JOIN_SCAN})
         SELECT m.id, m.internal_date, m.subject, b.html, b.text
         FROM near JOIN messages m ON m.id = near.id
           JOIN message_bodies b ON b.message_id = m.id
         WHERE {holds}
         ORDER BY m.internal_date DESC, m.id DESC LIMIT ?4"
    );
    let mut values = vec![
        Sql::Integer(account.0),
        Sql::Integer(message.0),
        Sql::Integer(date),
        Sql::Integer(i64::from(JOIN_LIMIT)),
    ];
    values.extend(
        keys.tracking
            .iter()
            .chain(&keys.orders)
            .map(|k| Sql::Text(k.clone())),
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(rusqlite::params_from_iter(values), |r| {
        Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            StoredBody {
                html: r.get(3)?,
                text: r.get(4)?,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// What tells one package from another: its tracking number, or, for
/// Amazon, whose emails give none, its tracker link (order, shipment and
/// package).
fn package_id(s: &Shipment) -> Option<&String> {
    s.tracking_number.as_ref().or_else(|| {
        (s.carrier == Some(Carrier::Amazon))
            .then_some(s.track_url.as_ref())
            .flatten()
    })
}

/// Whether two emails' cards are about one package: the same package
/// (`package_id`), or the same order (long enough, written the same, from
/// the same store when both name one) where one of them doesn't name its
/// package yet, since an order can ship as several packages.
fn same_package(a: &Shipment, b: &Shipment) -> bool {
    if let (Some(x), Some(y)) = (package_id(a), package_id(b)) {
        return x == y;
    }
    let same_order = match (&a.order_number, &b.order_number) {
        (Some(x), Some(y)) => x.len() >= JOIN_ORDER_MIN && x == y,
        _ => false,
    };
    let same_store = match (&a.store, &b.store) {
        (Some(x), Some(y)) => x.to_lowercase() == y.to_lowercase(),
        _ => true,
    };
    same_order && same_store
}

fn rank(status: ShipmentStatus) -> u8 {
    match status {
        ShipmentStatus::Ordered => 0,
        ShipmentStatus::Shipped => 1,
        ShipmentStatus::OutForDelivery => 2,
        ShipmentStatus::Delivered => 3,
    }
}

/// The opened email's card with what the others add: the furthest status
/// any of them gives, the newest expected day, and the tracking number,
/// carrier, store, order and item where the opened email lacks them. The
/// item's picture stays the opened email's own, as its images allow.
fn merge(this: &Shipment, date: i64, others: &[(i64, Shipment)]) -> Shipment {
    let mut card = this.clone();
    // An email that names no package, joined by its order to emails about
    // more than one package (an order shipped in parts), can't say which
    // is its own: it keeps its own card.
    let packages: std::collections::HashSet<&String> =
        others.iter().filter_map(|(_, s)| package_id(s)).collect();
    if others.is_empty() || (package_id(this).is_none() && packages.len() > 1) {
        return card;
    }
    let mut newest: Vec<&(i64, Shipment)> = others.iter().collect();
    newest.sort_by_key(|x| std::cmp::Reverse(x.0));
    let all = || std::iter::once(this).chain(newest.iter().map(|(_, s)| s));
    card.emails = u32::try_from(others.len() + 1).unwrap_or(u32::MAX);
    card.status = all().filter_map(|s| s.status).max_by_key(|s| rank(*s));
    // The newest email that gives a day knows best when it comes.
    let by_date = {
        let mut dated: Vec<(i64, &Shipment)> = newest.iter().map(|(d, s)| (*d, s)).collect();
        dated.push((date, this));
        dated.sort_by_key(|x| std::cmp::Reverse(x.0));
        dated
    };
    card.expected = by_date.iter().find_map(|(_, s)| s.expected.clone());
    if package_id(&card).is_none() {
        // The others are about one package (checked above): take it.
        if let Some((_, s)) = newest.iter().find(|(_, s)| package_id(s).is_some()) {
            card.tracking_number = s.tracking_number.clone();
            card.carrier = s.carrier;
            card.track_url = s.track_url.clone();
            card.track_from_email = s.track_from_email;
        }
    }
    // Of the emails about this package that have a link, a page the app
    // builds for the carrier wins over an email's own link, and then the
    // newest.
    let linked = by_date
        .iter()
        .filter(|(_, s)| s.track_url.is_some() && s.tracking_number == card.tracking_number);
    if let Some((_, s)) = linked.max_by_key(|(d, s)| (!s.track_from_email, *d)) {
        card.carrier = s.carrier.or(card.carrier);
        card.track_url = s.track_url.clone();
        card.track_from_email = s.track_from_email;
    }
    let fill =
        |pick: &dyn Fn(&Shipment) -> Option<String>| newest.iter().find_map(|(_, s)| pick(s));
    card.store = card.store.clone().or_else(|| fill(&|s| s.store.clone()));
    // The order's number and its link go together, so "View order" opens
    // the order the card names.
    if card.order_number.is_none() {
        if let Some((_, s)) = newest.iter().find(|(_, s)| s.order_number.is_some()) {
            card.order_number = s.order_number.clone();
            card.order_url = s.order_url.clone();
        }
    } else if card.order_url.is_none() {
        card.order_url = newest
            .iter()
            .find(|(_, s)| s.order_number == card.order_number && s.order_url.is_some())
            .and_then(|(_, s)| s.order_url.clone());
    }
    if card.item.is_none() {
        if let Some((_, s)) = newest.iter().find(|(_, s)| s.item.is_some()) {
            card.item = s.item.clone();
            card.more_items = s.more_items;
        }
    }
    card
}

/// The shipment in a message's body (`find`, with the text taken from the
/// plain part, or the HTML's text).
pub fn from_body(subject: &str, body: &StoredBody) -> Option<Shipment> {
    let html = body.html.as_deref().filter(|h| !h.trim().is_empty());
    // The text kept for an email with only an HTML part is that HTML's text
    // on one line (`parse::extract_body`), which would join a number to
    // what the next paragraph starts with. Read from the HTML with its
    // lines kept instead. A plain part of its own, even on one line, is
    // read as it is.
    let text = match (&body.text, html) {
        (Some(text), Some(html))
            if !text.contains('\n') && *text == crate::gmail::parse::html_to_text(html) =>
        {
            text_with_lines(html)
        }
        (Some(text), _) if !text.trim().is_empty() => text.clone(),
        (_, Some(html)) => text_with_lines(html),
        _ => String::new(),
    };
    find(subject, html, &text)
}

/// An HTML part's text, as `parse::html_to_text` gives it but with a line
/// break where each tag was, so text in different elements stays apart.
fn text_with_lines(html: &str) -> String {
    const MARK: char = '\u{e000}';
    let marked = html.replace('<', &format!("{MARK}<"));
    crate::gmail::parse::html_to_text(&marked)
        .split(MARK)
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// What the store's markup says: a `ParcelDelivery`, or an `Order`, in
/// its JSON-LD or, without that, its microdata.
struct Marked {
    tracking_number: Option<String>,
    carrier: Option<Carrier>,
    status: Option<ShipmentStatus>,
    order_number: Option<String>,
    /// The first item's name and picture, and how many.
    item: Option<String>,
    image: Option<String>,
    items: u32,
    store: Option<String>,
    expected: Option<String>,
}

/// The shipment in the email's markup: JSON-LD first, microdata when the
/// JSON-LD has none.
fn from_markup(html: &str) -> Option<Marked> {
    // Markup that makes a card on its own: a parcel with a number, or an
    // order being processed.
    let makes_card =
        |m: &Marked| m.tracking_number.is_some() || m.status == Some(ShipmentStatus::Ordered);
    let ld = marked_in(&json_ld(html));
    if ld.as_ref().is_some_and(makes_card) {
        return ld;
    }
    let md = marked_in(&microdata(html));
    if md.as_ref().is_some_and(makes_card) {
        return md;
    }
    ld.or(md)
}

/// The email's `<script type="application/ld+json">` blocks, read.
fn json_ld(html: &str) -> Vec<Value> {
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
        .collect()
}

/// The email's schema.org microdata (`itemscope`, `itemtype`, `itemprop`),
/// as JSON-LD would give it: each item an object with its `@type` and its
/// properties, a property that repeats as an array.
fn microdata(html: &str) -> Vec<Value> {
    use lol_html::{doc_text, element, rewrite_str, RewriteStrSettings};
    use serde_json::Map;
    use std::cell::RefCell;
    use std::rc::Rc;

    /// Most items and properties read from one email, most open at once,
    /// longest property text, and longest name or type kept: the email is
    /// someone else's, so what it can make the app build is bounded.
    const MAX_NODES: usize = 400;
    const MAX_DEPTH: usize = 12;
    const MAX_TEXT: usize = 300;
    const MAX_NAME: usize = 100;
    /// Most elements open at once: past it the email is nested beyond any
    /// store's, and its microdata is dropped.
    const MAX_OPEN: usize = 256;

    enum Frame {
        Item(Map<String, Value>),
        Text(String),
        /// An item past the limits: what's inside it goes nowhere.
        Skipped,
    }
    /// An open element, with the microdata it holds, if any.
    struct Open {
        id: usize,
        tag: String,
        prop: Option<String>,
        frame: Option<Frame>,
    }
    #[derive(Default)]
    struct State {
        open: Vec<Open>,
        next: usize,
        nodes: usize,
        roots: Vec<Value>,
        gave_up: bool,
    }
    impl State {
        fn frames(&self) -> usize {
            self.open.iter().filter(|o| o.frame.is_some()).count()
        }
        fn room(&self) -> bool {
            self.nodes < MAX_NODES && self.frames() < MAX_DEPTH
        }
        /// The innermost item a value goes to: `None` inside a skipped item
        /// or outside every item.
        fn parent(&mut self) -> Option<Option<&mut Map<String, Value>>> {
            for o in self.open.iter_mut().rev() {
                match &mut o.frame {
                    Some(Frame::Item(map)) => return Some(Some(map)),
                    Some(Frame::Skipped) => return None,
                    _ => {}
                }
            }
            Some(None)
        }
        fn give(&mut self, prop: Option<&str>, value: Value) {
            let is_item = value.is_object();
            match (prop, self.parent()) {
                (Some(name), Some(Some(parent))) => match parent.get_mut(name) {
                    Some(Value::Array(all)) => all.push(value),
                    Some(one) => *one = Value::Array(vec![one.take(), value]),
                    None => {
                        parent.insert(name.to_string(), value);
                    }
                },
                (_, Some(None)) if is_item => self.roots.push(value),
                _ => {}
            }
        }
        /// Closes the element at `at` and everything open inside it,
        /// innermost first, each giving its value to the item around it.
        fn close_from(&mut self, at: usize) {
            while self.open.len() > at {
                let Some(done) = self.open.pop() else { return };
                let value = match done.frame {
                    Some(Frame::Item(map)) => Value::Object(map),
                    Some(Frame::Text(text)) => {
                        Value::String(text.split_whitespace().collect::<Vec<_>>().join(" "))
                    }
                    _ => continue,
                };
                self.give(done.prop.as_deref(), value);
            }
        }
        fn close(&mut self, id: usize) {
            if let Some(at) = self.open.iter().rposition(|o| o.id == id) {
                self.close_from(at);
            }
        }
        /// Closes the innermost open `tags` element, unless one of
        /// `stop` comes first: HTML's end tags that an email may leave
        /// out (a new `<li>` ends the last one, a `<div>` ends a `<p>`).
        fn close_open(&mut self, tags: &[&str], stop: &[&str]) {
            for at in (0..self.open.len()).rev() {
                let tag = self.open[at].tag.as_str();
                if tags.contains(&tag) {
                    self.close_from(at);
                    return;
                }
                if stop.contains(&tag) {
                    return;
                }
            }
        }
        /// A start tag closes what HTML says it closes.
        fn implied_close(&mut self, tag: &str) {
            const CLOSES_P: &[&str] = &[
                "address",
                "article",
                "aside",
                "blockquote",
                "details",
                "dialog",
                "div",
                "dl",
                "dd",
                "dt",
                "fieldset",
                "figcaption",
                "figure",
                "footer",
                "form",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "header",
                "hgroup",
                "hr",
                "li",
                "main",
                "menu",
                "nav",
                "ol",
                "p",
                "pre",
                "search",
                "section",
                "table",
                "ul",
            ];
            const SCOPE: &[&str] = &["table", "td", "th", "caption", "button", "html", "body"];
            if CLOSES_P.contains(&tag) {
                self.close_open(&["p"], SCOPE);
            }
            match tag {
                "li" => self.close_open(&["li"], &["ul", "ol", "menu", "table"]),
                "dt" | "dd" => self.close_open(&["dt", "dd"], &["dl", "table"]),
                "td" | "th" => self.close_open(&["td", "th"], &["tr", "table"]),
                "tr" => self.close_open(&["tr"], &["table", "tbody", "thead", "tfoot"]),
                "tbody" | "thead" | "tfoot" => {
                    self.close_open(&["tbody", "thead", "tfoot"], &["table"])
                }
                "option" => self.close_open(&["option"], &["select", "datalist"]),
                "optgroup" => {
                    self.close_open(&["option"], &["optgroup", "select"]);
                    self.close_open(&["optgroup"], &["select"]);
                }
                _ => {}
            }
        }
    }

    let short = |v: String| -> String { v.chars().take(MAX_NAME).collect() };
    let state = Rc::new(RefCell::new(State::default()));
    let on_text = state.clone();
    let _ = rewrite_str(
        html,
        RewriteStrSettings::new()
            .append_element_content_handler(element!("*", |el| {
                if state.borrow().gave_up {
                    return Ok(());
                }
                let tag = el.tag_name().to_ascii_lowercase();
                state.borrow_mut().implied_close(&tag);
                let prop = el
                    .get_attribute("itemprop")
                    .and_then(|p| p.split_whitespace().next().map(str::to_string))
                    .map(short);
                let scope = el.has_attribute("itemscope");
                let void = !el.can_have_content();
                let mut st = state.borrow_mut();
                let frame = if scope {
                    if st.room() {
                        st.nodes += 1;
                        let mut item = Map::new();
                        if let Some(first) = el
                            .get_attribute("itemtype")
                            .and_then(|t| t.split_whitespace().next().map(str::to_string))
                        {
                            item.insert("@type".into(), Value::String(short(first)));
                        }
                        Some(Frame::Item(item))
                    } else {
                        Some(Frame::Skipped)
                    }
                } else if let Some(prop) = prop.as_deref() {
                    let attr = match tag.as_str() {
                        "meta" => "content",
                        "a" | "link" | "area" => "href",
                        "img" | "audio" | "video" | "source" | "iframe" | "embed" => "src",
                        "object" => "data",
                        "time" => "datetime",
                        "data" | "meter" => "value",
                        _ => "content",
                    };
                    match el
                        .get_attribute(attr)
                        .or_else(|| el.get_attribute("content"))
                    {
                        Some(value) => {
                            if st.nodes < MAX_NODES {
                                st.nodes += 1;
                                let value: String = value.chars().take(MAX_TEXT).collect();
                                st.give(Some(prop), Value::String(value));
                            }
                            None
                        }
                        None if !void && st.room() => {
                            st.nodes += 1;
                            Some(Frame::Text(String::new()))
                        }
                        None => None,
                    }
                } else {
                    None
                };
                if void {
                    // A void element (`<img>`, `<meta>`) holds nothing and
                    // has no end tag: an item on it ends at once.
                    if let Some(Frame::Item(map)) = frame {
                        st.give(prop.as_deref(), Value::Object(map));
                    }
                    return Ok(());
                }
                if st.open.len() >= MAX_OPEN {
                    st.gave_up = true;
                    st.open.clear();
                    return Ok(());
                }
                st.next += 1;
                let id = st.next;
                st.open.push(Open {
                    id,
                    tag,
                    prop,
                    frame,
                });
                drop(st);
                if let Some(handlers) = el.end_tag_handlers() {
                    let state = state.clone();
                    let end: lol_html::EndTagHandler<'static> = Box::new(move |_| {
                        state.borrow_mut().close(id);
                        Ok(())
                    });
                    handlers.push(end);
                }
                Ok(())
            }))
            .append_document_content_handler(doc_text!(|t| {
                // Text belongs to the innermost element with microdata on
                // it, when that is a property being read.
                let mut st = on_text.borrow_mut();
                let innermost = st.open.iter_mut().rev().find_map(|o| o.frame.as_mut());
                if let Some(Frame::Text(text)) = innermost {
                    let room = MAX_TEXT.saturating_sub(text.chars().count());
                    text.extend(t.as_str().chars().take(room));
                }
                Ok(())
            })),
    );
    // What the email left open ends with it.
    let mut state = state.borrow_mut();
    if state.gave_up {
        return Vec::new();
    }
    state.close_from(0);
    std::mem::take(&mut state.roots)
}

/// The first `ParcelDelivery` with a tracking number, or else the first
/// `Order`, in these values.
fn marked_in(values: &[Value]) -> Option<Marked> {
    let mut orders = Vec::new();
    for v in values {
        all_of_type(v, "Order", &mut orders);
    }
    if let Some(mut parcel) = values.iter().find_map(parcel_in) {
        // A parcel inside its order (`orderDelivery`) has no `partOfOrder`:
        // it takes that order's number and store, and no other order's.
        let enclosing = orders.iter().find(|o| {
            o.get("orderDelivery")
                .and_then(parcel_in)
                .is_some_and(|p| p.tracking_number == parcel.tracking_number)
        });
        if let Some(order) = enclosing {
            parcel.order_number = parcel.order_number.or_else(|| order_number_of(order));
            parcel.store = parcel.store.or_else(|| store_of(order));
        }
        return Some(parcel);
    }
    let order = *orders.first()?;
    let status = order.get("orderStatus").and_then(status_from_markup);
    let items: Vec<&Value> = ["acceptedOffer", "orderedItem"]
        .iter()
        .filter_map(|k| order.get(*k))
        .flat_map(|v| match v {
            Value::Array(all) => all.iter().collect(),
            one => vec![one],
        })
        .map(|offer| {
            ["itemOffered", "orderedItem"]
                .iter()
                .find_map(|k| offer.get(*k))
                .unwrap_or(offer)
        })
        .collect();
    let (item, image, count) = first_item(&items);
    Some(Marked {
        tracking_number: None,
        carrier: None,
        status,
        order_number: order_number_of(order),
        item,
        image,
        items: count,
        store: store_of(order),
        expected: order.get("orderDelivery").and_then(expected_of),
    })
}

/// Every object of type `name` in a value, in order, looking inside
/// arrays, `@graph` and the other objects it holds (not inside a match).
fn all_of_type<'a>(value: &'a Value, name: &str, found: &mut Vec<&'a Value>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| all_of_type(v, name, found)),
        Value::Object(_) if is_type(value, name) => found.push(value),
        Value::Object(map) => map.values().for_each(|v| all_of_type(v, name, found)),
        _ => {}
    }
}

/// The first `ParcelDelivery` with a tracking number in a value, looking
/// inside arrays, `@graph` and the other objects it holds.
fn parcel_in(value: &Value) -> Option<Marked> {
    match value {
        Value::Array(items) => items.iter().find_map(parcel_in),
        Value::Object(map) => {
            if is_type(value, "ParcelDelivery") {
                if let Some(number) = map
                    .get("trackingNumber")
                    .and_then(text_of)
                    .and_then(|n| plausible_number(&n))
                {
                    let carrier = ["carrier", "provider"]
                        .iter()
                        .filter_map(|k| map.get(*k))
                        .find_map(|c| {
                            text_of(c.get("name").unwrap_or(c))
                                .and_then(|name| carrier_by_name(&name))
                        });
                    let order = map.get("partOfOrder");
                    let status = [
                        map.get("deliveryStatus"),
                        order.and_then(|o| o.get("orderStatus")),
                    ]
                    .into_iter()
                    .flatten()
                    .find_map(status_from_markup)
                    // An order is ordered before it ships: a parcel with a
                    // number has shipped, whatever its order says.
                    .filter(|s| *s != ShipmentStatus::Ordered);
                    let shipped: Vec<&Value> = match map.get("itemShipped") {
                        Some(Value::Array(items)) => items.iter().collect(),
                        Some(item) => vec![item],
                        None => Vec::new(),
                    };
                    let (item, image, items) = first_item(&shipped);
                    return Some(Marked {
                        tracking_number: Some(number),
                        carrier,
                        status,
                        order_number: order.and_then(order_number_of),
                        item,
                        image,
                        items,
                        store: order.and_then(store_of),
                        expected: expected_of(value),
                    });
                }
            }
            map.values().find_map(parcel_in)
        }
        _ => None,
    }
}

/// A markup value as text: a string, or the first of an array (microdata
/// gives every property as an array when it repeats).
fn text_of(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Array(items) => items.first().and_then(text_of),
        _ => None,
    }
}

/// The first item's name and picture, and how many items there are.
fn first_item(items: &[&Value]) -> (Option<String>, Option<String>, u32) {
    let first = items.first();
    let field = |key: &str| first.and_then(|i| i.get(key)).and_then(text_of);
    let image = first
        .and_then(|i| i.get("image"))
        .and_then(|img| text_of(img).or_else(|| img.get("url").and_then(text_of)));
    (
        field("name"),
        image,
        u32::try_from(items.len()).unwrap_or(u32::MAX),
    )
}

fn order_number_of(order: &Value) -> Option<String> {
    order
        .get("orderNumber")
        .and_then(text_of)
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty() && n.len() <= 40)
}

/// Longest store name kept, in characters.
const STORE_LIMIT: usize = 60;

/// The store an order names: its seller, merchant or broker, as a name or
/// an object with one.
fn store_of(order: &Value) -> Option<String> {
    ["seller", "merchant", "broker"]
        .iter()
        .filter_map(|k| order.get(*k))
        .find_map(|v| text_of(v.get("name").unwrap_or(v)))
        .map(|name| plain(&name))
        .filter(|name| !name.is_empty() && name.chars().count() <= STORE_LIMIT)
}

/// A parcel's expected delivery day: the end of the window it gives
/// (`expectedArrivalUntil`), or its start.
fn expected_of(parcel: &Value) -> Option<String> {
    ["expectedArrivalUntil", "expectedArrivalFrom"]
        .iter()
        .filter_map(|k| parcel.get(*k))
        .find_map(|v| text_of(v).and_then(|d| day(&d)))
}

/// The `YYYY-MM-DD` that starts a schema.org date or date and time.
fn day(text: &str) -> Option<String> {
    let d = text.trim().get(..10)?;
    let b = d.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if !(digits(0..4) && b[4] == b'-' && digits(5..7) && b[7] == b'-' && digits(8..10)) {
        return None;
    }
    let year: u32 = d[..4].parse().ok()?;
    let month: u32 = d[5..7].parse().ok()?;
    let date: u32 = d[8..10].parse().ok()?;
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    (1..=days).contains(&date).then(|| d.to_string())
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

/// schema.org's statuses (`OrderProcessing`, `OrderDelivered`,
/// `OrderInTransit`, a `DeliveryEvent`'s name), with or without the
/// `http://schema.org/` before.
fn status_from_markup(value: &Value) -> Option<ShipmentStatus> {
    let s = text_of(value.get("name").unwrap_or(value))?;
    let s = s.rsplit('/').next().unwrap_or(&s).to_ascii_lowercase();
    if s == "orderprocessing" {
        Some(ShipmentStatus::Ordered)
    } else if s.contains("outfordelivery") || s.contains("out for delivery") {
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
/// "tracking #…", "USPS tracking number: …", "Tracking: …", "Tracking number
/// (USPS): …"): "tracking" as a word of its own, then only label words,
/// punctuation and a carrier named in parentheses, then the number, read
/// whole. A label word may also be the start of a number ("NO 1234 5678
/// 9GB"), so a number in a carrier's shape is looked for at each word first,
/// and otherwise the number after the last label word is taken.
fn number_after_tracking(text: &str) -> Option<String> {
    number_after(text, "tracking", TRACKING_LABELS, true)
}

/// Words that must follow "shipping" for its number to count.
const SHIPPING_LABELS: &[&str] = &["number", "no", "nr", "num"];

/// The number some stores label "Shipping number" instead. "Shipping" is a
/// much commoner word than "tracking" (shipping costs, shipping address), so
/// a label word must follow it and only a number in a carrier's shape
/// (`carrier_by_format`) counts. Read only when no tracking number is found.
fn number_after_shipping(text: &str) -> Option<String> {
    number_after(text, "shipping", SHIPPING_LABELS, false)
}

/// The number after `word` (in lowercase) and its labels. With `loose`,
/// the label word may be left out and a number in no carrier's shape is
/// taken too (`loose_number`).
fn number_after(text: &str, word: &str, labels: &[&str], loose: bool) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(word) {
        let begin = from + at;
        let start = begin + word.len();
        from = start;
        if !stands_alone(&lower, begin, start) {
            continue;
        }
        let mut stops = label_stops(&text[start..], labels);
        // A carrier in parentheses is skipped only after "tracking": after
        // "shipping" it would stand in for the label word that must follow.
        if let Some(after) = stops
            .last()
            .filter(|_| loose)
            .and_then(|rest| after_carrier_aside(rest))
        {
            stops.extend(label_stops(after, labels));
        }
        // Without `loose`, the first stop (before any label word) is not a
        // place for the number.
        let skip = usize::from(!loose);
        if stops.len() <= skip {
            continue;
        }
        let groups: Vec<Option<Vec<&str>>> =
            stops[skip..].iter().map(|rest| groups_at(rest)).collect();
        let shaped = groups.iter().flatten().find_map(|g| shaped_number(g));
        let found = shaped.or_else(|| {
            groups
                .last()
                .and_then(Option::as_ref)
                .and_then(|g| loose_number(g))
                .filter(|_| loose)
        });
        if found.is_some() {
            return found;
        }
    }
    None
}

/// What follows a carrier named in parentheses at the start of `rest`
/// ("(USPS)", "(Royal Mail)"), or None when `rest` doesn't start with one.
/// The parentheses must hold a carrier's name and nothing else, so other
/// words in parentheses ("(not UPS)", "(see below)") still end the label.
/// Only the first few characters are looked at, so an unclosed parenthesis
/// doesn't send the search through the rest of the email.
fn after_carrier_aside(rest: &str) -> Option<&str> {
    const MAX_NAME: usize = 20;
    let inner = rest.strip_prefix('(')?;
    let close = inner
        .char_indices()
        .take(MAX_NAME + 1)
        .take_while(|(_, c)| *c != '(')
        .find(|(_, c)| *c == ')')?
        .0;
    let name = inner[..close].trim();
    NAMED_CARRIERS
        .into_iter()
        .any(|c| is_name_of(name, c))
        .then(|| &inner[close + 1..])
}

/// The words that name a carrier (`names`), and whether they must be in
/// capitals ("UPS") or are matched in any case ("FedEx").
fn carrier_words(carrier: Carrier) -> (bool, &'static [&'static str]) {
    match carrier {
        Carrier::Ups => (true, &["UPS"]),
        Carrier::Usps => (true, &["USPS"]),
        Carrier::Dhl => (true, &["DHL"]),
        Carrier::Fedex => (false, &["fedex"]),
        Carrier::CanadaPost => (false, &["canada post", "postes canada"]),
        Carrier::RoyalMail => (false, &["royal mail"]),
        Carrier::Ontrac => (false, &["ontrac"]),
        Carrier::AustraliaPost => (false, &["australia post", "auspost"]),
        Carrier::Amazon => (false, &[]),
    }
}

/// Whether `name` is the carrier's name, whole.
fn is_name_of(name: &str, carrier: Carrier) -> bool {
    let (capitals, words) = carrier_words(carrier);
    let lower = name.to_lowercase();
    words
        .iter()
        .any(|w| if capitals { name == *w } else { lower == *w })
}

/// The most groups a number is written in; a longer run isn't one number.
const MAX_GROUPS: usize = 10;

/// The groups a number at the start of `rest` may be written in ("9400 1118
/// 9922 3456 7890 12", "1Z 999 AA1 01 2345 6784"). Groups are joined only
/// across one space (a newline or punctuation ends the number), and every
/// group after the first has a digit, so a word such as "via" or "UPS" ends
/// it too. Only the first group may be letters alone, and only two capitals,
/// the start of the postal union's shape ("EC 1234 5678 9GB"). None when there
/// are more groups than any number has, rather than a cut number.
fn groups_at(rest: &str) -> Option<Vec<&str>> {
    let is_gap = |c: char| matches!(c, ' ' | '\u{a0}' | '\u{2009}' | '\u{202f}');
    let mut groups: Vec<&str> = Vec::new();
    let mut tail = rest;
    loop {
        let len = tail
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(tail.len());
        let group = &tail[..len];
        let has_digit = group.bytes().any(|b| b.is_ascii_digit());
        let prefix = groups.is_empty() && len == 2 && group.bytes().all(|b| b.is_ascii_uppercase());
        if !has_digit && !prefix {
            break;
        }
        groups.push(group);
        tail = &tail[len..];
        let mut chars = tail.chars();
        match chars.next() {
            Some(c) if is_gap(c) && groups.len() <= MAX_GROUPS => tail = chars.as_str(),
            _ => break,
        }
    }
    (groups.len() <= MAX_GROUPS).then_some(groups)
}

/// The groups in a shape a carrier uses (`carrier_by_format`): the first
/// group alone when it is in one already, so a quantity after a whole
/// number ("… 2 packages") doesn't lengthen it into another of the same
/// carrier's lengths; otherwise the longest run that is.
fn shaped_number(groups: &[&str]) -> Option<String> {
    let shaped = |n: usize| {
        plausible_number(&groups[..n].concat()).filter(|n| carrier_by_format(n).is_some())
    };
    (!groups.is_empty())
        .then(|| shaped(1))
        .flatten()
        .or_else(|| (1..=groups.len()).rev().find_map(shaped))
}

/// A number in no carrier's shape: the first group when it is a number by
/// itself, as before groups were read; otherwise the longest plausible run
/// whose groups, but the last, have three characters or more, so a date
/// ("2025 03 08") isn't read as one. The same rule leaves out a first group of
/// two letters, which counts only in a carrier's shape.
fn loose_number(groups: &[&str]) -> Option<String> {
    plausible_number(groups.first()?).or_else(|| {
        (1..=groups.len())
            .rev()
            .filter(|&n| groups[..n - 1].iter().all(|g| g.len() >= 3))
            .find_map(|n| plausible_number(&groups[..n].concat()))
    })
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
fn skip_labels<'a>(rest: &'a str, labels: &[&str]) -> &'a str {
    label_stops(rest, labels).pop().unwrap_or(rest)
}

/// Each place `skip_labels` stops at on its way: after the punctuation and
/// spaces, before each label word it skips, and last what follows them all.
fn label_stops<'a>(mut rest: &'a str, labels: &[&str]) -> Vec<&'a str> {
    let mut stops = Vec::new();
    loop {
        rest = rest.trim_start_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '#' | ':' | '.' | '[' | '\u{200b}' | '\u{200c}' | '\u{feff}'
                )
        });
        stops.push(rest);
        let len = rest
            .find(|c: char| !c.is_ascii_alphanumeric())
            .unwrap_or(rest.len());
        if len > 0 && labels.iter().any(|l| rest[..len].eq_ignore_ascii_case(l)) {
            rest = &rest[len..];
        } else {
            return stops;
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

/// The words of a link to the package's tracking page, as its whole label.
const TRACK_LINK_LABELS: &[&str] = &[
    "track",
    "track package",
    "track your package",
    "track my package",
    "track parcel",
    "track your parcel",
    "track shipment",
    "track your shipment",
    "track order",
    "track your order",
    "track my order",
    "track delivery",
    "track your delivery",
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
        self.labeled_link(ORDER_LINK_LABELS)
    }

    /// The email's own link to the package's tracking page, by its label,
    /// as `order_link` finds the order's.
    fn track_link(&self) -> Option<String> {
        self.labeled_link(TRACK_LINK_LABELS)
    }

    fn labeled_link(&self, labels: &[&str]) -> Option<String> {
        self.links.iter().find_map(|(href, label)| {
            let label = plain(label).to_lowercase();
            if !labels.contains(&label.as_str()) {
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
        && bytes[..2].iter().all(u8::is_ascii_alphabetic)
        && bytes[2..11].iter().all(u8::is_ascii_digit)
    {
        // The Universal Postal Union's shape ("EC123456789US"): its last two
        // letters name the country whose post carries it.
        match &number[11..] {
            "US" => Some(Carrier::Usps),
            "CA" => Some(Carrier::CanadaPost),
            "GB" => Some(Carrier::RoyalMail),
            "AU" => Some(Carrier::AustraliaPost),
            _ => None,
        }
    } else {
        None
    }
}

/// The carrier the email names, when it names exactly one.
fn carrier_named_in(text: &str) -> Option<Carrier> {
    // On one line, so a name split across lines ("Royal <b>Mail</b>", read
    // with a line break at each tag) still counts.
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = text.to_lowercase();
    let named: Vec<Carrier> = NAMED_CARRIERS
        .into_iter()
        .filter(|c| names(&text, &lower, *c))
        .collect();
    match named.as_slice() {
        [one] => Some(*one),
        _ => None,
    }
}

fn carrier_by_name(name: &str) -> Option<Carrier> {
    let upper = name.to_ascii_uppercase();
    let lower = name.to_lowercase();
    NAMED_CARRIERS
        .into_iter()
        .find(|c| names(name, &lower, *c) || names(&upper, &lower, *c))
}

/// Whether `text` (`lower` in lowercase) names the carrier as a word of its
/// own. "UPS", "USPS" and "DHL" must be in capitals, so "ups" in
/// "pick-ups" doesn't count.
fn names(text: &str, lower: &str, carrier: Carrier) -> bool {
    let (capitals, words) = carrier_words(carrier);
    let within = if capitals { text } else { lower };
    words.iter().any(|w| has_word(within, w))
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
    fn a_carrier_in_parentheses_after_the_label_is_skipped() {
        let text = format!("Tracking number (USPS)\n\n{USPS}\n\nTrack package");
        let s = find("A shipment from order #KX1042 is on the way", None, &text).unwrap();
        assert_eq!(number(&s), USPS);
        assert_eq!(s.carrier, Some(Carrier::Usps));
        let s = find("", None, &format!("Tracking number (Royal Mail): {UPS}")).unwrap();
        assert_eq!(number(&s), UPS);
        // Other words in parentheses still end the label.
        assert_eq!(
            find("", None, "Tracking number (see below)\n123456789012"),
            None
        );
        assert_eq!(
            find("", None, "Tracking number (UPS or FedEx)\n123456789012"),
            None
        );
        // Prose that mentions a carrier isn't its name.
        assert_eq!(
            find("", None, "Tracking number (not UPS): 123456789012"),
            None
        );
        // An unclosed or long parenthesis ends the label too, and odd text
        // in it is safe.
        let long = format!("Tracking number (USPS is the carrier here): {USPS}");
        assert_eq!(find("", None, &long), None);
        assert_eq!(find("", None, "Tracking number (USPS"), None);
        assert_eq!(find("", None, "Tracking number (é—\u{200b}"), None);
        assert_eq!(after_carrier_aside("((USPS) 1"), None);
        // Only the first characters are looked at for the closing one.
        let padded = format!("({}USPS) 1", " ".repeat(30));
        assert_eq!(after_carrier_aside(&padded), None);
        assert_eq!(after_carrier_aside("( fedex ) 1"), Some(" 1"));
    }

    #[test]
    fn a_shipping_number_counts_only_in_a_carriers_shape() {
        // A table cell split across lines, as the HTML's text is read.
        let text = format!("Carrier:\nUPS_GROUND\nShipping\nNumber:\n{UPS}");
        let s = find("Your order has been processed", None, &text).unwrap();
        assert_eq!(number(&s), UPS);
        assert_eq!(s.carrier, Some(Carrier::Ups));
        let s = find("", None, &format!("Shipping no. {USPS}")).unwrap();
        assert_eq!(number(&s), USPS);
        // A number in no carrier's shape, or no label word: no card.
        assert_eq!(find("", None, "Shipping number: 123456789012"), None);
        assert_eq!(find("", None, &format!("Shipping: {UPS}")), None);
        assert_eq!(
            find("", None, &format!("Free shipping on order {USPS}")),
            None
        );
        let s = find("", None, &format!("Shipping nr {USPS}")).unwrap();
        assert_eq!(number(&s), USPS);
        // A carrier in parentheses doesn't stand in for the label word.
        assert_eq!(find("", None, &format!("Shipping (UPS): {UPS}")), None);
        // A tracking number wins over a shipping number.
        let text = format!("Shipping number: {UPS}\nTracking number: {USPS}");
        assert_eq!(number(&find("", None, &text).unwrap()), USPS);
    }

    #[test]
    fn a_number_written_in_groups_is_read_whole() {
        let read = |text: &str| find("", None, text).map(|s| number(&s).to_string());
        // USPS in fours, UPS as UPS prints it, and the postal union's shape.
        assert_eq!(
            read("Tracking number: 9400 1000 0000 0000 0000 17").as_deref(),
            Some(USPS)
        );
        assert_eq!(
            read("Tracking #: 1Z 999 AA1 01 2345 6784").as_deref(),
            Some(UPS)
        );
        assert_eq!(
            read("Tracking: EC 1234 5678 9GB").as_deref(),
            Some("EC123456789GB")
        );
        // A no-break or thin space between groups, as a page may set it.
        assert_eq!(
            read("Tracking number:\u{a0}9400\u{a0}1000\u{2009}0000\u{202f}0000 0000 17").as_deref(),
            Some(USPS)
        );
        // A carrier's shape ends the number before a group that would spoil it.
        assert_eq!(
            read(&format!("Tracking: {USPS} 2 boxes")).as_deref(),
            Some(USPS)
        );
        assert_eq!(
            read("Tracking: 9400 1000 0000 0000 0000 17 2 boxes").as_deref(),
            Some(USPS)
        );
        // A whole number already in a shape isn't lengthened into another
        // length of the same carrier (USPS takes 20 to 22 digits).
        assert_eq!(
            read("Tracking: 94001000000000000000 2 packages").as_deref(),
            Some("94001000000000000000")
        );
        // A shape no carrier owns: groups when the first is too short alone.
        assert_eq!(
            read("Shipped with FedEx. Tracking number 1234 5678 9012").as_deref(),
            Some("123456789012")
        );
        // A first word that is a number by itself stays as it was read.
        assert_eq!(
            read("Tracking number 123456789012 12 items").as_deref(),
            Some("123456789012")
        );
    }

    #[test]
    fn groups_end_at_a_word_a_newline_or_punctuation() {
        let read = |text: &str| find("", None, text).map(|s| number(&s).to_string());
        assert_eq!(
            read("Tracking: 1234 5678 9012 via UPS 2024").as_deref(),
            Some("123456789012")
        );
        assert_eq!(read("Tracking: 1234\n5678 9012"), None);
        assert_eq!(read("Tracking: 1234, 5678 9012"), None);
        assert_eq!(read("Tracking: 1234  5678 9012"), None);
        // A word first, even one followed by numbers, isn't a number's start.
        assert_eq!(read("Tracking: delivered 2024 12 05"), None);
        assert_eq!(read("Tracking: on 2024 12 05 12"), None);
        // Too many groups to be one number: no card, rather than a cut one.
        assert_eq!(read(&format!("Tracking: {}", "1 ".repeat(40))), None);
        let groups = |n: usize| vec!["123"; n].join(" ");
        assert_eq!(
            read(&format!("Tracking: {}", groups(10))),
            Some("123".repeat(10))
        );
        assert_eq!(read(&format!("Tracking: {}", groups(11))), None);
        // A date written in groups isn't a number, with or without letters
        // before it.
        assert_eq!(read("Tracking: 2025 03 08"), None);
        assert_eq!(read("Tracking: AT 2025 03 08"), None);
    }

    #[test]
    fn a_label_word_can_start_a_number_in_a_carriers_shape() {
        // "NO" is also a label word ("Tracking no."), but here it starts
        // the postal union's shape.
        let s = find("", None, "Tracking number: NO 1234 5678 9GB").unwrap();
        assert_eq!(number(&s), "NO123456789GB");
        assert_eq!(s.carrier, Some(Carrier::RoyalMail));
        // Not in a carrier's shape: still a label word.
        let s = find("", None, "Tracking NO 12345678901").unwrap();
        assert_eq!(number(&s), "12345678901");
    }

    #[test]
    fn an_html_only_email_keeps_its_paragraphs_apart() {
        // The text kept for an email with only an HTML part is on one line;
        // the next paragraph's number mustn't join the tracking number,
        // though both would be in USPS's shape.
        let html = "<p>Tracking: 94001000000000000000</p><p>2 packages</p>";
        let body = StoredBody {
            html: Some(html.into()),
            text: Some(crate::gmail::parse::html_to_text(html)),
        };
        let s = from_body("Your order has shipped", &body).unwrap();
        assert_eq!(number(&s), "94001000000000000000");
        let body = StoredBody {
            html: Some(html.into()),
            text: None,
        };
        let s = from_body("Your order has shipped", &body).unwrap();
        assert_eq!(number(&s), "94001000000000000000");
        // A carrier's name split by a tag still names it.
        let html = "<p>Shipped with Royal <b>Mail</b></p><p>Tracking: 123456789012</p>";
        let body = StoredBody {
            html: Some(html.into()),
            text: Some(crate::gmail::parse::html_to_text(html)),
        };
        assert_eq!(
            from_body("", &body).unwrap().carrier,
            Some(Carrier::RoyalMail)
        );
        // A plain part of its own on one line is read, not the HTML.
        let body = StoredBody {
            html: Some("<p>Your order has shipped.</p>".into()),
            text: Some(format!("Tracking: {UPS}")),
        };
        assert_eq!(number(&from_body("", &body).unwrap()), UPS);
        // A plain part with lines of its own is read as it is.
        let body = StoredBody {
            html: Some("<p>Tracking: 1Z999AA10123456784</p>".into()),
            text: Some(format!("Hello.\nTracking: {USPS}\n")),
        };
        assert_eq!(number(&from_body("", &body).unwrap()), USPS);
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
    fn a_shipping_number_doesnt_replace_amazons_tracker() {
        let tracker = "https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Ab12Cd34E&packageIndex=0";
        let html = format!(
            r#"<a href="{}">Track package</a>"#,
            tracker.replace('&', "&amp;")
        );
        let text = format!("Shipping number: {UPS}\nTrack package");
        let s = find("Shipped", Some(&html), &text).unwrap();
        assert_eq!(s.tracking_number, None);
        assert_eq!(s.carrier, Some(Carrier::Amazon));
        assert_eq!(s.track_url.as_deref(), Some(tracker));
        assert_eq!(package_id(&s).map(String::as_str), Some(tracker));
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

    fn ld(json: &str) -> String {
        format!(r#"<script type="application/ld+json">{json}</script><p>Hello</p>"#)
    }

    #[test]
    fn an_order_confirmation_with_markup_is_ordered() {
        let html = ld(r#"{"@context":"https://schema.org","@type":"Order",
            "orderNumber":"FP-1042","orderStatus":"https://schema.org/OrderProcessing",
            "merchant":{"@type":"Organization","name":"Fernhill &amp; Co."},
            "acceptedOffer":[{"itemOffered":{"name":"Linen planner"}},
                             {"itemOffered":{"name":"Pen set"}}],
            "orderDelivery":{"@type":"ParcelDelivery","expectedArrivalUntil":"2026-12-09"}}"#);
        let s = find("Thanks for your order", Some(&html), "Thanks").unwrap();
        assert_eq!(s.status, Some(ShipmentStatus::Ordered));
        assert_eq!(s.tracking_number, None);
        assert_eq!(s.order_number.as_deref(), Some("FP-1042"));
        assert_eq!(s.store.as_deref(), Some("Fernhill & Co."));
        assert_eq!(s.item.as_deref(), Some("Linen planner"));
        assert_eq!(s.more_items, 1);
        assert_eq!(s.expected.as_deref(), Some("2026-12-09"));
        assert_eq!(s.emails, 1);
    }

    #[test]
    fn an_order_without_a_processing_status_gets_no_card() {
        for status in ["", r#","orderStatus":"OrderCancelled""#] {
            let html = ld(&format!(
                r#"{{"@type":"Order","orderNumber":"FP-1042"{status}}}"#
            ));
            assert_eq!(
                find("Your receipt", Some(&html), "Thanks"),
                None,
                "{status}"
            );
        }
    }

    #[test]
    fn a_parcel_gives_its_store_and_expected_day() {
        let html = ld(&format!(
            r#"{{"@type":"ParcelDelivery","trackingNumber":"{UPS}",
              "expectedArrivalFrom":"2026-12-08T09:00:00-05:00",
              "expectedArrivalUntil":"2026-12-09T20:00:00-05:00",
              "partOfOrder":{{"@type":"Order","orderNumber":"FP-1042",
                "orderStatus":"OrderProcessing","seller":"Maple and Pine"}}}}"#
        ));
        let s = find("Your package", Some(&html), "").unwrap();
        assert_eq!(s.store.as_deref(), Some("Maple and Pine"));
        assert_eq!(s.expected.as_deref(), Some("2026-12-09"));
        // A parcel with a number has shipped, whatever its order says.
        assert_ne!(s.status, Some(ShipmentStatus::Ordered));
    }

    #[test]
    fn a_parcel_inside_its_order_takes_the_order_number_and_store() {
        let html = ld(&format!(
            r#"{{"@type":"Order","orderNumber":"FP-1042","seller":{{"name":"Maple and Pine"}},
              "orderDelivery":{{"@type":"ParcelDelivery","trackingNumber":"{UPS}"}}}}"#
        ));
        let s = find("Shipped", Some(&html), "").unwrap();
        assert_eq!(s.order_number.as_deref(), Some("FP-1042"));
        assert_eq!(s.store.as_deref(), Some("Maple and Pine"));
    }

    #[test]
    fn a_bad_day_is_left_out() {
        for bad in ["2026-13-01", "12/09/2026", "2026-12-9", "soon", ""] {
            assert_eq!(day(bad), None, "{bad}");
        }
        assert_eq!(day("2026-02-01T00:00Z").as_deref(), Some("2026-02-01"));
        assert_eq!(day("2027-02-30"), None);
        assert_eq!(day("2027-02-29"), None);
        assert_eq!(day("2028-02-29").as_deref(), Some("2028-02-29"));
        assert_eq!(day("2026-04-31"), None);
    }

    #[test]
    fn microdata_is_read_when_there_is_no_json_ld() {
        let html = format!(
            r#"<div itemscope itemtype="http://schema.org/ParcelDelivery">
                 <meta itemprop="trackingNumber" content="{UPS}">
                 <div itemprop="carrier" itemscope itemtype="http://schema.org/Organization">
                   <span itemprop="name">UPS</span></div>
                 <time itemprop="expectedArrivalUntil" datetime="2026-12-09">Tuesday</time>
                 <div itemprop="partOfOrder" itemscope itemtype="http://schema.org/Order">
                   Order <span itemprop="orderNumber">FP-1042</span>
                   <div itemprop="seller" itemscope itemtype="http://schema.org/Organization">
                     <span itemprop="name">Maple
                       and Pine</span></div></div>
                 <div itemprop="itemShipped" itemscope itemtype="http://schema.org/Product">
                   <span itemprop="name">Linen planner</span><br>
                   <img itemprop="image" src="https://img.x.example/p.png"></div>
               </div>"#
        );
        let s = find("Your package", Some(&html), "").unwrap();
        assert_eq!(number(&s), UPS);
        assert_eq!(s.carrier, Some(Carrier::Ups));
        assert_eq!(s.order_number.as_deref(), Some("FP-1042"));
        assert_eq!(s.store.as_deref(), Some("Maple and Pine"));
        assert_eq!(s.expected.as_deref(), Some("2026-12-09"));
        assert_eq!(s.item.as_deref(), Some("Linen planner"));
        assert_eq!(
            s.image_source.as_deref(),
            Some("https://img.x.example/p.png")
        );
    }

    #[test]
    fn microdata_survives_unclosed_and_stray_properties() {
        let html = format!(
            r#"<span itemprop="name">Loose</span>
               <div itemscope itemtype="https://schema.org/ParcelDelivery">
                 <p itemprop="trackingNumber">{UPS}</p>
                 <p>More text"#
        );
        let s = find("Your package", Some(&html), "").unwrap_or_else(|| panic!("{html}"));
        assert_eq!(number(&s), UPS);
    }

    #[test]
    fn postal_numbers_name_their_post_by_country() {
        for (n, carrier) in [
            ("EC555012345GB", Carrier::RoyalMail),
            ("EC555012345CA", Carrier::CanadaPost),
            ("EC555012345AU", Carrier::AustraliaPost),
            ("EC555012345US", Carrier::Usps),
        ] {
            let s = find("Shipped", None, &format!("Tracking number: {n}")).unwrap();
            assert_eq!(s.carrier, Some(carrier), "{n}");
            assert!(s.track_url.unwrap().contains(n));
        }
        let other = find("Shipped", None, "Tracking number: EC555012345FR").unwrap();
        assert_eq!(other.carrier, None);
    }

    #[test]
    fn the_new_carriers_are_known_by_name() {
        for (name, carrier, host) in [
            (
                "Canada Post",
                Carrier::CanadaPost,
                "www.canadapost-postescanada.ca",
            ),
            ("Royal Mail", Carrier::RoyalMail, "www.royalmail.com"),
            ("OnTrac", Carrier::Ontrac, "www.ontrac.com"),
            ("Australia Post", Carrier::AustraliaPost, "auspost.com.au"),
        ] {
            let text = format!("Shipped with {name}. Tracking number 5550123456789012");
            let s = find("Shipped", None, &text).unwrap();
            assert_eq!(s.carrier, Some(carrier), "{name}");
            let url = Url::parse(s.track_url.as_deref().unwrap()).unwrap();
            assert_eq!(url.host_str(), Some(host));
            assert!(!s.track_from_email);
        }
        assert_eq!(carrier_named_in("the royal mailbox"), None);
    }

    #[test]
    fn an_unknown_carrier_tracks_through_the_emails_link() {
        let html = r#"<p>Tracking number TRK55501234567</p>
            <a href="https://track.maple.example/t/TRK55501234567?utm_source=mail">Track your package</a>"#;
        let s = find("Shipped", Some(html), "Tracking number TRK55501234567").unwrap();
        assert_eq!(s.carrier, None);
        assert!(s.track_from_email);
        let url = s.track_url.unwrap();
        assert!(url.starts_with("https://track.maple.example/t/TRK55501234567"));
        assert!(!url.contains("utm_source"));

        // A known carrier keeps the page the app builds.
        let html = r#"<a href="https://track.maple.example/x">Track package</a>"#;
        let s = find("Shipped", Some(html), &format!("Tracking number {UPS}")).unwrap();
        assert!(!s.track_from_email);
        assert!(s.track_url.unwrap().starts_with("https://www.ups.com/"));

        // Only a web link, and only by its whole label.
        for html in [
            r#"<a href="http://track.maple.example/x">Track package</a>"#,
            r#"<a href="https://track.maple.example/x">Track package and see more</a>"#,
        ] {
            let s = find("Shipped", Some(html), "Tracking number TRK55501234567").unwrap();
            assert_eq!(s.track_url, None, "{html}");
        }
    }

    fn card(number: Option<&str>, order: Option<&str>, status: ShipmentStatus) -> Shipment {
        Shipment {
            tracking_number: number.map(str::to_string),
            carrier: None,
            track_url: None,
            track_from_email: false,
            status: Some(status),
            order_number: order.map(str::to_string),
            order_url: None,
            item: None,
            more_items: 0,
            store: None,
            expected: None,
            emails: 1,
            image: None,
            image_source: None,
        }
    }

    #[test]
    fn one_package_is_one_tracking_number_or_one_order_without_one() {
        use ShipmentStatus::*;
        let a = card(Some(UPS), Some("FP-1042"), Shipped);
        assert!(same_package(&a, &card(Some(UPS), None, Delivered)));
        // Two packages of one order stay apart.
        assert!(!same_package(
            &a,
            &card(Some(USPS), Some("FP-1042"), Delivered)
        ));
        assert!(same_package(&a, &card(None, Some("FP-1042"), Ordered)));
        // Written differently, it isn't found by the lookup either.
        assert!(!same_package(&a, &card(None, Some("fp-1042"), Ordered)));
        // A short order number doesn't join.
        let short = card(None, Some("1042"), Ordered);
        assert!(!same_package(
            &short,
            &card(Some(UPS), Some("1042"), Shipped)
        ));
        // Nor one from another store.
        let mut here = card(None, Some("FP-1042"), Ordered);
        here.store = Some("Fernhill".into());
        let mut there = a.clone();
        there.store = Some("Maple and Pine".into());
        assert!(!same_package(&here, &there));
        there.store = Some("FERNHILL".into());
        assert!(same_package(&here, &there));
        // Amazon's packages of one order differ by their tracker links.
        let amazon = |index: &str| {
            let mut s = card(None, Some("111-0000000-0000001"), Shipped);
            s.carrier = Some(Carrier::Amazon);
            s.track_url = Some(format!(
                "https://www.amazon.com/progress-tracker/package?orderId=1&packageIndex={index}"
            ));
            s
        };
        assert!(!same_package(&amazon("0"), &amazon("1")));
        assert!(same_package(&amazon("0"), &amazon("0")));
    }

    #[test]
    fn merging_takes_the_furthest_status_and_the_newest_day() {
        use ShipmentStatus::*;
        let mut this = card(None, Some("FP-1042"), Ordered);
        this.expected = Some("2026-12-12".into());
        let mut shipped = card(Some(UPS), Some("FP-1042"), Shipped);
        shipped.carrier = Some(Carrier::Ups);
        shipped.track_url = Carrier::Ups.tracking_url(UPS);
        shipped.expected = Some("2026-12-09".into());
        shipped.item = Some("Linen planner".into());
        let delivered = card(Some(UPS), None, Delivered);
        let merged = merge(&this, 1, &[(3, delivered), (2, shipped)]);
        assert_eq!(merged.status, Some(Delivered));
        assert_eq!(merged.emails, 3);
        assert_eq!(merged.expected.as_deref(), Some("2026-12-09"));
        assert_eq!(merged.tracking_number.as_deref(), Some(UPS));
        assert_eq!(merged.carrier, Some(Carrier::Ups));
        assert!(merged.track_url.is_some());
        assert_eq!(merged.item.as_deref(), Some("Linen planner"));
        assert_eq!(merged.order_number.as_deref(), Some("FP-1042"));
    }

    #[test]
    fn merging_takes_no_number_when_the_others_disagree() {
        use ShipmentStatus::*;
        let this = card(None, Some("FP-1042"), Ordered);
        let merged = merge(
            &this,
            1,
            &[
                (2, card(Some(UPS), None, Shipped)),
                (3, card(Some(USPS), None, Shipped)),
            ],
        );
        assert_eq!(merged.tracking_number, None);
        assert_eq!(merged.track_url, None);
        // Nor the status of one of the packages: it keeps its own card.
        assert_eq!(merged.status, Some(Ordered));
        assert_eq!(merged.emails, 1);
    }

    #[test]
    fn merging_prefers_the_carriers_page_to_the_emails_link() {
        use ShipmentStatus::*;
        let mut this = card(Some("5550123456789012"), None, Shipped);
        this.track_url = Some("https://track.maple.example/t".into());
        this.track_from_email = true;
        let mut other = card(Some("5550123456789012"), None, Delivered);
        other.carrier = Some(Carrier::Ontrac);
        other.track_url = Carrier::Ontrac.tracking_url("5550123456789012");
        let merged = merge(&this, 1, &[(2, other)]);
        assert_eq!(merged.carrier, Some(Carrier::Ontrac));
        assert!(!merged.track_from_email);
        assert!(merged
            .track_url
            .unwrap()
            .starts_with("https://www.ontrac.com/"));
    }

    #[test]
    fn the_carriers_page_wins_over_a_newer_emails_link() {
        use ShipmentStatus::*;
        let this = card(Some("5550123456789012"), None, Shipped);
        let mut newer = card(Some("5550123456789012"), None, OutForDelivery);
        newer.track_url = Some("https://track.maple.example/t".into());
        newer.track_from_email = true;
        let mut older = card(Some("5550123456789012"), None, Shipped);
        older.carrier = Some(Carrier::Ontrac);
        older.track_url = Carrier::Ontrac.tracking_url("5550123456789012");
        let merged = merge(&this, 1, &[(3, newer), (2, older)]);
        assert_eq!(merged.carrier, Some(Carrier::Ontrac));
        assert!(!merged.track_from_email);
    }

    #[test]
    fn view_order_opens_the_order_the_card_names() {
        use ShipmentStatus::*;
        let this = card(Some(UPS), Some("FP-1042"), Shipped);
        let mut other = card(Some(UPS), Some("FP-2084"), Delivered);
        other.order_url = Some("https://shop.x.example/orders/2084".into());
        let merged = merge(&this, 1, &[(2, other.clone())]);
        assert_eq!(merged.order_number.as_deref(), Some("FP-1042"));
        assert_eq!(merged.order_url, None);
        // With no order of its own, it takes the other's number and link.
        let merged = merge(&card(Some(UPS), None, Shipped), 1, &[(2, other)]);
        assert_eq!(merged.order_number.as_deref(), Some("FP-2084"));
        assert!(merged.order_url.is_some());
    }

    #[test]
    fn an_amazon_package_isnt_ordered_whatever_its_markup_says() {
        let html = format!(
            r#"{}<a href="https://www.amazon.com/progress-tracker/package?orderId=111-0000000-0000001&shipmentId=Ab1&packageIndex=0">Track package</a>"#,
            ld(
                r#"{"@type":"Order","orderNumber":"111-0000000-0000009","orderStatus":"OrderProcessing"}"#
            )
        );
        let s = find("Delivered: your package", Some(&html), "").unwrap();
        assert_eq!(s.status, Some(ShipmentStatus::Delivered));
        // The order shown is the one View order opens: the tracker's.
        assert_eq!(s.order_number.as_deref(), Some("111-0000000-0000001"));
        assert!(s.order_url.unwrap().contains("111-0000000-0000001"));
    }

    #[test]
    fn microdata_text_keeps_inline_tags_and_items_end_where_html_ends_them() {
        let html = format!(
            r#"<ul><li itemscope itemtype="http://schema.org/ParcelDelivery">
                 <meta itemprop="trackingNumber" content="{UPS}">
                 <div itemprop="partOfOrder" itemscope itemtype="http://schema.org/Order">
                   <p itemprop="orderNumber">FP-1042</div>
               <li itemscope itemtype="http://schema.org/Organization">
                 <span itemprop="seller">Other Shop</span></ul>
               <div itemscope itemtype="http://schema.org/Order">
                 <p itemprop="seller">Maple <strong>and Pine</strong></p></div>"#
        );
        let roots = microdata(&html);
        assert_eq!(roots.len(), 3, "{roots:?}");
        // The first <li> ended at the second: the seller there isn't its.
        assert_eq!(roots[0]["partOfOrder"]["orderNumber"], "FP-1042");
        assert!(roots[0].get("seller").is_none());
        assert_eq!(roots[2]["seller"], "Maple and Pine");
    }

    #[test]
    fn a_skipped_item_gives_nothing_to_the_item_around_it() {
        let mut html = String::from(r#"<div itemscope itemtype="http://schema.org/Order">"#);
        for _ in 0..20 {
            html.push_str(r#"<div itemprop="seller" itemscope>"#);
        }
        // An attribute's value, which needs no room of its own, so only the
        // skipped item stops it.
        html.push_str(r#"<meta itemprop="name" content="Deep">"#);
        let roots = microdata(&html);
        assert!(!serde_json::to_string(&roots).unwrap().contains("Deep"));
        let long = format!(r#"<div itemscope itemtype="{}"></div>"#, "t".repeat(5_000));
        let kind = microdata(&long)[0]["@type"].as_str().unwrap().len();
        assert!(kind <= 100, "{kind}");
    }

    #[test]
    fn microdata_ends_options_groups_and_paragraphs_as_html_does() {
        let store =
            |html: &str| -> Option<String> { marked_in(&microdata(html)).and_then(|m| m.store) };
        let groups = r#"<div itemscope itemtype="http://schema.org/Order">
              <select><optgroup itemprop="seller" itemscope><option>Choose one
              <optgroup><option itemprop="name">Pine</select></div>"#;
        // The second group ended the first: its name isn't the seller's.
        assert_eq!(store(groups), None);
        let search = r#"<div itemscope itemtype="http://schema.org/Order">
              <p itemprop="seller">Maple<search>Find your parcel</search></div>"#;
        assert_eq!(store(search).as_deref(), Some("Maple"));
    }

    #[test]
    fn microdata_in_markup_nested_past_any_stores_is_dropped() {
        let mut html = String::from(
            r#"<div itemscope itemtype="http://schema.org/Order"><meta itemprop="orderNumber" content="FP-1042">"#,
        );
        html.push_str(&"<span>".repeat(20_000));
        html.push_str(&"</span>".repeat(20_000));
        let started = std::time::Instant::now();
        assert!(microdata(&html).is_empty());
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
    }

    #[test]
    fn a_parcel_takes_only_its_own_orders_details() {
        let html = ld(&format!(
            r#"[{{"@type":"Order","orderNumber":"FP-1042","seller":"Maple and Pine"}},
               {{"@type":"ParcelDelivery","trackingNumber":"{UPS}"}}]"#
        ));
        let s = find("Shipped", Some(&html), "").unwrap();
        assert_eq!(s.order_number, None);
        assert_eq!(s.store, None);
    }

    #[test]
    fn an_unknown_carrier_name_doesnt_hide_a_known_provider() {
        let html = ld(
            r#"{"@type":"ParcelDelivery","trackingNumber":"5550123456789012",
              "carrier":{"name":"Local Courier"},"provider":{"name":"Royal Mail"}}"#,
        );
        let s = find("Shipped", Some(&html), "").unwrap();
        assert_eq!(s.carrier, Some(Carrier::RoyalMail));
    }

    #[test]
    fn an_order_with_a_tracking_number_in_its_text_has_shipped() {
        let html = ld(r#"{"@type":"Order","orderNumber":"FP-1042",
            "orderStatus":"OrderProcessing"}"#);
        let s = find(
            "Your order",
            Some(&html),
            &format!("Tracking number: {UPS}"),
        )
        .unwrap();
        assert_ne!(s.status, Some(ShipmentStatus::Ordered));
        assert_eq!(number(&s), UPS);
    }

    #[test]
    fn json_ld_without_a_card_leaves_microdata_its_turn() {
        let html = format!(
            r#"<script type="application/ld+json">{{"@type":"Order","orderNumber":"FP-1042"}}</script>
               <div itemscope itemtype="http://schema.org/ParcelDelivery">
                 <meta itemprop="trackingNumber" content="{UPS}"></div>"#
        );
        let s = find("Your package", Some(&html), "").unwrap();
        assert_eq!(number(&s), UPS);
    }

    #[test]
    fn microdata_text_stops_where_an_end_tag_may_be_left_out() {
        let html = format!(
            r#"<div itemscope itemtype="http://schema.org/ParcelDelivery">
                 <p itemprop="trackingNumber">{UPS}<p>Thank you for shopping</div>"#
        );
        let s = find("Your package", Some(&html), "").unwrap();
        assert_eq!(number(&s), UPS);
    }

    #[test]
    fn microdata_is_bounded_on_hostile_markup() {
        // Each level names many properties and nests deeper: read under its
        // first name only, to a bounded depth and size.
        let mut html = String::new();
        for _ in 0..40 {
            html.push_str(r#"<div itemscope itemprop="a b c d e f g h">"#);
        }
        html.push_str(&"<span itemprop=\"x\">y</span>".repeat(2_000));
        let roots = microdata(&html);
        let size = serde_json::to_string(&roots).unwrap().len();
        assert!(size < 20_000, "{size}");
        let long = format!(
            r#"<div itemscope><span itemprop="name">{}</span></div>"#,
            "z".repeat(10_000)
        );
        let name = microdata(&long)[0]["name"].as_str().unwrap().len();
        assert!(name <= 300, "{name}");
    }
}
