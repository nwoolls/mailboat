//! Whether an email's sender looks like someone else: a domain that
//! imitates one the person knows, or a link whose text shows one site and
//! goes to another. The reader shows a line above the email (`Checker`),
//! which can be dismissed for that email. The rules are strict: a wrong
//! warning teaches people to ignore the right ones.
//!
//! It is all worked out from the cache; no address is looked up anywhere.
//! What it misses on purpose is listed at each rule.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use specta::Type;
use url::Url;

use super::{entities::decode_entities, links};
use crate::compose::contacts;
use crate::db::{store, Db};
use crate::error::Result;
use crate::model::MessageId;

/// Why an email looks suspicious.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Suspicion {
    /// The sender's domain is easily read as one the person knows.
    Imitates { domain: String, known: String },
    /// A link's text is one site's address and it goes to another's.
    Link { shown: String, goes_to: String },
}

/// Someone who only writes to the person (a bank, a store) is known once
/// this many emails have come from their domain, over at least `KNOWN_DAYS`.
/// Fewer could be the imitation itself.
const KNOWN_EMAILS: i64 = 3;
const KNOWN_DAYS: i64 = 30;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A one-letter difference counts only in names this long. Short ones are
/// a letter apart by chance all the time.
const TYPO_LENGTH: usize = 7;

/// The same for plain letters that look alike: "io" and "lo" are two names.
/// A letter of another alphabet counts in a name of any length.
const LOOKS_LENGTH: usize = 5;

/// What a company puts after its name for one country's site.
const REGIONS: &[&str] = &[
    "americas", "apac", "asia", "au", "br", "ca", "ch", "cn", "de", "emea", "es", "eu", "europe",
    "fr", "global", "ie", "in", "intl", "it", "jp", "kr", "mx", "na", "nl", "nz", "se", "sg", "uk",
    "us", "usa",
];

/// Mail services anyone can get an address at: knowing one of these domains
/// says nothing about who is writing. By name for those with an ending per
/// country (`yahoo.co.uk`), by whole domain where the name is a common word.
/// One that's missing is treated as a company's.
const SHARED_NAMES: &[&str] = &[
    "aol",
    "fastmail",
    "gmail",
    "gmx",
    "googlemail",
    "hotmail",
    "icloud",
    "outlook",
    "protonmail",
    "rocketmail",
    "yahoo",
    "yandex",
    "ymail",
];
const SHARED_DOMAINS: &[&str] = &[
    "hey.com",
    "live.com",
    "mac.com",
    "mail.com",
    "mail.ru",
    "me.com",
    "msn.com",
    "naver.com",
    "pm.me",
    "proton.me",
    "qq.com",
    "tuta.com",
    "web.de",
    "zoho.com",
    "zohomail.com",
];

/// Who the person deals with. Domains are as `site` gives them. Read once for
/// many emails.
#[derive(Debug, Default)]
pub struct Known {
    /// The addresses they've written to and their own, in lower case.
    addresses: HashSet<String>,
    /// The domains of those.
    dealt_with: HashSet<String>,
    /// Domains that have only written to them, for a while. Anyone can do
    /// that, so it doesn't clear a domain that imitates one of `dealt_with`.
    heard_from: HashSet<String>,
}

impl Known {
    pub fn load(conn: &Connection) -> Result<Known> {
        let mut stmt = conn.prepare(
            "WITH sent AS MATERIALIZED (
               SELECT m.id, m.to_json, m.cc_json FROM labels l
               JOIN message_labels ml ON ml.label_id = l.id
               JOIN messages m ON m.id = ml.message_id
               WHERE l.gmail_label_id = 'SENT')
             SELECT email FROM accounts
             UNION SELECT json_extract(j.value, '$.email') FROM sent, json_each(sent.to_json) j
             UNION SELECT json_extract(j.value, '$.email') FROM sent, json_each(sent.cc_json) j",
        )?;
        let addresses = stmt
            .query_map([], |r| r.get::<_, Option<String>>(0))?
            .filter_map(|e| e.map(|e| e.map(|e| address(&e))).transpose())
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        let mut stmt = conn.prepare(
            "WITH junk AS MATERIALIZED (
               SELECT ml.message_id FROM labels l
               JOIN message_labels ml ON ml.label_id = l.id
               WHERE l.gmail_label_id IN ('SPAM', 'TRASH'))
             SELECT lower(from_email), COUNT(*), MIN(internal_date), MAX(internal_date)
             FROM messages
             WHERE from_email IS NOT NULL AND id NOT IN (SELECT message_id FROM junk)
             GROUP BY lower(from_email)",
        )?;
        let senders = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<rusqlite::Result<Vec<(String, i64, i64, i64)>>>()?;
        // A company writes from several addresses (billing, orders).
        let mut by_domain: HashMap<String, (i64, i64, i64)> = HashMap::new();
        for (email, count, first, last) in senders {
            let Some(domain) = host_of(&email).and_then(site) else {
                continue;
            };
            let d = by_domain.entry(domain).or_insert((0, first, last));
            *d = (d.0 + count, d.1.min(first), d.2.max(last));
        }
        Ok(Known {
            dealt_with: addresses.iter().filter_map(|e| site(host_of(e)?)).collect(),
            heard_from: by_domain
                .into_iter()
                .filter(|(_, (count, first, last))| {
                    *count >= KNOWN_EMAILS && last - first >= KNOWN_DAYS * DAY_MS
                })
                .map(|(domain, _)| domain)
                .collect(),
            addresses,
        })
    }

    fn has(&self, domain: &str) -> bool {
        self.dealt_with.contains(domain) || self.heard_from.contains(domain)
    }

    /// The known domain that `host` (an email's) imitates.
    ///
    /// Left alone: the same name under another ending (`example.net` for
    /// `example.com`, which companies often hold both of), names with a word
    /// added (`example-support.com`), names that differ in a digit or a
    /// final "s", and two domains that have both only written to the person.
    fn imitated_by(&self, host: &str) -> Option<&str> {
        let host = idna::domain_to_ascii(host.trim_end_matches('.')).ok()?;
        let domain = site(&host)?;
        if self.dealt_with.contains(&domain) {
            return None;
        }
        let under = host.strip_suffix(&domain).unwrap_or_default();
        let (name, ending) = split(&domain)?;
        let look = looks(name);
        let others = (!self.heard_from.contains(&domain)).then_some(&self.heard_from);
        // The first by name, so the answer is the same every time.
        self.dealt_with
            .iter()
            .chain(others.into_iter().flatten())
            .filter(|known| {
                let Some((known_name, known_ending)) = split(known) else {
                    return false;
                };
                // "bank.example.evil.example": the real name comes first,
                // where a narrow window cuts the rest off.
                let dressed = format!(".{under}").contains(&format!(".{known}."));
                let long_enough = name.starts_with("xn--") || known_name.len() >= LOOKS_LENGTH;
                let looks_alike = long_enough && name != known_name && look == looks(known_name);
                let typo = ending == known_ending && is_typo(name, known_name);
                dressed || looks_alike || typo
            })
            .min()
            .map(String::as_str)
    }
}

/// The known domains, kept between emails: working them out reads all the
/// sent mail and every sender.
#[derive(Default)]
pub struct Checker(Mutex<Option<(Instant, Arc<Known>)>>);

/// How long the known domains are kept. A company heard from meanwhile is
/// known a little late.
const KEPT_FOR: Duration = Duration::from_secs(10 * 60);

impl Checker {
    /// What to warn about above an email, if anything: the sender first.
    pub fn find(&self, db: &Db, message: MessageId) -> Result<Option<Suspicion>> {
        // Bound first: the database is let go before the email is judged.
        let email = Email::load(&db.conn(), message)?;
        let Some(email) = email else {
            return Ok(None);
        };
        let known = self.known(db)?;
        let Some(found) = email.judge(&known).into_iter().next() else {
            return Ok(None);
        };
        // Someone written to since the domains were read.
        let wrote = contacts::wrote_to(&db.conn(), &email.sender)?;
        Ok((!wrote).then_some(found))
    }

    /// Drops the known domains, after an account and its mail are deleted.
    pub fn forget(&self) {
        *self.0.lock().unwrap() = None;
    }

    fn known(&self, db: &Db) -> Result<Arc<Known>> {
        let mut kept = self.0.lock().unwrap();
        if let Some((read, known)) = kept.as_ref() {
            if read.elapsed() < KEPT_FOR {
                return Ok(known.clone());
            }
        }
        let known = Arc::new(Known::load(&db.conn())?);
        *kept = Some((Instant::now(), known.clone()));
        Ok(known)
    }
}

/// Dismiss on a warning: this email shows none, on this computer.
/// `dismissed` false is its Undo. Nothing to do for one no longer in the
/// cache.
pub fn dismiss(conn: &Connection, message: MessageId, dismissed: bool) -> Result<()> {
    // By Gmail's ID, so it still holds after the cache is synced again.
    conn.execute(
        if dismissed {
            "INSERT OR IGNORE INTO suspicions_dismissed (account_id, gmail_message_id)
             SELECT account_id, gmail_message_id FROM messages WHERE id = ?1"
        } else {
            "DELETE FROM suspicions_dismissed WHERE (account_id, gmail_message_id) IN
             (SELECT account_id, gmail_message_id FROM messages WHERE id = ?1)"
        },
        [message],
    )?;
    Ok(())
}

/// An email, as judging it needs.
struct Email {
    sender: String,
    list_json: Option<String>,
    html: Option<String>,
}

impl Email {
    /// None for one there is nothing to say about: the person sent it, it's
    /// in Spam, its warning was dismissed, or it's gone.
    fn load(conn: &Connection, message: MessageId) -> Result<Option<Email>> {
        let row: Option<(Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT m.from_email, m.list_json FROM messages m
                 WHERE m.id = ?1
                   AND NOT EXISTS (
                     SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                     WHERE ml.message_id = m.id
                       AND l.gmail_label_id IN ('SENT', 'DRAFT', 'SPAM'))
                   AND NOT EXISTS (
                     SELECT 1 FROM suspicions_dismissed d
                     WHERE d.account_id = m.account_id
                       AND d.gmail_message_id = m.gmail_message_id)",
                [message],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((Some(sender), list_json)) = row else {
            return Ok(None);
        };
        // As the reader: offline, it shows a body marked to be fetched again.
        let body = match store::get_body(conn, message)? {
            Some(body) => Some(body),
            None => store::get_stale_body(conn, message)?,
        };
        Ok(Some(Email {
            sender,
            list_json,
            html: body.and_then(|b| b.html),
        }))
    }

    /// What looks suspicious. Empty for an email from someone the person has
    /// written to and one from a domain where they've written to someone. On
    /// a shared mail service only the address counts, not the domain. One
    /// from a domain that has only written to them is empty too, unless that
    /// domain imitates one they've dealt with.
    fn judge(&self, known: &Known) -> Vec<Suspicion> {
        let Some(domain) = host_of(&self.sender).and_then(site) else {
            return Vec::new();
        };
        let shared = is_shared(&domain);
        if known.addresses.contains(&address(&self.sender))
            || (known.dealt_with.contains(&domain) && !shared)
        {
            return Vec::new();
        }
        let mut found = Vec::new();
        if let Some(imitated) = host_of(&self.sender).and_then(|h| known.imitated_by(h)) {
            found.push(Suspicion::Imitates {
                domain: domain.clone(),
                known: imitated.to_string(),
            });
        }
        if found.is_empty() && !shared && known.heard_from.contains(&domain) {
            return found;
        }
        // A newsletter's links go through the service that sends it, which
        // counts the clicks. Whether it's one isn't known until its headers
        // have been read (NULL), so that waits too. A sender can write these
        // headers to get out of the check, and signing them proves nothing:
        // the signature is the sender's own.
        if is_not_a_list(self.list_json.as_deref()) {
            if let Some(html) = &self.html {
                found.extend(misleading_link(known, &domain, html));
            }
        }
        found
    }
}

/// Whether an email's kept headers say it isn't from a mailing list.
fn is_not_a_list(list_json: Option<&str>) -> bool {
    list_json
        .and_then(|json| serde_json::from_str::<crate::unsubscribe::ListHeaders>(json).ok())
        .is_some_and(|l| l.list_id.is_none() && l.web.is_none() && l.mailto.is_none())
}

/// The first link whose text is an address on one site and that goes to
/// another.
///
/// Left alone: links in a quoted email, text that isn't wholly an address,
/// a company's site for one country that goes to its main one,
/// the sender's own site (its links can go through a service that counts
/// clicks; a shared mail service isn't the sender's), and a link checker's
/// that goes on to the site shown (`goes_on_to`).
fn misleading_link(known: &Known, sender: &str, html: &str) -> Option<Suspicion> {
    anchors(html).into_iter().find_map(|(href, text)| {
        let shown = shown_site(known, &text)?;
        let target = links::target(&href)?;
        if !matches!(target.scheme(), "http" | "https") {
            return None;
        }
        let host = target.host_str()?;
        // An address with no name to it (a number) stands for itself.
        let goes_to = site(host).unwrap_or_else(|| host.to_string());
        // One company's site in two countries. Not two people's sites on two
        // hosting services (`studio.github.io`, `studio.pages.dev`).
        let same_name = shown == goes_to
            || (split(&shown).map(|s| s.0) == split(&goes_to).map(|s| s.0)
                && !is_hosted(&shown)
                && !is_hosted(&goes_to));
        if same_name
            || is_region_of(&shown, &goes_to)
            || (shown == sender && !is_shared(sender))
            || goes_on_to(&target, &shown)
        {
            return None;
        }
        Some(Suspicion::Link { shown, goes_to })
    })
}

/// The site a link's text shows, when the text is an address and nothing
/// else. A bare name ("example.com") counts only for a site the person
/// knows: "notes.md" and "setup.sh" are names of files too.
fn shown_site(known: &Known, text: &str) -> Option<String> {
    let mut text = decode_entities(text);
    text.retain(|c| {
        !matches!(
            c,
            '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}' | '\u{ad}'
        )
    });
    let text = text.trim().trim_matches(['<', '>']);
    if text.is_empty() || text.contains(|c: char| c.is_whitespace() || c == '@') {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    let explicit = ["https://", "http://", "www."]
        .iter()
        .any(|p| lower.starts_with(p));
    let address = if lower.contains("://") {
        lower
    } else {
        format!("https://{lower}")
    };
    let url = Url::parse(&address).ok()?;
    let shown = site(url.host_str()?)?;
    (explicit || known.has(&shown)).then_some(shown)
}

/// Whether a link is a known link checker's or redirect page's, and goes on
/// to `shown`. Companies have every link in their mail rewritten this way.
/// Only these services: anyone can put the site shown in a link of their own.
fn goes_on_to(link: &Url, shown: &str) -> bool {
    let host = link.host_str().unwrap_or_default();
    let under = |service: &str| {
        host.strip_suffix(service)
            .is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
    };
    let query = |name: &str| {
        link.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    let next = if under("safelinks.protection.outlook.com") {
        query("url")
    } else if under("linkprotect.cudasvc.com") {
        query("a")
    } else if host == "l.facebook.com" {
        query("u")
    } else if host == "www.google.com" && link.path() == "/url" {
        query("q").or_else(|| query("url"))
    } else if host == "urldefense.com" || host == "urldefense.proofpoint.com" {
        // `/v3/__https://shop.example/a__;…`, and before that
        // `/v2/url?u=https-3A__shop.example_a`.
        match link.path().strip_prefix("/v3/__") {
            Some(rest) => rest.split("__;").next().map(str::to_string),
            None => query("u").and_then(|u| {
                let u = u.replace('-', "%").replace('_', "/");
                url::form_urlencoded::parse(u.as_bytes())
                    .next()
                    .map(|(address, _)| address.into_owned())
            }),
        }
    } else {
        // Mimecast's say nothing about where they go, so they pass.
        return (under("mimecast.com") || under("mimecastprotect.com"))
            && link.path().starts_with("/s/");
    };
    next.and_then(|n| site(Url::parse(&n).ok()?.host_str()?))
        .is_some_and(|s| s == shown)
}

/// Each link outside a quoted email: where it goes, and the text it shows.
/// Links and text hidden by their own `style` don't count (hidden by a style
/// sheet, they do).
fn anchors(html: &str) -> Vec<(String, String)> {
    use lol_html::{element, rewrite_str, text, RewriteStrSettings};
    const LEFT_OUT: &str = "blockquote a[href], .gmail_quote a[href], \
        a[href][style*='display:none' i], a[href][style*='display: none' i], \
        [style*='display:none' i] a[href], [style*='display: none' i] a[href]";
    const NOT_SHOWN: &str = "a[href] style, a[href] script, a[href] title, \
        a[href] [style*='display:none' i], a[href] [style*='display: none' i]";
    let found = RefCell::new(Vec::<(String, String, bool)>::new());
    // How long the link's text was before the last piece.
    let before = Cell::new(0);
    // Handlers run in the order they're added, so a quoted link is listed
    // by the first and marked by the second. Text the same way.
    let read = rewrite_str(
        html,
        RewriteStrSettings::new()
            .append_element_content_handler(element!("a[href]", |el| {
                let href = decode_entities(&el.get_attribute("href").unwrap_or_default());
                found.borrow_mut().push((href, String::new(), false));
                Ok(())
            }))
            .append_element_content_handler(element!(LEFT_OUT, |_| {
                if let Some(last) = found.borrow_mut().last_mut() {
                    last.2 = true;
                }
                Ok(())
            }))
            .append_element_content_handler(text!("a[href]", |t| {
                if let Some(last) = found.borrow_mut().last_mut() {
                    before.set(last.1.len());
                    last.1.push_str(t.as_str());
                }
                Ok(())
            }))
            .append_element_content_handler(text!(NOT_SHOWN, |_| {
                if let Some(last) = found.borrow_mut().last_mut() {
                    last.1.truncate(before.get());
                }
                Ok(())
            })),
    );
    // One that can't be read has no links to judge.
    if read.is_err() {
        return Vec::new();
    }
    found
        .into_inner()
        .into_iter()
        .filter(|(_, _, left_out)| !left_out)
        .map(|(href, text, _)| (href, text))
        .collect()
}

/// An address to compare by.
fn address(email: &str) -> String {
    email.trim().to_ascii_lowercase()
}

fn host_of(email: &str) -> Option<&str> {
    email.rsplit_once('@').map(|(_, host)| host.trim())
}

/// The part of a host that someone registered: `example.co.uk` for
/// `mail.example.co.uk`. None for a number, or an ending on its own.
fn site(host: &str) -> Option<String> {
    let host = idna::domain_to_ascii(host.trim_end_matches('.')).ok()?;
    if host.parse::<std::net::IpAddr>().is_ok() {
        return None;
    }
    let domain = psl::domain_str(&host)?;
    Some(domain.to_string())
}

/// Whether `site` is one of many on a hosting service (`studio.github.io`).
fn is_hosted(site: &str) -> bool {
    psl::suffix(site.as_bytes()).is_some_and(|s| s.typ() == Some(psl::Type::Private))
}

/// Whether `shown` is `main`'s site for one country: "example-usa.com" for
/// "example.com". Only that way around, and only with the same ending: anyone
/// can register "example-usa.com", but not "example.com".
fn is_region_of(shown: &str, main: &str) -> bool {
    let (Some((shown_name, shown_ending)), Some((main_name, main_ending))) =
        (split(shown), split(main))
    else {
        return false;
    };
    shown_ending == main_ending
        && !is_hosted(shown)
        && shown_name
            .rsplit_once('-')
            .is_some_and(|(name, region)| name == main_name && REGIONS.contains(&region))
}

/// Whether anyone can get an address at `site`.
fn is_shared(site: &str) -> bool {
    SHARED_DOMAINS.contains(&site) || split(site).is_some_and(|s| SHARED_NAMES.contains(&s.0))
}

/// A site's name and its ending: `example` and `co.uk`.
fn split(site: &str) -> Option<(&str, &str)> {
    site.split_once('.')
}

/// A name as it looks at a glance: letters that look the same are the same.
/// Unicode's list covers other alphabets, `1` and `l`, and `rn` and `m`. A
/// `1` stands for an "i" as often, so those three are one here.
fn looks(name: &str) -> String {
    let (shown, _) = idna::domain_to_unicode(name);
    let same: String = unicode_security::skeleton(&shown).collect();
    same.to_lowercase()
        .replace('i', "l")
        .replace('0', "o")
        .replace("vv", "w")
}

/// One letter changed, added, left out, or swapped with the next.
fn is_typo(name: &str, known: &str) -> bool {
    if known.chars().count() < TYPO_LENGTH || strsim::osa_distance(name, known) != 1 {
        return false;
    }
    let letters = |s: &str| -> String { s.chars().filter(|c| !c.is_ascii_digit()).collect() };
    let plural = name.strip_suffix('s') == Some(known) || known.strip_suffix('s') == Some(name);
    // The same but for its digits: "cloud1" and "cloud2" are two servers.
    !plural && letters(name) != letters(known)
}

#[cfg(test)]
mod tests {
    use rusqlite::params;

    use super::*;
    use crate::db::store::{upsert_thread, IncomingMessage, IncomingThread};
    use crate::db::{accounts, Db};
    use crate::model::{AccountId, Address};

    fn known(domains: &[&str]) -> Known {
        Known {
            dealt_with: domains.iter().map(|d| d.to_string()).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn a_domain_that_looks_like_a_known_one_imitates_it() {
        let k = known(&["harborbank.example", "modern.example", "paperleaf.example"]);
        for (host, imitated) in [
            // 0 for o, rn for m and m for rn, 1 for l.
            ("harb0rbank.example", "harborbank.example"),
            ("rnodern.example", "modern.example"),
            ("modem.example", "modern.example"),
            ("paper1eaf.example", "paperleaf.example"),
            // With another ending, a look-alike is still one.
            ("harb0rbank.test", "harborbank.example"),
            // A letter off: changed, left out, swapped, added.
            ("harbprbank.example", "harborbank.example"),
            ("harborbnk.example", "harborbank.example"),
            ("harbrobank.example", "harborbank.example"),
            ("harborrbank.example", "harborbank.example"),
            // The real name in front of the one that counts.
            ("harborbank.example.evil.test", "harborbank.example"),
            ("mail.harborbank.example.evil.test", "harborbank.example"),
            ("harborbank.example.caf\u{e9}.test", "harborbank.example"),
        ] {
            assert_eq!(k.imitated_by(host), Some(imitated), "{host}");
        }
    }

    #[test]
    fn a_letter_of_another_alphabet_is_seen_through() {
        // The Cyrillic a, written as itself and as mail and links write it.
        let shown = "h\u{430}rborbank.example";
        let sent = idna::domain_to_ascii(shown).unwrap();
        assert!(sent.starts_with("xn--"));
        for host in [shown, &sent] {
            assert_eq!(
                known(&["harborbank.example"]).imitated_by(host),
                Some("harborbank.example")
            );
        }
    }

    #[test]
    fn a_domain_of_its_own_imitates_no_one() {
        let k = known(&[
            "harborbank.example",
            "acme.example",
            "io.example",
            "cloudhost1.example",
            "paperleaf.example",
        ]);
        for host in [
            "harborbank.example",
            "news.harborbank.example",
            "HarborBank.example.",
            // Another ending, a word added, a plural, another server.
            "harborbank.test",
            "harborbank-news.example",
            "harborbanks.example",
            "cloudhost2.example",
            // A letter off a short name, and one that looks like it.
            "acne.example",
            "lo.test",
            // Two letters off, and nothing alike.
            "harbprbqnk.example",
            "circlet.example",
            // Part of a longer name isn't the name.
            "myharborbank.example.test",
            "",
            "localhost",
            "192.0.2.7",
        ] {
            assert_eq!(k.imitated_by(host), None, "{host}");
        }
    }

    fn link(href: &str, text: &str) -> Option<(String, String)> {
        let html = format!("<p>Hello <a href=\"{href}\">{text}</a></p>");
        match misleading_link(&known(&["harborbank.example"]), "sender.example", &html) {
            Some(Suspicion::Link { shown, goes_to }) => Some((shown, goes_to)),
            _ => None,
        }
    }

    #[test]
    fn a_link_that_shows_one_site_and_goes_to_another_is_misleading() {
        let found = |shown: &str, goes_to: &str| Some((shown.to_string(), goes_to.to_string()));
        assert_eq!(
            link(
                "https://evil.test/a",
                "https://www.harborbank.example/login"
            ),
            found("harborbank.example", "evil.test")
        );
        assert_eq!(
            link("https://evil.test/a", " www.shop.example "),
            found("shop.example", "evil.test")
        );
        // The bare name of a site the person knows, and markup inside.
        assert_eq!(
            link("https://evil.test/a", "<b>harborbank</b>.example"),
            found("harborbank.example", "evil.test")
        );
        // The name in the path doesn't make it the site's.
        assert_eq!(
            link("https://evil.test/harborbank.example", "harborbank.example"),
            found("harborbank.example", "evil.test")
        );
        assert_eq!(
            link("http://192.0.2.7/login", "https://harborbank.example"),
            found("harborbank.example", "192.0.2.7")
        );
        // Two people's sites on two hosting services.
        assert_eq!(
            link("https://studio.pages.dev", "https://studio.github.io"),
            found("studio.github.io", "studio.pages.dev")
        );
        // The site shown is only a search, someone's own redirect, or where a
        // link checker doesn't go.
        for (href, goes_to) in [
            (
                "https://find.test/?q=https://harborbank.example",
                "find.test",
            ),
            (
                "https://www.google.com/search?q=https://harborbank.example",
                "google.com",
            ),
            (
                "https://urldefense.com/v3/__https://evil.test/harborbank.example__;!!x",
                "urldefense.com",
            ),
            (
                "https://www.mimecast.com/harborbank.example",
                "mimecast.com",
            ),
        ] {
            assert_eq!(
                link(href, "harborbank.example"),
                found("harborbank.example", goes_to),
                "{href}"
            );
        }
        // Close to a country's site and its main one, but not that.
        for (goes_to, shown) in [
            ("harborbank-usa.example", "harborbank.example"),
            ("harborbank.test", "harborbank-usa.example"),
            ("harborbank.example", "harborbank-login.example"),
            ("studio.github.io", "studio-us.github.io"),
        ] {
            assert_eq!(
                link(&format!("https://{goes_to}"), &format!("https://{shown}")),
                found(shown, goes_to)
            );
        }
        // What isn't shown doesn't hide it.
        for text in [
            "<style>.a { color: red }</style>harborbank.example",
            "harborbank<span style=\"DISPLAY: none\">x</span>.example",
            "harborbank&#8203;.example",
            "\u{200b}https://harborbank.example",
        ] {
            assert_eq!(
                link("https://evil.test/a", text),
                found("harborbank.example", "evil.test"),
                "{text}"
            );
        }
    }

    #[test]
    fn an_ordinary_link_is_not() {
        for (href, text) in [
            // The same site, or the same name under another ending.
            ("https://login.shop.example/a", "https://shop.example"),
            ("https://shop.test/a", "https://shop.example"),
            // A company's site for one country, to its main one.
            (
                "https://www.shop.example/account",
                "https://www.shop-usa.example",
            ),
            // Text that isn't an address.
            ("https://evil.test/a", "Sign in at harborbank.example"),
            ("https://evil.test/a", "Harbor Bank"),
            ("https://evil.test/a", ""),
            ("https://evil.test/a", "notes.md"),
            ("https://evil.test/a", "maya@harborbank.example"),
            ("mailto:maya@evil.test", "https://harborbank.example"),
            // The sender's own site, through a service that counts clicks.
            ("https://clicks.test/a", "https://www.sender.example"),
            // A link checker's or a redirect page's that goes on to the site.
            (
                "https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fwww.shop.example%2Fa&amp;data=1",
                "https://shop.example/a",
            ),
            (
                "https://urldefense.com/v3/__https:/shop.example/a__;!!x",
                "https://shop.example/a",
            ),
            (
                "https://urldefense.proofpoint.com/v2/url?u=https-3A__www.shop.example_a&amp;d=x",
                "https://shop.example/a",
            ),
            (
                "https://linkprotect.cudasvc.com/url?a=https%3a%2f%2fshop.example&amp;c=1",
                "https://shop.example",
            ),
            (
                "https://www.google.com/url?q=https://shop.example&amp;sa=D",
                "https://shop.example",
            ),
            ("https://protect-us.mimecast.com/s/abc", "https://shop.example"),
        ] {
            assert_eq!(link(href, text), None, "{href} {text}");
        }
    }

    #[test]
    fn a_link_in_a_quoted_email_is_left_alone() {
        let k = known(&[]);
        let bad = "<a href=\"https://evil.test\">https://shop.example</a>";
        for quote in [
            format!("<blockquote><p>{bad}</p></blockquote>"),
            format!("<div class=\"gmail_quote\">{bad}</div>"),
        ] {
            assert_eq!(misleading_link(&k, "sender.example", &quote), None);
            // One of the email's own, after it, still counts.
            let both = format!("{quote}{bad}");
            assert!(misleading_link(&k, "sender.example", &both).is_some());
        }
    }

    #[test]
    fn a_hidden_link_is_left_alone() {
        let bad = "<a href=\"https://evil.test\">https://shop.example</a>";
        for html in [
            format!("<div style=\"color:red;display:none\"><p>{bad}</p></div>"),
            bad.replace("<a ", "<a style=\"display: none\" "),
        ] {
            assert_eq!(misleading_link(&known(&[]), "sender.example", &html), None);
        }
    }

    struct Mail(Db, AccountId, i64);

    impl Mail {
        fn new() -> Mail {
            let db = Db::open_in_memory().unwrap();
            let account = accounts::upsert(
                &db.conn(),
                &accounts::NewAccount {
                    google_sub: "a",
                    email: "alex@rivera.example",
                    display_name: None,
                    avatar_url: None,
                    oauth_client: "default",
                },
            )
            .unwrap()
            .id;
            Mail(db, account, 0)
        }

        /// An email `day` days in, with its headers read (no list's).
        fn add(&mut self, from: &str, to: &str, labels: &[&str], day: i64) -> MessageId {
            self.2 += 1;
            let address = |email: &str| Address {
                name: None,
                email: email.into(),
            };
            let id = format!("m{}", self.2);
            upsert_thread(
                &mut self.0.conn(),
                self.1,
                &IncomingThread {
                    gmail_thread_id: id.clone(),
                    messages: vec![IncomingMessage {
                        gmail_message_id: id.clone(),
                        label_ids: labels.iter().map(|l| l.to_string()).collect(),
                        internal_date: day * DAY_MS,
                        from: Some(address(from)),
                        to: vec![address(to)],
                        ..Default::default()
                    }],
                },
            )
            .unwrap();
            let conn = self.0.conn();
            conn.execute(
                "UPDATE messages SET list_json = '{}'
                 WHERE account_id = ?1 AND gmail_message_id = ?2",
                rusqlite::params![self.1, id],
            )
            .unwrap();
            conn.query_row(
                "SELECT id FROM messages WHERE account_id = ?1 AND gmail_message_id = ?2",
                rusqlite::params![self.1, id],
                |r| r.get(0),
            )
            .unwrap()
        }

        fn check(&self, message: MessageId) -> Vec<Suspicion> {
            let conn = self.0.conn();
            let known = Known::load(&conn).unwrap();
            let email = Email::load(&conn, message).unwrap();
            email.map(|e| e.judge(&known)).unwrap_or_default()
        }
    }

    const ME: &str = "alex@rivera.example";

    fn imitates(domain: &str, known: &str) -> Vec<Suspicion> {
        vec![Suspicion::Imitates {
            domain: domain.into(),
            known: known.into(),
        }]
    }

    #[test]
    fn known_domains_are_yours_those_you_write_to_and_those_that_kept_writing() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@chenstudio.example", &["SENT"], 1);
        for day in [1, 20, 40] {
            mail.add("news@harborbank.example", ME, &["INBOX"], day);
            // Often, but all at once; and for a while, but in Spam.
            mail.add("news@paperleaf.example", ME, &["INBOX"], 1);
            mail.add("news@fernwood.example", ME, &["SPAM"], day);
        }
        for (from, known) in [
            ("it@r1vera.example", "rivera.example"),
            ("maya@chenstudlo.example", "chenstudio.example"),
            ("help@harb0rbank.example", "harborbank.example"),
        ] {
            let m = mail.add(from, ME, &["INBOX"], 50);
            let domain = from.split_once('@').unwrap().1;
            assert_eq!(mail.check(m), imitates(domain, known), "{from}");
        }
        for from in [
            "help@paper1eaf.example",
            "help@fernw00d.example",
            "maya@chenstudio.example",
        ] {
            let m = mail.add(from, ME, &["INBOX"], 50);
            assert_eq!(mail.check(m), [], "{from}");
        }
    }

    #[test]
    fn a_domain_is_known_by_all_its_addresses_and_by_cc() {
        let mut mail = Mail::new();
        // Three addresses at one company; two emails; and one in the Trash.
        for (from, day) in [("billing", 1), ("orders", 20), ("support", 40)] {
            mail.add(
                &format!("{from}@mail.harborbank.example"),
                ME,
                &["INBOX"],
                day,
            );
            mail.add("news@fernwood.example", ME, &["TRASH"], day);
        }
        for day in [1, 40] {
            mail.add("news@paperleaf.example", ME, &["INBOX"], day);
        }
        let sent = mail.add(ME, ME, &["SENT"], 1);
        mail.0
            .conn()
            .execute(
                "UPDATE messages SET cc_json = '[{\"email\":\"maya@chenstudio.example\"}]'
                 WHERE id = ?1",
                [sent],
            )
            .unwrap();
        let conn = mail.0.conn();
        let k = Known::load(&conn).unwrap();
        for (host, imitated) in [
            ("harb0rbank.example", Some("harborbank.example")),
            ("chenstudlo.example", Some("chenstudio.example")),
            ("fernw00d.example", None),
            ("paper1eaf.example", None),
        ] {
            assert_eq!(k.imitated_by(host), imitated, "{host}");
        }
    }

    #[test]
    fn writing_often_doesnt_clear_an_imitation() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        for day in [1, 20, 40] {
            mail.add("help@harb0rbank.example", ME, &["INBOX"], day);
            mail.add("news@paperleaf.example", ME, &["INBOX"], day);
            mail.add("news@paperleaff.example", ME, &["INBOX"], day);
        }
        let m = mail.add("help@harb0rbank.example", ME, &["INBOX"], 50);
        assert_eq!(
            mail.check(m),
            imitates("harb0rbank.example", "harborbank.example")
        );
        // Two that have both only written, for a while, aren't compared. Nor
        // are the links of either judged.
        let m = mail.add("news@paperleaff.example", ME, &["INBOX"], 50);
        mislead(&mail, m, "shop.example");
        assert_eq!(mail.check(m), []);
    }

    #[test]
    fn a_warning_is_dismissed_for_its_email_only_and_can_be_undone() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        let [one, other] =
            [2, 3].map(|day| mail.add("help@harb0rbank.example", ME, &["INBOX"], day));
        let checker = Checker::default();
        let warned = |m| checker.find(&mail.0, m).unwrap().is_some();
        assert!(warned(one) && warned(other));
        // Twice, as from two windows.
        dismiss(&mail.0.conn(), one, true).unwrap();
        dismiss(&mail.0.conn(), one, true).unwrap();
        assert!(!warned(one) && warned(other));
        dismiss(&mail.0.conn(), one, false).unwrap();
        assert!(warned(one));
    }

    #[test]
    fn a_dismissal_is_only_for_its_own_account() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        let one = mail.add("help@harb0rbank.example", ME, &["INBOX"], 2);
        // The same Gmail ID in another account.
        mail.1 = accounts::upsert(
            &mail.0.conn(),
            &accounts::NewAccount {
                google_sub: "b",
                email: "alex@northwind.example",
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap()
        .id;
        mail.2 -= 1;
        let other = mail.add("help@harb0rbank.example", ME, &["INBOX"], 2);
        assert_ne!(one, other);
        let ids: i64 = mail
            .0
            .conn()
            .query_row(
                "SELECT COUNT(DISTINCT gmail_message_id) FROM messages WHERE id IN (?1, ?2)",
                [one, other],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(ids, 1);
        dismiss(&mail.0.conn(), one, true).unwrap();
        assert_eq!((mail.check(one).len(), mail.check(other).len()), (0, 1));
        dismiss(&mail.0.conn(), other, true).unwrap();
        dismiss(&mail.0.conn(), one, false).unwrap();
        assert_eq!((mail.check(one).len(), mail.check(other).len()), (1, 0));
    }

    #[test]
    fn a_deleted_accounts_domains_are_forgotten() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        let m = mail.add("help@harb0rbank.example", ME, &["INBOX"], 2);
        let checker = Checker::default();
        assert!(checker.find(&mail.0, m).unwrap().is_some());

        crate::db::erase::erase_all(&mut mail.0.conn()).unwrap();
        checker.forget();
        let mut again = Mail::new();
        std::mem::swap(&mut mail.0, &mut again.0);
        mail.1 = again.1;
        let m = mail.add("help@harb0rbank.example", ME, &["INBOX"], 2);
        assert_eq!(checker.find(&mail.0, m).unwrap(), None);
    }

    #[test]
    fn a_link_is_checked_in_a_body_marked_to_be_fetched_again() {
        let mut mail = Mail::new();
        let m = mail.add("desk@accounts.example", ME, &["INBOX"], 1);
        let html = r#"<a href="https://signin-check.example/x">https://harborbank.example</a>"#;
        mail.0
            .conn()
            .execute(
                "INSERT OR REPLACE INTO message_bodies 
                   (message_id, account_id, html, parts_version, fetched_at)
                 VALUES (?1, ?2, ?3, 0, 0)",
                rusqlite::params![m, mail.1, html],
            )
            .unwrap();
        assert!(store::get_body(&mail.0.conn(), m).unwrap().is_none());
        assert_eq!(mail.check(m).len(), 1);
    }

    #[test]
    fn writing_to_the_sender_ends_the_warning_at_once() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        let m = mail.add("help@harb0rbank.example", ME, &["INBOX"], 2);
        // The known domains are read before the reply and kept.
        let checker = Checker::default();
        assert!(checker.find(&mail.0, m).unwrap().is_some());
        mail.add(ME, "help@harb0rbank.example", &["SENT"], 3);
        assert_eq!(checker.find(&mail.0, m).unwrap(), None);
    }

    #[test]
    fn mail_in_spam_has_no_warning_and_mail_in_the_trash_does() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        for (label, warned) in [("SPAM", 0), ("TRASH", 1)] {
            let m = mail.add("help@harb0rbank.example", ME, &[label], 2);
            assert_eq!(mail.check(m).len(), warned, "{label}");
        }
    }

    #[test]
    fn your_own_mail_is_never_suspicious() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        // From another address of theirs, one the app doesn't know.
        for label in ["SENT", "DRAFT"] {
            let m = mail.add("alex@harb0rbank.example", ME, &[label], 2);
            assert_eq!(mail.check(m), []);
        }
        let m = mail.add("alex@harb0rbank.example", ME, &["INBOX"], 2);
        assert_eq!(mail.check(m).len(), 1);
    }

    #[test]
    fn writing_to_a_domain_clears_it() {
        let mut mail = Mail::new();
        mail.add(ME, "maya@harborbank.example", &["SENT"], 1);
        let m = mail.add("jordan@harb0rbank.example", ME, &["INBOX"], 2);
        assert_eq!(mail.check(m).len(), 1);
        mail.add(ME, "jordan@harb0rbank.example", &["SENT"], 3);
        assert_eq!(mail.check(m), []);
    }

    /// Gives an email a body with a link that shows one site and goes to another.
    fn mislead(mail: &Mail, message: MessageId, shown: &str) {
        let html = format!("<a href=\"https://evil.test\">https://{shown}</a>");
        mail.0
            .conn()
            .execute(
                "INSERT INTO message_bodies (message_id, account_id, html, parts_version, fetched_at)
                 VALUES (?1, ?4, ?2, ?3, 0)",
                params![message, html, store::PARTS_VERSION, mail.1],
            )
            .unwrap();
    }

    #[test]
    fn a_shared_mail_service_you_know_vouches_for_no_one_on_it() {
        let mut mail = Mail::new();
        accounts::upsert(
            &mail.0.conn(),
            &accounts::NewAccount {
                google_sub: "b",
                email: "alex@gmail.example",
                display_name: None,
                avatar_url: None,
                oauth_client: "default",
            },
        )
        .unwrap();
        // Someone at a company and someone at each service, written to.
        for to in ["maya@harborbank.example", "maya@yahoo.example"] {
            mail.add(ME, to, &["SENT"], 1);
        }
        for (from, shown, flagged) in [
            // A stranger, on the service of the person's own account too.
            ("jordan@yahoo.example", "shop.example", true),
            ("jordan@gmail.example", "shop.example", true),
            // The service's own address shown isn't the sender's own site.
            ("jordan@yahoo.example", "yahoo.example", true),
            // The one written to, the person's other account, a colleague
            // of someone written to.
            ("Maya@yahoo.example", "shop.example", false),
            ("alex@gmail.example", "shop.example", false),
            ("jordan@harborbank.example", "shop.example", false),
        ] {
            let m = mail.add(from, ME, &["INBOX"], 2);
            mislead(&mail, m, shown);
            let expected = Suspicion::Link {
                shown: shown.into(),
                goes_to: "evil.test".into(),
            };
            let expected: &[Suspicion] = if flagged { &[expected] } else { &[] };
            assert_eq!(mail.check(m), expected, "{from} {shown}");
        }
    }

    #[test]
    fn shared_mail_services_are_told_from_companies() {
        for site in ["gmail.com", "yahoo.co.uk", "live.com"] {
            assert!(is_shared(site), "{site}");
        }
        for site in ["harborbank.example", "live.example", "mygmail.example"] {
            assert!(!is_shared(site), "{site}");
        }
    }

    #[test]
    fn links_are_judged_only_in_mail_known_not_to_be_a_lists() {
        let mut mail = Mail::new();
        let m = mail.add("help@somewhere.example", ME, &["INBOX"], 1);
        mislead(&mail, m, "shop.example");
        assert_eq!(
            mail.check(m),
            [Suspicion::Link {
                shown: "shop.example".into(),
                goes_to: "evil.test".into(),
            }]
        );
        for list in [Some(r#"{"web":"https://somewhere.example/leave"}"#), None] {
            mail.0
                .conn()
                .execute(
                    "UPDATE messages SET list_json = ?2 WHERE id = ?1",
                    params![m, list],
                )
                .unwrap();
            assert_eq!(mail.check(m), []);
        }
    }
}
