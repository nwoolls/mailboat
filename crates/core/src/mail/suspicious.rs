//! Whether an email's sender looks like someone else: a domain that
//! imitates one the person knows, or a link whose text shows one site and
//! goes to another. **Nothing in the app shows this yet**: a wrong warning
//! teaches people to ignore the right ones, so the rules start strict and
//! are tried on real mail first (docs/ROADMAP.md → 0.7.0).
//!
//! It is all worked out from the cache; no address is looked up anywhere.
//! What it misses on purpose is listed at each rule.

use std::cell::RefCell;
use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension};
use url::Url;

use super::{entities::decode_entities, links};
use crate::compose::contacts;
use crate::db::store;
use crate::error::Result;
use crate::model::MessageId;

/// Why an email looks suspicious.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Suspicion {
    /// The sender's domain is easily read as one the person knows.
    Imitates { domain: String, known: String },
    /// A link's text is one site's address and it goes to another's.
    Link { shown: String, goes_to: String },
}

/// Someone who only writes to the person (a bank, a store) is known once
/// this many of their emails have come, over at least `KNOWN_DAYS`. Fewer
/// could be the imitation itself.
const KNOWN_EMAILS: i64 = 3;
const KNOWN_DAYS: i64 = 30;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A one-letter difference counts only in names this long. Short ones are
/// a letter apart by chance all the time.
const TYPO_LENGTH: usize = 7;

/// Services that put their own address in front of every link in the mail
/// they check, for whole companies.
const LINK_CHECKERS: &[&str] = &[
    "outlook.com",
    "urldefense.com",
    "proofpoint.com",
    "mimecast.com",
    "mimecastprotect.com",
    "barracudanetworks.com",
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
    "proton",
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
    "qq.com",
    "tuta.com",
    "web.de",
    "zoho.com",
    "zohomail.com",
];

/// The domains the person deals with (as `site` gives them): their own
/// accounts', those they've written to, and those that have written to them
/// for a while. Read once for many emails.
#[derive(Debug, Default)]
pub struct Known(HashSet<String>);

impl Known {
    pub fn load(conn: &Connection) -> Result<Known> {
        let mut stmt = conn.prepare(
            "WITH sent AS MATERIALIZED (
               SELECT m.id, m.to_json, m.cc_json FROM labels l
               JOIN message_labels ml ON ml.label_id = l.id
               JOIN messages m ON m.id = ml.message_id
               WHERE l.gmail_label_id = 'SENT'),
             junk AS MATERIALIZED (
               SELECT ml.message_id FROM labels l
               JOIN message_labels ml ON ml.label_id = l.id
               WHERE l.gmail_label_id IN ('SPAM', 'TRASH'))
             SELECT email FROM accounts
             UNION SELECT json_extract(j.value, '$.email') FROM sent, json_each(sent.to_json) j
             UNION SELECT json_extract(j.value, '$.email') FROM sent, json_each(sent.cc_json) j
             UNION SELECT from_email FROM messages
               WHERE id NOT IN (SELECT message_id FROM junk)
               GROUP BY lower(from_email)
               HAVING COUNT(*) >= ?1 AND MAX(internal_date) - MIN(internal_date) >= ?2",
        )?;
        let emails = stmt
            .query_map(params![KNOWN_EMAILS, KNOWN_DAYS * DAY_MS], |r| {
                r.get::<_, Option<String>>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(Known(
            emails
                .iter()
                .flatten()
                .filter_map(|e| site(host_of(e)?))
                .collect(),
        ))
    }

    /// The known domain that `host` (an email's or a link's) imitates.
    ///
    /// Left alone: the same name under another ending (`example.net` for
    /// `example.com`, which companies often hold both of), names with a word
    /// added (`example-support.com`), and names that differ in a digit or a
    /// final "s".
    fn imitated_by(&self, host: &str) -> Option<&str> {
        let host = host.trim_end_matches('.').to_ascii_lowercase();
        let domain = site(&host)?;
        if self.0.contains(&domain) {
            return None;
        }
        let under = host.strip_suffix(&domain).unwrap_or_default();
        let (name, ending) = split(&domain)?;
        // The first by name, so the answer is the same every time.
        self.0
            .iter()
            .filter(|known| {
                let Some((known_name, known_ending)) = split(known) else {
                    return false;
                };
                // "bank.example.evil.example": the real name comes first,
                // where a narrow window cuts the rest off.
                let dressed = format!(".{under}").contains(&format!(".{known}."));
                let looks_alike = name != known_name && looks(name) == looks(known_name);
                let typo = ending == known_ending && is_typo(name, known_name);
                dressed || looks_alike || typo
            })
            .min()
            .map(String::as_str)
    }
}

/// What looks suspicious in one email. Empty for one the person sent, one
/// from someone they've written to and one from a domain they know. On a
/// shared mail service only the address counts, not the domain.
pub fn check(conn: &Connection, known: &Known, message: MessageId) -> Result<Vec<Suspicion>> {
    let row: Option<(Option<String>, Option<String>, bool)> = conn
        .query_row(
            "SELECT m.from_email, m.list_json,
               EXISTS (SELECT 1 FROM message_labels ml JOIN labels l ON l.id = ml.label_id
                       WHERE ml.message_id = m.id AND l.gmail_label_id IN ('SENT', 'DRAFT'))
               OR EXISTS (SELECT 1 FROM accounts a WHERE lower(a.email) = lower(m.from_email))
             FROM messages m WHERE m.id = ?1",
            [message],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((Some(sender), list, mine)) = row else {
        return Ok(Vec::new());
    };
    let Some(domain) = host_of(&sender).and_then(site) else {
        return Ok(Vec::new());
    };
    let known_company = known.0.contains(&domain) && !is_shared(&domain);
    if mine || known_company || contacts::wrote_to(conn, &sender)? {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    if let Some(imitated) = host_of(&sender).and_then(|h| known.imitated_by(h)) {
        found.push(Suspicion::Imitates {
            domain: domain.clone(),
            known: imitated.to_string(),
        });
    }
    // A newsletter's links go through the service that sends it, which
    // counts the clicks. Whether it's one isn't known until its headers have
    // been read (NULL), so that waits too.
    if is_not_a_list(list.as_deref()) {
        if let Some(html) = store::get_body(conn, message)?.and_then(|b| b.html) {
            found.extend(misleading_link(known, &domain, &html));
        }
    }
    Ok(found)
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
/// the sender's own site (its links can go through a service that counts
/// clicks; a shared mail service isn't the sender's), a link that carries the address shown (`?url=https://…`), and
/// companies' link checkers.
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
        let same_name = split(&shown).map(|s| s.0) == split(&goes_to).map(|s| s.0);
        if same_name
            || (shown == sender && !is_shared(sender))
            || LINK_CHECKERS.contains(&goes_to.as_str())
            || carries(&target, &shown)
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
    let text = decode_entities(text);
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
    (explicit || known.0.contains(&shown)).then_some(shown)
}

/// Whether a link says in its query that it goes on to `shown`.
fn carries(link: &Url, shown: &str) -> bool {
    link.query_pairs().any(|(_, value)| {
        Url::parse(&value)
            .ok()
            .and_then(|u| site(u.host_str()?))
            .is_some_and(|s| s == shown)
    })
}

/// Each link outside a quoted email: where it goes, and its text.
fn anchors(html: &str) -> Vec<(String, String)> {
    use lol_html::{element, rewrite_str, text, RewriteStrSettings};
    const QUOTED: &str = "blockquote a[href], .gmail_quote a[href]";
    let found = RefCell::new(Vec::<(String, String, bool)>::new());
    // Handlers run in the order they're added, so a quoted link is listed
    // by the first and marked by the second.
    let read = rewrite_str(
        html,
        RewriteStrSettings::new()
            .append_element_content_handler(element!("a[href]", |el| {
                let href = decode_entities(&el.get_attribute("href").unwrap_or_default());
                found.borrow_mut().push((href, String::new(), false));
                Ok(())
            }))
            .append_element_content_handler(element!(QUOTED, |_| {
                if let Some(last) = found.borrow_mut().last_mut() {
                    last.2 = true;
                }
                Ok(())
            }))
            .append_element_content_handler(text!("a[href]", |t| {
                if let Some(last) = found.borrow_mut().last_mut() {
                    last.1.push_str(t.as_str());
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
        .filter(|(_, _, quoted)| !quoted)
        .map(|(href, text, _)| (href, text))
        .collect()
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
    use super::*;
    use crate::db::store::{upsert_thread, IncomingMessage, IncomingThread};
    use crate::db::{accounts, Db};
    use crate::model::{AccountId, Address};

    fn known(domains: &[&str]) -> Known {
        Known(domains.iter().map(|d| d.to_string()).collect())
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
            // A letter off a short name.
            "acne.example",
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
    }

    #[test]
    fn an_ordinary_link_is_not() {
        for (href, text) in [
            // The same site, or the same name under another ending.
            ("https://login.shop.example/a", "https://shop.example"),
            ("https://shop.test/a", "https://shop.example"),
            // Text that isn't an address.
            ("https://evil.test/a", "Sign in at harborbank.example"),
            ("https://evil.test/a", "Harbor Bank"),
            ("https://evil.test/a", ""),
            ("https://evil.test/a", "notes.md"),
            ("https://evil.test/a", "maya@harborbank.example"),
            ("mailto:maya@evil.test", "https://harborbank.example"),
            // The sender's own site, through a service that counts clicks.
            ("https://clicks.test/a", "https://www.sender.example"),
            // It says where it goes on to.
            (
                "https://go.test/?url=https%3A%2F%2Fwww.shop.example%2Fa&amp;x=1",
                "https://shop.example/a",
            ),
            // A company's link checker.
            (
                "https://urldefense.com/v3/__https:/shop.example__;!!x",
                "https://shop.example",
            ),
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
                "UPDATE messages SET list_json = '{}' WHERE gmail_message_id = ?1",
                [&id],
            )
            .unwrap();
            conn.query_row(
                "SELECT id FROM messages WHERE gmail_message_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap()
        }

        fn check(&self, message: MessageId) -> Vec<Suspicion> {
            let conn = self.0.conn();
            check(&conn, &Known::load(&conn).unwrap(), message).unwrap()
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
    fn someone_you_wrote_to_is_never_suspicious() {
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
