//! Calendar events made from emails: what the form starts with, the wait in
//! which Undo can still stop one, and the line an email shows afterwards.
//! They go on the calendar of the account the email is in.
//!
//! As with tasks (`email_tasks`), the form's event is saved here first
//! (`add`) and sent a few seconds later (`send`), once Undo is over: an
//! event with guests emails them, which nothing could take back. Unlike a
//! task's, the event's ID is the app's own and saved with it, so sending it
//! again doesn't normally make a second one: Calendar says it has it (409).

use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;
use jiff::ZonedDateTime;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;

use crate::ai::context::{shorten, thread_text};
use crate::calendar;
use crate::db::{accounts, now_millis, store, Db};
use crate::email_tasks::{gmail_link, with_link};
use crate::error::{CoreError, Result};
use crate::gmail::GmailClient;
use crate::model::{Address, EmailEventId, MessageId, ThreadId};

const MAX_LINE: usize = 1_000;
/// Calendar's limit for an event's description.
const MAX_NOTES: usize = 8_000;
/// How much of the email the notes start with.
const NOTES_FROM_EMAIL: usize = 4_000;
/// Calendar takes 200, you included.
const MAX_GUESTS: usize = 199;

/// When an event starts on its first day and ends on its last, as `HH:MM` on
/// this computer's clock.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Hours {
    pub start: String,
    pub end: String,
}

/// An event as the form has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NewEmailEvent {
    pub message_id: MessageId,
    pub title: String,
    /// The first day, `YYYY-MM-DD`.
    pub date: String,
    /// The last day, the same one for most.
    pub last_date: String,
    /// `None`: all day.
    pub hours: Option<Hours>,
    pub place: String,
    pub guests: Vec<Address>,
    /// Add the guests to the event, and have Google email them. Without it
    /// they stay off it.
    pub invite: bool,
    pub notes: String,
    /// End the notes with a link to the email in Gmail.
    pub link: bool,
}

/// An event as its email shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EmailEvent {
    pub id: EmailEventId,
    pub title: String,
    pub date: String,
    pub last_date: String,
    pub hours: Option<Hours>,
    pub place: String,
    /// It is on the calendar, and can be opened there. Until then it waits
    /// out its Undo, or is on its way.
    pub can_open: bool,
}

/// The events not on a calendar that are still to be dealt with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UnsentEmailEvents {
    /// Still to send, oldest first.
    pub waiting: Vec<EmailEventId>,
    /// To ask the person about, oldest first.
    pub refused: Vec<RefusedEmailEvent>,
}

/// An event that couldn't be added.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RefusedEmailEvent {
    pub id: EmailEventId,
    pub event: NewEmailEvent,
    pub thread_id: ThreadId,
    /// Why, for people.
    pub error: String,
    /// The account has to sign in again first.
    pub needs_sign_in: bool,
}

/// What the form starts with, besides the subject and the next whole hour.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EventStart {
    /// Everyone on the email but you.
    pub guests: Vec<Address>,
    /// The email's text.
    pub notes: String,
}

/// The form's start for an email, from what's cached.
pub fn start(db: &Db, message: MessageId) -> Result<EventStart> {
    let (account, _) = store::message_gmail_ref(&db.conn(), message)?;
    let mine = calendar::your_addresses(db, account)?;
    let conn = db.conn();
    let (thread, name, email, to, cc): (ThreadId, Option<String>, String, String, String) = conn
        .query_row(
            "SELECT thread_id, from_name, from_email, to_json, cc_json FROM messages WHERE id = ?1",
            [message],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )?;
    let listed = |json: &str| serde_json::from_str::<Vec<Address>>(json).unwrap_or_default();
    let mut guests: Vec<Address> = Vec::new();
    let from = Address { name, email };
    for person in std::iter::once(from).chain(listed(&to)).chain(listed(&cc)) {
        let same = |email: &str| email.eq_ignore_ascii_case(&person.email);
        if person.email.contains('@')
            && !mine.iter().any(|m| same(m))
            && !guests.iter().any(|g| same(&g.email))
        {
            guests.push(person);
        }
    }
    let text = thread_text(&conn, thread)?;
    let notes = text
        .messages
        .iter()
        .find(|m| m.id == message)
        .map_or_else(String::new, |m| shorten(m.text.trim(), NOTES_FROM_EMAIL));
    Ok(EventStart { guests, notes })
}

/// Saves an event for `send` to take to the calendar. `replaces`: the
/// refused one whose form this comes from, which may have arrived after
/// all, so this one keeps its ID and takes its place there.
pub fn add(
    conn: &Connection,
    event: &NewEmailEvent,
    replaces: Option<EmailEventId>,
) -> Result<EmailEvent> {
    let (title, place) = (event.title.trim(), event.place.trim());
    let invalid = |message: &str| Err(CoreError::Invalid(message.into()));
    if title.is_empty() {
        return invalid("The event needs a title.");
    }
    if title.chars().count() > MAX_LINE {
        return invalid("The title is too long.");
    }
    if place.chars().count() > MAX_LINE {
        return invalid("The place is too long.");
    }
    if event.invite && event.guests.len() > MAX_GUESTS {
        return invalid("That’s more guests than Google Calendar takes.");
    }
    times(event)?;
    let (account, gmail_id) = store::message_gmail_ref(conn, event.message_id)?;
    let email = accounts::get(conn, account)?.email;
    let link = event.link.then(|| gmail_link(&email, &gmail_id));
    if with_link(event.notes.trim(), link).chars().count() > MAX_NOTES {
        return invalid("The notes are too long.");
    }
    let tx = conn.unchecked_transaction()?;
    let earlier: Option<String> = match replaces {
        Some(id) => tx
            .query_row(
                "SELECT event_id FROM email_events
                 WHERE id = ?1 AND account_id = ?2 AND state = 'failed'",
                params![id, account],
                |r| r.get(0),
            )
            .optional()?,
        None => None,
    };
    if let Some(id) = replaces.filter(|_| earlier.is_some()) {
        forget(&tx, id)?;
    }
    let resent = earlier.is_some();
    // Calendar's IDs are digits and the letters a to v.
    let event_id =
        earlier.unwrap_or_else(|| format!("{:016x}{:016x}", fastrand::u64(..), fastrand::u64(..)));
    tx.execute(
        "INSERT INTO email_events
           (account_id, gmail_message_id, event_id, resent, title, date, last_date, starts, ends,
            place, guests, invite, notes, link, state, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 'waiting', ?15)",
        params![
            account,
            gmail_id,
            event_id,
            resent,
            title,
            event.date,
            event.last_date,
            event.hours.as_ref().map(|h| &h.start),
            event.hours.as_ref().map(|h| &h.end),
            place,
            serde_json::to_string(&event.guests).unwrap_or_default(),
            event.invite,
            event.notes.trim(),
            event.link,
            now_millis()
        ],
    )?;
    let id = EmailEventId(tx.last_insert_rowid());
    tx.commit()?;
    Ok(EmailEvent {
        id,
        title: title.into(),
        date: event.date.clone(),
        last_date: event.last_date.clone(),
        hours: event.hours.clone(),
        place: place.into(),
        can_open: false,
    })
}

/// Calendar's `start` and `end`, in this computer's time zone.
fn times(event: &NewEmailEvent) -> Result<(Value, Value)> {
    let (date, last) = (&event.date, &event.last_date);
    times_in(&TimeZone::system(), date, last, event.hours.as_ref())
}

fn times_in(
    zone: &TimeZone,
    date: &str,
    last: &str,
    hours: Option<&Hours>,
) -> Result<(Value, Value)> {
    let bad = |_| CoreError::Invalid("The event needs a date and time.".into());
    let day: Date = date.parse().map_err(bad)?;
    let last: Date = last.parse().map_err(bad)?;
    let backward = || CoreError::Invalid("The event can’t end before it starts.".into());
    if last < day {
        return Err(backward());
    }
    let Some(hours) = hours else {
        // An all-day event ends on the day after its last.
        let next = last.tomorrow().map_err(bad)?;
        return Ok((
            json!({ "date": day.to_string() }),
            json!({ "date": next.to_string() }),
        ));
    };
    let time = |t: &str| Time::strptime("%H:%M", t).map_err(bad);
    let (start, end) = (time(&hours.start)?, time(&hours.end)?);
    let (start, end) = (day.to_datetime(start), last.to_datetime(end));
    if end < start {
        return Err(backward());
    }
    // An hour the clocks skip becomes the one after.
    let at = |time: DateTime| time.to_zoned_datetime(zone.clone()).map_err(bad);
    let (starts, mut ends) = (at(start)?, at(end)?);
    if ends <= starts && end > start {
        // The start was skipped: the event stays as long as it was.
        ends = starts.checked_add(start.duration_until(end)).map_err(bad)?;
    }
    let said = |time: &ZonedDateTime| {
        let mut at = json!({ "dateTime": time.strftime("%Y-%m-%dT%H:%M:%S%:z").to_string() });
        if let Some(name) = zone.iana_name() {
            at["timeZone"] = json!(name);
        }
        at
    };
    Ok((said(&starts), said(&ends)))
}

/// Drops an event that hasn't been sent; false when it's too late for that.
pub fn undo(conn: &Connection, id: EmailEventId) -> Result<bool> {
    Ok(conn.execute(
        "DELETE FROM email_events WHERE id = ?1 AND state = 'waiting'",
        [id],
    )? > 0)
}

/// The email a saved event is about, for its account's client.
pub fn account_of(conn: &Connection, id: EmailEventId) -> Result<crate::model::AccountId> {
    Ok(conn.query_row(
        "SELECT account_id FROM email_events WHERE id = ?1",
        [id],
        |r| r.get(0),
    )?)
}

/// Takes a saved event to the account's calendar. One that isn't added
/// stays, with the reason, for `unsent` to give to the window. `gmail`: the
/// client of `account_of`, or why there's none.
pub async fn send(db: &Db, gmail: Result<GmailClient>, id: EmailEventId) -> Result<()> {
    let (event_id, resent, invite, body) = {
        let conn = db.conn();
        let taken = conn.execute(
            "UPDATE email_events SET state = 'sending' WHERE id = ?1 AND state = 'waiting'",
            [id],
        )?;
        if taken == 0 {
            return Err(CoreError::NotFound("That event was already sent.".into()));
        }
        saved(&conn, id)?
    };
    let added = async {
        let body = body?;
        let gmail = gmail?;
        gmail
            .calendar_insert(&event_id, &body, resent, invite)
            .await
    }
    .await;
    let conn = db.conn();
    match added {
        Ok(event) => {
            conn.execute(
                "UPDATE email_events SET state = 'added', web_link = ?2, notes = '', guests = '[]'
                 WHERE id = ?1",
                params![id, event.html_link],
            )?;
            Ok(())
        }
        Err(e) => {
            let reason = calendar::problem(&e);
            conn.execute(
                "UPDATE email_events SET state = 'failed', error = ?2, needs_sign_in = ?3
                 WHERE id = ?1",
                params![id, reason, calendar::signing_in_helps(&e)],
            )?;
            Err(e)
        }
    }
}

type Saved = (String, bool, bool, Result<Value>);

fn saved(conn: &Connection, id: EmailEventId) -> Result<Saved> {
    let (event_id, resent, gmail_id, email, event) = conn.query_row(
        "SELECT e.title, e.date, e.last_date, e.starts, e.ends, e.place, e.guests, e.invite,
                e.notes, e.link, e.event_id, e.resent, e.gmail_message_id, a.email
         FROM email_events e JOIN accounts a ON a.id = e.account_id WHERE e.id = ?1",
        [id],
        |r| {
            Ok((
                r.get::<_, String>(10)?,
                r.get::<_, bool>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
                form(r, MessageId(0))?,
            ))
        },
    )?;
    let link = event.link.then(|| gmail_link(&email, &gmail_id));
    // Calendar reads a description as HTML, where "<maya@x.example>" would
    // be a tag and vanish.
    let notes = with_link(&event.notes, link)
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let body = times(&event).map(|(start, end)| {
        let mut body = json!({
            "id": event_id,
            "status": "confirmed",
            "summary": event.title,
            "location": event.place,
            "description": notes,
            "start": start,
            "end": end,
        });
        if event.invite && !event.guests.is_empty() {
            let mut people = vec![json!({ "email": email, "responseStatus": "accepted" })];
            people.extend(
                event
                    .guests
                    .iter()
                    .map(|g| json!({ "email": g.email, "displayName": g.name })),
            );
            body["attendees"] = json!(people);
        }
        body
    });
    Ok((event_id, resent, event.invite, body))
}

/// The form's fields from a row that starts with them, title to link.
fn form(r: &rusqlite::Row, message_id: MessageId) -> rusqlite::Result<NewEmailEvent> {
    Ok(NewEmailEvent {
        message_id,
        title: r.get(0)?,
        date: r.get(1)?,
        last_date: r.get(2)?,
        hours: hours(r, 3)?,
        place: r.get(5)?,
        guests: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or_default(),
        invite: r.get(7)?,
        notes: r.get(8)?,
        link: r.get(9)?,
    })
}

fn hours(r: &rusqlite::Row, at: usize) -> rusqlite::Result<Option<Hours>> {
    let start: Option<String> = r.get(at)?;
    let end: Option<String> = r.get(at + 1)?;
    Ok(start.zip(end).map(|(start, end)| Hours { start, end }))
}

/// Forgets a refused event: its form was closed.
pub fn forget(conn: &Connection, id: EmailEventId) -> Result<()> {
    conn.execute(
        "DELETE FROM email_events WHERE id = ?1 AND state = 'failed'",
        [id],
    )?;
    Ok(())
}

/// At the app's start, before anything is sent: an event the last run was
/// sending when it ended goes again, as its ID keeps it from being added
/// twice.
pub fn settle_cut_off(conn: &Connection) -> Result<()> {
    conn.execute(
        "UPDATE email_events SET state = 'waiting' WHERE state = 'sending'",
        [],
    )?;
    Ok(())
}

/// The events made from an email, oldest first, without the refused ones.
pub fn for_message(conn: &Connection, message: MessageId) -> Result<Vec<EmailEvent>> {
    let (account, gmail_id) = store::message_gmail_ref(conn, message)?;
    let events = conn
        .prepare(
            "SELECT id, title, date, last_date, starts, ends, place,
                    state = 'added' AND web_link IS NOT NULL
             FROM email_events WHERE account_id = ?1 AND gmail_message_id = ?2
               AND state <> 'failed' ORDER BY id",
        )?
        .query_map(params![account, gmail_id], |r| {
            Ok(EmailEvent {
                id: r.get(0)?,
                title: r.get(1)?,
                date: r.get(2)?,
                last_date: r.get(3)?,
                hours: hours(r, 4)?,
                place: r.get(6)?,
                can_open: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(events)
}

/// The address of an event in Google Calendar, as Google gave it. Only ever
/// one of Google's.
pub fn url(conn: &Connection, id: EmailEventId) -> Result<String> {
    let link: Option<String> = conn
        .query_row(
            "SELECT web_link FROM email_events WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .optional()?
        .flatten();
    link.filter(|l| {
        url::Url::parse(l).is_ok_and(|u| {
            u.scheme() == "https"
                && matches!(u.host_str(), Some("www.google.com" | "calendar.google.com"))
        })
    })
    .ok_or_else(|| CoreError::NotFound("That event can’t be opened.".into()))
}

/// What is still to be dealt with. One on its way now isn't: a window that
/// reloads meanwhile must leave it alone. A refused one whose email isn't in
/// the cache is left out until it is again, as its form is about that email.
pub fn unsent(conn: &Connection) -> Result<UnsentEmailEvents> {
    let waiting = conn
        .prepare("SELECT id FROM email_events WHERE state = 'waiting' ORDER BY id")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let refused = conn
        .prepare(
            "SELECT e.title, e.date, e.last_date, e.starts, e.ends, e.place, e.guests, e.invite,
                    e.notes, e.link, e.id, m.id, e.error, m.thread_id, e.needs_sign_in
             FROM email_events e
             JOIN messages m ON m.account_id = e.account_id AND m.gmail_message_id = e.gmail_message_id
             WHERE e.state = 'failed' ORDER BY e.id",
        )?
        .query_map([], |r| {
            Ok(RefusedEmailEvent {
                id: r.get(10)?,
                event: form(r, r.get(11)?)?,
                error: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
                thread_id: r.get(13)?,
                needs_sign_in: r.get(14)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(UnsentEmailEvents { waiting, refused })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_events_times_are_on_this_computers_clock() {
        let hours = |start: &str, end: &str| Hours {
            start: start.into(),
            end: end.into(),
        };
        let times = |date, last, hours: Option<&Hours>| {
            super::times_in(&TimeZone::system(), date, last, hours)
        };
        // Calendar's last day isn't part of the event.
        for (last, end) in [("2026-12-31", "2027-01-01"), ("2027-01-07", "2027-01-08")] {
            let (start, ends) = times("2026-12-31", last, None).unwrap();
            assert_eq!(start, json!({ "date": "2026-12-31" }));
            assert_eq!(ends, json!({ "date": end }));
        }

        let local = |v: &Value| v["dateTime"].as_str().unwrap()[..16].to_string();
        let (start, end) =
            times("2026-12-31", "2026-12-31", Some(&hours("10:00", "11:30"))).unwrap();
        assert_eq!(
            (local(&start), local(&end)),
            ("2026-12-31T10:00".into(), "2026-12-31T11:30".into())
        );
        // Past midnight, and over a weekend.
        for last in ["2027-01-01", "2027-01-03"] {
            let (_, end) = times("2026-12-31", last, Some(&hours("22:00", "01:00"))).unwrap();
            assert_eq!(local(&end), format!("{last}T01:00"));
        }
        // New York's clocks go from 2:00 to 3:00 that day.
        let zone = TimeZone::get("America/New_York").unwrap();
        let skipped = |start, end| {
            let day = "2027-03-14";
            let (start, end) = times_in(&zone, day, day, Some(&hours(start, end))).unwrap();
            (local(&start), local(&end))
        };
        assert_eq!(
            skipped("02:30", "03:00"),
            ("2027-03-14T03:30".into(), "2027-03-14T04:00".into())
        );
        // Both would be 3:30.
        assert_eq!(
            skipped("02:30", "03:30"),
            ("2027-03-14T03:30".into(), "2027-03-14T04:30".into())
        );
        assert_eq!(
            skipped("01:30", "03:30"),
            ("2027-03-14T01:30".into(), "2027-03-14T03:30".into())
        );
        let day = "2026-12-31";
        for (date, last, h) in [
            ("tomorrow", day, Some(hours("10:00", "11:00"))),
            (day, "later", Some(hours("10:00", "11:00"))),
            (day, day, Some(hours("", "11:00"))),
            (day, day, Some(hours("25:00", "26:00"))),
            // It would end before it starts.
            (day, day, Some(hours("22:00", "01:00"))),
            (day, "2026-12-30", Some(hours("10:00", "11:00"))),
            (day, "2026-12-30", None),
        ] {
            assert!(
                times(date, last, h.as_ref()).is_err(),
                "{date} {last} {h:?}"
            );
        }
    }
}
