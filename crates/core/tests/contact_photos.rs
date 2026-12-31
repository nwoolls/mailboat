//! Contact photos: the People API's photo addresses are kept with the
//! contacts, and each account downloads its own copies, replaced when a
//! photo changes and removed when it's gone.

use crate::common;

use common::*;
use std::collections::HashSet;

use mail_core::compose::contacts;
use mail_core::contact_photos::{self, ContactPhoto};
use mail_core::db::{accounts, Db};
use mail_core::model::AccountId;
use wiremock::matchers::{path, query_param_contains};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// The first bytes of a PNG, enough to stand for a photo.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nmade-up";

fn add_account(db: &Db, sub: &str) -> AccountId {
    accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email: &format!("{sub}@x.example"),
            display_name: Some("Me"),
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id
}

fn contact(db: &Db, account: AccountId, email: &str, kind: &str, photo: Option<&str>) {
    db.conn()
        .execute(
            "INSERT INTO google_contacts (account_id, email, kind, photo_url) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![account, email, kind, photo],
        )
        .unwrap();
}

fn plain_client() -> reqwest::Client {
    reqwest::Client::new()
}

fn anywhere(_: &str) -> bool {
    true
}

async fn photo_server() -> MockServer {
    let server = MockServer::start().await;
    for (p, body) in [
        ("/maya.png", PNG),
        ("/maya-new.png", b"\x89PNG new" as &[u8]),
    ] {
        Mock::given(path(p))
            .respond_with(ResponseTemplate::new(200).set_body_raw(body.to_vec(), "image/png"))
            .mount(&server)
            .await;
    }
    Mock::given(path("/page.html"))
        .respond_with(ResponseTemplate::new(200).set_body_raw("<p>no</p>", "text/html"))
        .mount(&server)
        .await;
    Mock::given(path("/drawing.svg"))
        .respond_with(ResponseTemplate::new(200).set_body_raw("<svg/>", "image/svg+xml"))
        .mount(&server)
        .await;
    server
}

fn index(db: &Db) -> Vec<ContactPhoto> {
    contact_photos::index(&db.conn()).unwrap()
}

#[tokio::test]
async fn contacts_keep_their_own_photo_but_not_googles_letter() {
    let server = MockServer::start().await;
    Mock::given(path("/v1/people/me/connections"))
        .and(query_param_contains("personFields", "photos"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "connections": [
                { "emailAddresses": [{ "value": "maya@x.example" }],
                  "photos": [{ "url": "https://lh3.googleusercontent.com/maya=s100" }] },
                { "emailAddresses": [{ "value": "jordan@x.example" }],
                  "photos": [{ "url": "https://lh3.googleusercontent.com/letter=s100", "default": true }] }
            ]
        })))
        .mount(&server)
        .await;
    Mock::given(path("/v1/otherContacts"))
        .and(query_param_contains("readMask", "photos"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "otherContacts": [
                { "emailAddresses": [{ "value": "priya@x.example" }],
                  "photos": [{ "url": "https://lh3.googleusercontent.com/priya=s100", "metadata": { "primary": true } }] }
            ]
        })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    contacts::refresh_google(&db, &gmail, a).await.unwrap();
    let photo = |email: &str| -> Option<String> {
        db.conn()
            .query_row(
                "SELECT photo_url FROM google_contacts WHERE email = ?1",
                [email],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(
        photo("maya@x.example").as_deref(),
        Some("https://lh3.googleusercontent.com/maya=s100")
    );
    assert_eq!(photo("jordan@x.example"), None);
    assert_eq!(
        photo("priya@x.example").as_deref(),
        Some("https://lh3.googleusercontent.com/priya=s100")
    );
}

#[tokio::test]
async fn other_contacts_ask_for_the_google_profile_and_keep_its_photo() {
    let server = MockServer::start().await;
    Mock::given(path("/v1/people/me/connections"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .mount(&server)
        .await;
    // Only a request that asks for the profile gets the profile's photo.
    Mock::given(path("/v1/otherContacts"))
        .and(query_param_contains("sources", "READ_SOURCE_TYPE_PROFILE"))
        .and(query_param_contains("sources", "READ_SOURCE_TYPE_CONTACT"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "otherContacts": [
                { "emailAddresses": [{ "value": "sam@x.example" }],
                  "photos": [
                    { "url": "https://lh3.googleusercontent.com/letter=s100", "default": true,
                      "metadata": { "source": { "type": "OTHER_CONTACT" } } },
                    { "url": "https://lh3.googleusercontent.com/sam=s100",
                      "metadata": { "primary": true, "source": { "type": "PROFILE" } } }
                  ] }
            ]
        })))
        .mount(&server)
        .await;
    Mock::given(path("/v1/otherContacts"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "otherContacts": [{ "emailAddresses": [{ "value": "sam@x.example" }] }]
        })))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let (gmail, _) = client(&server.uri());
    contacts::refresh_google(&db, &gmail, a).await.unwrap();
    let photo: Option<String> = db
        .conn()
        .query_row(
            "SELECT photo_url FROM google_contacts WHERE email = 'sam@x.example'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        photo.as_deref(),
        Some("https://lh3.googleusercontent.com/sam=s100")
    );
}

#[tokio::test]
async fn photos_are_downloaded_once_replaced_when_changed_and_removed_when_gone() {
    let server = photo_server().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let maya = format!("{}/maya.png", server.uri());
    contact(&db, a, "maya@x.example", "saved", Some(&maya));
    contact(&db, a, "jordan@x.example", "other", None);

    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!((r.downloaded, r.failed, r.removed), (1, 0, 0));
    let first = index(&db);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].email, "maya@x.example");
    assert_eq!(first[0].account_id, a);
    let url = contact_photos::data_url(&db.conn(), first[0].id)
        .unwrap()
        .unwrap();
    assert!(url.starts_with("data:image/png;base64,"), "{url}");

    // Nothing new: nothing asked.
    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert!(!r.changed());
    assert_eq!(index(&db), first);

    // A new photo comes under a new ID.
    db.conn()
        .execute(
            "UPDATE google_contacts SET photo_url = ?1 WHERE email = 'maya@x.example'",
            [format!("{}/maya-new.png", server.uri())],
        )
        .unwrap();
    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!(r.downloaded, 1);
    let second = index(&db);
    assert_eq!(second.len(), 1);
    assert_ne!(second[0].id, first[0].id);
    assert_eq!(
        contact_photos::data_url(&db.conn(), first[0].id).unwrap(),
        None
    );

    // No longer a contact: the photo goes.
    db.conn()
        .execute("DELETE FROM google_contacts", [])
        .unwrap();
    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!(r.removed, 1);
    assert!(index(&db).is_empty());
}

#[tokio::test]
async fn only_raster_images_from_allowed_addresses_are_kept() {
    let server = photo_server().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    contact(
        &db,
        a,
        "page@x.example",
        "saved",
        Some(&format!("{}/page.html", server.uri())),
    );
    contact(
        &db,
        a,
        "svg@x.example",
        "saved",
        Some(&format!("{}/drawing.svg", server.uri())),
    );
    contact(
        &db,
        a,
        "gone@x.example",
        "saved",
        Some(&format!("{}/missing.png", server.uri())),
    );
    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!((r.downloaded, r.failed), (0, 3));
    assert!(index(&db).is_empty());

    // The app's own rule asks only Google's image host.
    contact(
        &db,
        a,
        "maya@x.example",
        "saved",
        Some(&format!("{}/maya.png", server.uri())),
    );
    let r = contact_photos::download(
        &db,
        &plain_client(),
        a,
        contact_photos::is_google_photo,
        &mut HashSet::new(),
    )
    .await
    .unwrap();
    assert_eq!((r.downloaded, r.failed), (0, 0));
    assert!(server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .all(|req| req.url.path() != "/maya.png"));
}

#[tokio::test]
async fn each_account_has_its_own_photos_and_a_saved_contacts_photo_wins() {
    let server = photo_server().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    let b = add_account(&db, "b");
    let old = format!("{}/maya.png", server.uri());
    let new = format!("{}/maya-new.png", server.uri());
    // In account a, Maya is both an automatic and a saved contact.
    contact(&db, a, "maya@x.example", "other", Some(&old));
    contact(&db, a, "MAYA@x.example", "saved", Some(&new));
    contact(&db, b, "maya@x.example", "other", Some(&old));
    for account in [a, b] {
        contact_photos::download(&db, &plain_client(), account, anywhere, &mut HashSet::new())
            .await
            .unwrap();
    }
    let photos = index(&db);
    assert_eq!(photos.len(), 2);
    let url_of = |account: AccountId| -> String {
        db.conn()
            .query_row(
                "SELECT url FROM contact_photos WHERE account_id = ?1",
                [account],
                |r| r.get(0),
            )
            .unwrap()
    };
    assert_eq!(url_of(a), new);
    assert_eq!(url_of(b), old);

    // Removing an account takes its photos with it.
    db.conn()
        .execute("DELETE FROM accounts WHERE id = ?1", [a])
        .unwrap();
    let left = index(&db);
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].account_id, b);
}

#[tokio::test]
async fn a_photo_that_failed_is_not_asked_again_until_the_next_launch() {
    let server = photo_server().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    contact(
        &db,
        a,
        "gone@x.example",
        "saved",
        Some(&format!("{}/missing.png", server.uri())),
    );
    // The worker keeps this for the launch.
    let mut failed = HashSet::new();
    for _ in 0..2 {
        let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut failed)
            .await
            .unwrap();
        assert_eq!(r.left, 0);
    }
    let asked = |p: &'static str| {
        let server = &server;
        async move {
            server
                .received_requests()
                .await
                .unwrap()
                .iter()
                .filter(|req| req.url.path() == p)
                .count()
        }
    };
    assert_eq!(asked("/missing.png").await, 1);
    // A new launch tries it again.
    contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!(asked("/missing.png").await, 2);
}

fn not_elsewhere(url: &str) -> bool {
    !url.contains("/elsewhere")
}

#[tokio::test]
async fn a_photo_redirected_to_another_host_is_not_followed() {
    let server = photo_server().await;
    for (from, to) in [("/moved.png", "/maya.png"), ("/away.png", "/elsewhere.png")] {
        Mock::given(path(from))
            .respond_with(
                ResponseTemplate::new(302)
                    .insert_header("location", format!("{}{to}", server.uri())),
            )
            .mount(&server)
            .await;
    }
    Mock::given(path("/elsewhere.png"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(PNG.to_vec(), "image/png"))
        .mount(&server)
        .await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    contact(
        &db,
        a,
        "maya@x.example",
        "saved",
        Some(&format!("{}/moved.png", server.uri())),
    );
    contact(
        &db,
        a,
        "sam@x.example",
        "saved",
        Some(&format!("{}/away.png", server.uri())),
    );
    let http = reqwest::Client::builder()
        .redirect(contact_photos::photo_redirects(not_elsewhere))
        .build()
        .unwrap();
    let r = contact_photos::download(&db, &http, a, not_elsewhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!((r.downloaded, r.failed), (1, 1));
    let photos = index(&db);
    assert_eq!(photos.len(), 1);
    assert_eq!(photos[0].email, "maya@x.example");
    assert!(server
        .received_requests()
        .await
        .unwrap()
        .iter()
        .all(|req| req.url.path() != "/elsewhere.png"));
}

#[tokio::test]
async fn an_address_with_an_uppercase_accented_letter_keeps_its_photo() {
    let server = photo_server().await;
    let db = Db::open_in_memory().unwrap();
    let a = add_account(&db, "a");
    // SQLite's NOCASE folds only ASCII, so the cache's lowercase address
    // doesn't find this contact; the save looks it up as held.
    contact(
        &db,
        a,
        "Élodie@x.example",
        "saved",
        Some(&format!("{}/maya.png", server.uri())),
    );
    let r = contact_photos::download(&db, &plain_client(), a, anywhere, &mut HashSet::new())
        .await
        .unwrap();
    assert_eq!((r.downloaded, r.failed), (1, 0));
    assert_eq!(index(&db)[0].email, "élodie@x.example");
}
