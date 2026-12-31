//! Calendar events made from emails (`mail_core::email_events`), against a
//! stand-in Google Calendar.

use crate::common;

use common::*;
use mail_core::db::{accounts, query, store, Db};
use mail_core::email_events::{self, Hours, NewEmailEvent};
use mail_core::gmail::parse;
use mail_core::gmail::types::Thread;
use mail_core::model::*;
use mail_core::CoreError;
use serde_json::{json, Value};
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockBuilder, MockServer, ResponseTemplate};

const EVENTS: &str = "/calendar/v3/calendars/primary/events";
const LINK: &str = "https://www.google.com/calendar/event?eid=abc";

fn add_email(db: &Db, sub: &str) -> MessageId {
    let account = accounts::upsert(
        &db.conn(),
        &accounts::NewAccount {
            google_sub: sub,
            email: &format!("{sub}@x.example"),
            display_name: None,
            avatar_url: None,
            oauth_client: "default",
        },
    )
    .unwrap()
    .id;
    let thread: Thread = serde_json::from_value(fixture_json("thread_t1.json")).unwrap();
    let id =
        store::upsert_thread(&mut db.conn(), account, &parse::thread_to_incoming(&thread)).unwrap();
    query::thread_detail(&db.conn(), id).unwrap().messages[0].id
}

async fn setup() -> (Db, MockServer, MessageId) {
    let db = Db::open_in_memory().unwrap();
    let message = add_email(&db, "maya");
    (db, MockServer::start().await, message)
}

fn event(message: MessageId) -> NewEmailEvent {
    NewEmailEvent {
        message_id: message,
        title: " Cabin weekend ".into(),
        date: "2027-01-02".into(),
        last_date: "2027-01-02".into(),
        hours: Some(Hours {
            start: "10:00".into(),
            end: "11:00".into(),
        }),
        place: "Trailhead".into(),
        guests: vec![Address {
            name: Some("Jordan Park".into()),
            email: "jordan@x.example".into(),
        }],
        invite: false,
        notes: "Ask <jordan@x.example>.".into(),
        link: true,
    }
}

fn insert(updates: &str) -> MockBuilder {
    Mock::given(method("POST"))
        .and(path(EVENTS))
        .and(query_param("sendUpdates", updates))
}

fn created() -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({ "id": "x", "htmlLink": LINK }))
}

/// Adds and sends; the bodies Calendar got are in `sent`.
async fn send(db: &Db, server: &MockServer, e: &NewEmailEvent) -> mail_core::Result<EmailEventId> {
    let id = email_events::add(&db.conn(), e, None).unwrap().id;
    email_events::send(db, Ok(client(&server.uri()).0), id).await?;
    Ok(id)
}

async fn sent(server: &MockServer) -> Vec<Value> {
    let requests = server.received_requests().await.unwrap();
    requests
        .iter()
        .filter(|r| !r.body.is_empty())
        .map(|r| serde_json::from_slice(&r.body).unwrap())
        .collect()
}

#[tokio::test]
async fn an_event_goes_on_the_calendar_without_its_guests_unless_invited() {
    let (db, server, message) = setup().await;
    insert("none")
        .respond_with(created())
        .expect(1)
        .mount(&server)
        .await;
    insert("all")
        .respond_with(created())
        .expect(1)
        .mount(&server)
        .await;

    let id = send(&db, &server, &event(message)).await.unwrap();
    let mut invited = event(message);
    invited.invite = true;
    send(&db, &server, &invited).await.unwrap();

    let bodies = sent(&server).await;
    let first = &bodies[0];
    assert_eq!(first["summary"], "Cabin weekend");
    assert_eq!(first["location"], "Trailhead");
    assert!(first["start"]["dateTime"]
        .as_str()
        .unwrap()
        .starts_with("2027-01-02T10:00:00"));
    let notes = first["description"].as_str().unwrap();
    assert!(
        notes.starts_with(
            "Ask &lt;jordan@x.example&gt;.\n\nhttps://mail.google.com/mail/u/?authuser=maya"
        ),
        "{notes}"
    );
    assert!(first.get("attendees").is_none());
    // An ID as Calendar wants them: digits and the letters a to v.
    let event_id = first["id"].as_str().unwrap();
    assert!(event_id.len() >= 5);
    assert!(event_id
        .bytes()
        .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'v')));
    assert_eq!(
        bodies[1]["attendees"],
        json!([
            { "email": "maya@x.example", "responseStatus": "accepted" },
            { "email": "jordan@x.example", "displayName": "Jordan Park" }
        ])
    );
    assert_ne!(first["id"], bodies[1]["id"]);

    let shown = email_events::for_message(&db.conn(), message).unwrap();
    assert_eq!(shown.len(), 2);
    assert!(shown[0].can_open && shown[0].title == "Cabin weekend");
    assert_eq!(email_events::url(&db.conn(), id).unwrap(), LINK);
}

#[tokio::test]
async fn undo_stops_an_event_only_until_its_sent() {
    let (db, server, message) = setup().await;
    let id = email_events::add(&db.conn(), &event(message), None)
        .unwrap()
        .id;
    assert!(email_events::undo(&db.conn(), id).unwrap());
    let gone = email_events::send(&db, Ok(client(&server.uri()).0), id).await;
    assert!(matches!(gone, Err(CoreError::NotFound(_))));
    assert!(server.received_requests().await.unwrap().is_empty());

    insert("none")
        .respond_with(created())
        .expect(1)
        .mount(&server)
        .await;
    let id = send(&db, &server, &event(message)).await.unwrap();
    assert!(!email_events::undo(&db.conn(), id).unwrap());
}

/// The app quit while sending. The next start sends it again, and Calendar
/// says it has that ID: it's the same event, not a second one.
#[tokio::test]
async fn an_event_cut_off_while_sending_is_not_added_twice() {
    let (db, server, message) = setup().await;
    let id = email_events::add(&db.conn(), &event(message), None)
        .unwrap()
        .id;
    db.conn()
        .execute("UPDATE email_events SET state = 'sending'", [])
        .unwrap();
    assert!(email_events::unsent(&db.conn()).unwrap().waiting.is_empty());
    email_events::settle_cut_off(&db.conn()).unwrap();
    assert_eq!(email_events::unsent(&db.conn()).unwrap().waiting, [id]);

    insert("none")
        .respond_with(ResponseTemplate::new(409).set_body_json(json!({
            "error": { "code": 409, "message": "The requested identifier already exists." }
        })))
        .expect(1)
        .mount(&server)
        .await;
    let event_id: String = db
        .conn()
        .query_row("SELECT event_id FROM email_events", [], |r| r.get(0))
        .unwrap();
    Mock::given(method("GET"))
        .and(path(format!("{EVENTS}/{event_id}")))
        .respond_with(created())
        .expect(1)
        .mount(&server)
        .await;
    email_events::send(&db, Ok(client(&server.uri()).0), id)
        .await
        .unwrap();
    assert!(email_events::for_message(&db.conn(), message).unwrap()[0].can_open);
}

/// Its last day goes to the calendar, to the email's line and back into the
/// form of one that was refused.
#[tokio::test]
async fn an_event_can_be_over_several_days() {
    let (db, server, message) = setup().await;
    insert("none")
        .respond_with(created())
        .expect(2)
        .mount(&server)
        .await;
    let mut trip = event(message);
    trip.last_date = "2027-01-05".into();
    send(&db, &server, &trip).await.unwrap();
    trip.hours = None;
    send(&db, &server, &trip).await.unwrap();
    let bodies = sent(&server).await;
    let timed = bodies[0]["end"]["dateTime"].as_str().unwrap();
    assert!(timed.starts_with("2027-01-05T11:00:00"), "{timed}");
    assert_eq!(bodies[1]["start"], json!({ "date": "2027-01-02" }));
    assert_eq!(bodies[1]["end"], json!({ "date": "2027-01-06" }));
    let shown = email_events::for_message(&db.conn(), message).unwrap();
    assert_eq!(shown[0].last_date, "2027-01-05");

    let id = email_events::add(&db.conn(), &trip, None).unwrap().id;
    let refusal = Err(CoreError::Invalid("no".into()));
    email_events::send(&db, refusal, id).await.unwrap_err();
    let refused = email_events::unsent(&db.conn()).unwrap().refused;
    assert_eq!(refused[0].event.last_date, "2027-01-05");
}

/// One that failed stays with its reason. Sent again from its form, it has
/// the same ID, so if it had arrived after all it's updated there.
#[tokio::test]
async fn an_event_sent_again_from_its_form_replaces_what_arrived() {
    let (db, server, message) = setup().await;
    let refusal = insert("none")
        .respond_with(ResponseTemplate::new(400).set_body_json(json!({
            "error": { "code": 400, "message": "Bad Request" }
        })))
        .expect(1)
        .mount_as_scoped(&server)
        .await;
    send(&db, &server, &event(message)).await.unwrap_err();
    drop(refusal);
    assert!(email_events::for_message(&db.conn(), message)
        .unwrap()
        .is_empty());
    let refused = email_events::unsent(&db.conn()).unwrap().refused;
    assert_eq!(refused.len(), 1);
    assert!(refused[0].error.contains("Bad Request"));
    let mut form = refused[0].event.clone();
    assert_eq!(form.guests, event(message).guests);
    form.title = "Cabin trip".into();

    let id = email_events::add(&db.conn(), &form, Some(refused[0].id))
        .unwrap()
        .id;
    assert!(email_events::unsent(&db.conn()).unwrap().refused.is_empty());
    let event_id: String = db
        .conn()
        .query_row("SELECT event_id FROM email_events", [], |r| r.get(0))
        .unwrap();
    insert("none")
        .respond_with(ResponseTemplate::new(409))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("PUT"))
        .and(path(format!("{EVENTS}/{event_id}")))
        .and(query_param("sendUpdates", "none"))
        .respond_with(created())
        .expect(1)
        .mount(&server)
        .await;
    email_events::send(&db, Ok(client(&server.uri()).0), id)
        .await
        .unwrap();
    let bodies = sent(&server).await;
    assert_eq!(bodies[0]["id"], event_id.as_str());
    assert_eq!(bodies.last().unwrap()["summary"], "Cabin trip");
}

#[tokio::test]
async fn a_closed_form_forgets_its_event_and_nothing_else() {
    let (db, _server, message) = setup().await;
    let waiting = email_events::add(&db.conn(), &event(message), None)
        .unwrap()
        .id;
    let id = email_events::add(&db.conn(), &event(message), None)
        .unwrap()
        .id;
    let signed_out = Err(CoreError::Auth("no token".into()));
    email_events::send(&db, signed_out, id).await.unwrap_err();
    assert_eq!(
        email_events::unsent(&db.conn()).unwrap().refused[0].error,
        "Sign in to this account again to use its calendar."
    );
    email_events::forget(&db.conn(), waiting).unwrap();
    email_events::forget(&db.conn(), id).unwrap();
    let left = email_events::unsent(&db.conn()).unwrap();
    assert_eq!((left.waiting, left.refused.len()), (vec![waiting], 0));
}

/// Two accounts can hold emails with the same Gmail ID.
#[tokio::test]
async fn events_belong_to_one_accounts_email() {
    let (db, _server, message) = setup().await;
    let other = add_email(&db, "priya");
    email_events::add(&db.conn(), &event(message), None).unwrap();
    assert_eq!(
        email_events::for_message(&db.conn(), message)
            .unwrap()
            .len(),
        1
    );
    assert!(email_events::for_message(&db.conn(), other)
        .unwrap()
        .is_empty());

    // One account's event doesn't replace another's refused one.
    let id = email_events::add(&db.conn(), &event(message), None)
        .unwrap()
        .id;
    let refusal = Err(CoreError::Invalid("no".into()));
    email_events::send(&db, refusal, id).await.unwrap_err();
    email_events::add(&db.conn(), &event(other), Some(id)).unwrap();
    let refused = email_events::unsent(&db.conn()).unwrap().refused;
    assert_eq!(refused.iter().map(|r| r.id).collect::<Vec<_>>(), [id]);
}

#[tokio::test]
async fn what_calendar_would_refuse_is_said_before_its_saved() {
    let (db, _server, message) = setup().await;
    let refused = |change: fn(&mut NewEmailEvent)| {
        let mut e = event(message);
        change(&mut e);
        matches!(
            email_events::add(&db.conn(), &e, None),
            Err(CoreError::Invalid(_))
        )
    };
    assert!(refused(|e| e.title = " ".into()));
    assert!(refused(|e| e.date = "soon".into()));
    assert!(refused(|e| e.last_date = "2027-01-01".into()));
    assert!(refused(|e| e.notes = "a".repeat(7_990)));
    assert!(!refused(|e| {
        e.notes = "a".repeat(7_990);
        e.link = false;
    }));
}

#[tokio::test]
async fn the_form_starts_with_the_people_on_the_email_but_you() {
    let (db, _server, message) = setup().await;
    db.conn()
        .execute(
            "UPDATE messages SET from_name = 'Jordan Park', from_email = 'jordan@x.example',
               to_json = '[{\"name\":null,\"email\":\"MAYA@x.example\"},{\"name\":\"Priya Raman\",\"email\":\"priya@x.example\"}]',
               cc_json = '[{\"name\":null,\"email\":\"Jordan@x.example\"}]'
             WHERE id = ?1",
            [message],
        )
        .unwrap();
    let start = email_events::start(&db, message).unwrap();
    let guests: Vec<_> = start.guests.iter().map(|g| g.email.as_str()).collect();
    assert_eq!(guests, ["jordan@x.example", "priya@x.example"]);
    assert!(!start.notes.is_empty());
}

/// A sign-in that ended is told apart from the rest, so the form can offer a
/// new one before the account's next sync notices.
#[tokio::test]
async fn a_refused_event_says_when_signing_in_again_helps() {
    let (db, server, message) = setup().await;
    let refused = |reason: CoreError| {
        let (db, event) = (&db, event(message));
        async move {
            let id = email_events::add(&db.conn(), &event, None).unwrap().id;
            email_events::send(db, Err(reason), id).await.unwrap_err();
            let unsent = email_events::unsent(&db.conn()).unwrap().refused;
            unsent.last().unwrap().needs_sign_in
        }
    };
    assert!(refused(CoreError::Auth("expired".into())).await);
    let insufficient = CoreError::Api {
        status: 403,
        message: "Request had insufficient authentication scopes.".into(),
    };
    assert!(refused(insufficient).await);
    assert!(!refused(CoreError::Invalid("no".into())).await);
    assert!(server.received_requests().await.unwrap().is_empty());
}
