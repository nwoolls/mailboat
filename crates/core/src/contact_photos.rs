//! Contact photos: the pictures people chose for themselves in Google,
//! shown beside their name in the list and the reader.
//!
//! The People API gives each contact's photo address with the contacts
//! (saved contacts and Gmail's automatic "other contacts", read once per
//! launch: `compose::contacts::refresh_google`). The letter Google draws for
//! someone without a photo (`default`) is left out, so the app shows its own
//! initial instead. After a sync pass, each account downloads the photos it
//! doesn't have yet, or whose address changed, and keeps them in the
//! encrypted cache, so showing one makes no request. Only Google's own image
//! host is asked (`is_google_photo`), redirects included, through a client
//! built like the image client (public addresses only, no proxy:
//! `mail::prefetch`), and only small raster images are kept.
//!
//! Photos belong to an account, like the contacts they come from: the same
//! address can have a different photo in another account. The window reads
//! the list of photos (`index`, IDs only) and each photo by its ID
//! (`data_url`); a new photo comes under a new ID, so the window knows it
//! changed without reading the others again.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::task::JoinSet;

use crate::db::Db;
use crate::error::Result;
use crate::gmail::types::PersonPhoto;
use crate::mail::saved_image::fetch_web_image;
use crate::model::{AccountId, ContactPhotoId};

/// A photo larger than this isn't kept. Google's contact photos are about
/// a hundred pixels across, a few kilobytes.
pub const MAX_PHOTO_BYTES: usize = 512 * 1024;
/// Photos downloaded per account per pass; the rest come in later passes.
pub const PHOTOS_PER_PASS: usize = 300;
/// Downloads at once.
const PARALLEL: usize = 4;
/// A pass starts no new downloads after this long, so a slow image host
/// holds up the account's next mail check by about this much at most (plus
/// the downloads already running); the rest wait for the next pass.
const PASS_BUDGET: Duration = Duration::from_secs(30);
/// How long one photo may take.
const PHOTO_TIMEOUT: Duration = Duration::from_secs(10);
/// The kinds of image kept (no SVG).
const KINDS: [&str; 4] = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/// The address of a contact's own photo: one saved on the contact before
/// the person's Google profile photo, the primary one among equals, never
/// the letter Google draws for people without one, and only from Google's
/// image host.
pub fn own_photo(photos: &[PersonPhoto]) -> Option<String> {
    photos
        .iter()
        .filter(|p| !p.default && is_google_photo(&p.url))
        .min_by_key(|p| (is_profile(p), !p.metadata.primary))
        .map(|p| p.url.clone())
}

/// Whether a photo comes from the person's Google profile rather than a
/// contact entry.
fn is_profile(photo: &PersonPhoto) -> bool {
    matches!(
        photo.metadata.source.kind.as_str(),
        "PROFILE" | "ACCOUNT" | "DOMAIN_PROFILE"
    )
}

/// Whether an address is on Google's image host, over HTTPS.
pub fn is_google_photo(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host_str()
                .is_some_and(|h| h.ends_with(".googleusercontent.com"))
    })
}

/// A photo the cache holds, without its picture.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ContactPhoto {
    pub id: ContactPhotoId,
    pub account_id: AccountId,
    pub email: String,
}

/// Every photo the cache holds, for every account.
pub fn index(conn: &Connection) -> Result<Vec<ContactPhoto>> {
    let mut stmt = conn.prepare("SELECT id, account_id, email FROM contact_photos ORDER BY id")?;
    let rows = stmt.query_map([], |r| {
        Ok(ContactPhoto {
            id: r.get(0)?,
            account_id: r.get(1)?,
            email: r.get(2)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// A photo as a `data:` URL, or `None` if it's gone.
pub fn data_url(conn: &Connection, id: ContactPhotoId) -> Result<Option<String>> {
    let found: Option<(String, Vec<u8>)> = conn
        .query_row(
            "SELECT mime, data FROM contact_photos WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    Ok(found.map(|(mime, data)| {
        format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(data)
        )
    }))
}

/// What one pass did, for the sync log (counts only).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PhotoReport {
    pub downloaded: usize,
    pub failed: usize,
    pub removed: usize,
    /// Photos still to download, left for the next pass (the limit or the
    /// time budget). Photos that failed aren't counted.
    pub left: usize,
}

impl PhotoReport {
    pub fn changed(&self) -> bool {
        self.downloaded + self.removed > 0
    }
}

/// The client photos are downloaded with: the image client's guards
/// (public addresses only, no proxy, HTTPS only), and a redirect is followed
/// only to an address `allowed` accepts, so a photo can't lead the app to
/// another host.
pub fn photo_client(allowed: fn(&str) -> bool) -> Result<reqwest::Client> {
    crate::mail::prefetch::public_client_builder()
        .https_only(true)
        .timeout(PHOTO_TIMEOUT)
        .redirect(photo_redirects(allowed))
        .build()
        .map_err(|e| crate::CoreError::Other(format!("photo client: {e}")))
}

/// Follows a redirect only to an address `allowed` accepts (which never
/// includes the local network: `is_google_photo` takes Google's host only),
/// up to reqwest's usual ten.
pub fn photo_redirects(allowed: fn(&str) -> bool) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        if !allowed(attempt.url().as_str()) {
            attempt.error("a photo redirected away from Google's image host")
        } else {
            reqwest::redirect::Policy::default().redirect(attempt)
        }
    })
}

/// Brings an account's photos in step with its contacts: removes the
/// photos of people who no longer have one (or are no longer contacts),
/// and downloads new and changed ones, up to `PHOTOS_PER_PASS` and for
/// about `PASS_BUDGET`. A photo that fails is added to `failed`, which the
/// caller keeps until the next launch, and isn't asked again meanwhile, so
/// the others get their turn; one whose address changed keeps showing the
/// old picture until the new one is in. `allowed` says which addresses may
/// be asked (`is_google_photo`; tests pass their stand-in server).
pub async fn download(
    db: &Db,
    http: &reqwest::Client,
    account: AccountId,
    allowed: fn(&str) -> bool,
    failed: &mut HashSet<(String, String)>,
) -> Result<PhotoReport> {
    let mut report = PhotoReport::default();
    let wanted = wanted(&db.conn(), account, allowed)?;
    let missing: Vec<(String, String, String)> = {
        let mut conn = db.conn();
        let tx = conn.transaction()?;
        let held: Vec<(String, String)> = {
            let mut stmt =
                tx.prepare("SELECT email, url FROM contact_photos WHERE account_id = ?1")?;
            let rows = stmt.query_map([account], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (email, _) in &held {
            if !wanted.contains_key(&email.to_lowercase()) {
                tx.execute(
                    "DELETE FROM contact_photos WHERE account_id = ?1 AND email = ?2",
                    params![account, email],
                )?;
                report.removed += 1;
            }
        }
        tx.commit()?;
        let have: HashSet<(String, &str)> = held
            .iter()
            .map(|(e, u)| (e.to_lowercase(), u.as_str()))
            .collect();
        // (address in lowercase, photo, address as the contacts hold it)
        let mut missing: Vec<(String, String, String)> = wanted
            .into_iter()
            .map(|(email, (url, as_held))| (email, url, as_held))
            .filter(|(email, url, _)| !have.contains(&(email.clone(), url.as_str())))
            .filter(|(email, url, _)| !failed.contains(&(email.clone(), url.clone())))
            .collect();
        missing.sort();
        missing
    };
    let started = tokio::time::Instant::now();
    let mut asked = 0;
    for chunk in missing.chunks(PARALLEL) {
        if asked >= PHOTOS_PER_PASS || started.elapsed() >= PASS_BUDGET {
            break;
        }
        asked += chunk.len();
        let mut set = JoinSet::new();
        for (email, url, as_held) in chunk {
            let http = http.clone();
            let (email, url, as_held) = (email.clone(), url.clone(), as_held.clone());
            set.spawn(async move {
                let got = fetch_web_image(&http, &url, MAX_PHOTO_BYTES).await;
                (email, url, as_held, got)
            });
        }
        while let Some(joined) = set.join_next().await {
            match joined {
                Ok((email, url, as_held, Ok((bytes, mime, _))))
                    if KINDS.contains(&mime.as_str()) =>
                {
                    let photo = Photo {
                        email: &email,
                        as_held: &as_held,
                        url: &url,
                        mime: &mime,
                        data: &bytes,
                    };
                    if store(&mut db.conn(), account, &photo)? {
                        report.downloaded += 1;
                    }
                }
                Ok((email, url, _, _)) => {
                    failed.insert((email, url));
                    report.failed += 1;
                }
                Err(_) => report.failed += 1,
            }
        }
    }
    report.left = missing.len() - asked.min(missing.len());
    Ok(report)
}

/// Each address's photo, and the address as the contacts hold it, by
/// lowercased address: a saved contact's photo wins over an automatic
/// contact's.
fn wanted(
    conn: &Connection,
    account: AccountId,
    allowed: fn(&str) -> bool,
) -> Result<HashMap<String, (String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT email, photo_url FROM google_contacts
         WHERE account_id = ?1 AND photo_url IS NOT NULL
         ORDER BY kind = 'saved' DESC, id",
    )?;
    let rows = stmt.query_map([account], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut wanted = HashMap::new();
    for row in rows {
        let (email, url) = row?;
        if allowed(&url) {
            wanted.entry(email.to_lowercase()).or_insert((url, email));
        }
    }
    Ok(wanted)
}

/// A downloaded photo. `email` is the address in lowercase, as the cache
/// keeps it; `as_held` is the address as the contacts hold it (SQLite's
/// NOCASE folds only ASCII, so the contacts are looked up by that).
struct Photo<'a> {
    email: &'a str,
    as_held: &'a str,
    url: &'a str,
    mime: &'a str,
    data: &'a [u8],
}

/// Saves a photo, replacing the address's old one under a new ID, in one
/// transaction. Returns false, and saves nothing, when the contacts no
/// longer give the address this photo (they were read again during the
/// download) or the cache already holds it.
fn store(conn: &mut Connection, account: AccountId, photo: &Photo) -> Result<bool> {
    let Photo {
        email,
        as_held,
        url,
        mime,
        data,
    } = *photo;
    let tx = conn.transaction()?;
    let still_wanted: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM google_contacts
                        WHERE account_id = ?1 AND email = ?4 AND photo_url = ?3)
            AND NOT EXISTS (SELECT 1 FROM contact_photos
                            WHERE account_id = ?1 AND email = ?2 AND url = ?3)",
        params![account, email, url, as_held],
        |r| r.get(0),
    )?;
    if !still_wanted {
        return Ok(false);
    }
    tx.execute(
        "DELETE FROM contact_photos WHERE account_id = ?1 AND email = ?2",
        params![account, email],
    )?;
    tx.execute(
        "INSERT INTO contact_photos (account_id, email, url, mime, data) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![account, email, url, mime, data],
    )?;
    tx.commit()?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gmail::types::PhotoMetadata;

    fn photo(url: &str, default: bool, primary: bool) -> PersonPhoto {
        PersonPhoto {
            url: url.into(),
            default,
            metadata: PhotoMetadata {
                primary,
                source: Default::default(),
            },
        }
    }

    fn from(source: &str, mut p: PersonPhoto) -> PersonPhoto {
        p.metadata.source.kind = source.into();
        p
    }

    #[test]
    fn a_photo_saved_on_the_contact_wins_over_the_profiles() {
        let saved = "https://lh3.googleusercontent.com/saved=s100";
        let profile = "https://lh3.googleusercontent.com/profile=s100";
        assert_eq!(
            own_photo(&[
                from("PROFILE", photo(profile, false, true)),
                from("OTHER_CONTACT", photo(saved, false, false)),
            ])
            .as_deref(),
            Some(saved)
        );
        assert_eq!(
            own_photo(&[
                from("PROFILE", photo(profile, false, true)),
                from("OTHER_CONTACT", photo(saved, true, false)),
            ])
            .as_deref(),
            Some(profile)
        );
    }

    #[test]
    fn the_letter_google_draws_is_not_a_photo() {
        let url = "https://lh3.googleusercontent.com/a/letter=s100";
        assert_eq!(own_photo(&[photo(url, true, true)]), None);
    }

    #[test]
    fn the_primary_photo_wins() {
        let a = "https://lh3.googleusercontent.com/a=s100";
        let b = "https://lh3.googleusercontent.com/b=s100";
        assert_eq!(
            own_photo(&[photo(a, false, false), photo(b, false, true)]).as_deref(),
            Some(b)
        );
        assert_eq!(own_photo(&[photo(a, false, false)]).as_deref(), Some(a));
    }

    #[test]
    fn only_googles_image_host_over_https() {
        assert!(is_google_photo("https://lh3.googleusercontent.com/a=s100"));
        assert!(!is_google_photo("http://lh3.googleusercontent.com/a=s100"));
        assert!(!is_google_photo(
            "https://googleusercontent.com.x.example/a"
        ));
        assert!(!is_google_photo("https://x.example/a.png"));
        assert!(!is_google_photo("not a url"));
    }
}
