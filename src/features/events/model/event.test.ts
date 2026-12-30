import { describe, expect, it } from "vitest";
import type { EventFields } from "../../../platform/tauri/bindings";
import {
  cardLine,
  foundInEmail,
  lastDay,
  moveDate,
  moveStart,
  nextHour,
  startingEvent,
  type When,
  whenLine,
} from "./event";

const now = new Date(2026, 11, 27, 9, 20);
/** The clock's narrow spaces as plain ones. */
const plain = (text: string | null) => text && text.replace(/\s/g, " ");
const at = (date: string, start?: string, end?: string, lastDate = date): When => ({
  date,
  lastDate,
  hours: start && end ? { start, end } : null,
});
const line = (...when: Parameters<typeof at>) => plain(whenLine(at(...when), now, "en-US"));

describe("the form's fields", () => {
  it("start with the subject and the next whole hour, inviting no one", () => {
    expect(startingEvent({ subject: "Cabin weekend" }, null, now)).toEqual({
      title: "Cabin weekend",
      when: at("2026-12-27", "10:00", "11:00"),
      place: "",
      guests: [],
      invite: false,
      notes: "",
      link: true,
    });
  });

  it("find the next hour past midnight too", () => {
    expect(nextHour(new Date(2026, 11, 31, 23, 5))).toEqual(at("2027-01-01", "00:00", "01:00"));
    expect(nextHour(new Date(2026, 11, 31, 22, 0)).hours).toEqual({ start: "23:00", end: "00:00" });
  });

  it("are what was typed when it opens again", () => {
    const draft = {
      title: "Trip",
      place: "Trailhead",
      guests: [{ name: "Jordan Park", email: "jordan@x.example" }],
      invite: true,
      notes: "Bring the kettle",
      link: false,
    };
    const event = {
      messageId: 3,
      date: "2027-01-02",
      lastDate: "2027-01-04",
      hours: null,
      ...draft,
    };
    const refused = { id: 1, event, threadId: 7, error: "No network.", needsSignIn: false };
    expect(startingEvent({ subject: "Cabin weekend" }, refused, now)).toEqual({
      ...draft,
      when: { date: "2027-01-02", lastDate: "2027-01-04", hours: null },
    });
  });
});

describe("an event that wasn't added", () => {
  it("still ends the next day only while its end is before its start", () => {
    const event = {
      messageId: 3,
      title: "Party",
      ...at("2027-06-04", "23:00", "01:00", "2027-06-05"),
      place: "",
      guests: [],
      invite: false,
      notes: "",
      link: true,
    };
    const refused = { id: 1, event, threadId: 7, error: "No network.", needsSignIn: false };
    const { when } = startingEvent({ subject: "Party" }, refused, now);
    expect(lastDay(when)).toBe("2027-06-05");
    expect(lastDay({ ...when, hours: { start: "23:00", end: "23:30" } })).toBe("2027-06-04");
  });
});

describe("filling in from the email", () => {
  const nothing: EventFields = {
    title: null,
    date: null,
    lastDate: null,
    start: null,
    end: null,
    allDay: false,
    place: null,
    notes: null,
  };

  it("takes only what the email says", () => {
    expect(foundInEmail(nothing, now)).toEqual({});
    expect(foundInEmail({ ...nothing, title: "Cabin weekend", place: "Trailhead" }, now)).toEqual({
      title: "Cabin weekend",
      place: "Trailhead",
    });
  });

  it("makes an hour of a start, and keeps the default time when it can't tell", () => {
    const when = (fields: Partial<EventFields>) =>
      foundInEmail({ ...nothing, date: "2027-01-02", ...fields }, now).when;
    expect(when({ start: "10:00" })?.hours).toEqual({ start: "10:00", end: "11:00" });
    expect(when({ start: "10:00", end: "14:30" })?.hours).toEqual({ start: "10:00", end: "14:30" });
    expect(when({ allDay: true })).toEqual(at("2027-01-02"));
    expect(when({ allDay: true, lastDate: "2027-01-05" })?.lastDate).toBe("2027-01-05");
    expect(when({})?.hours).toEqual({ start: "10:00", end: "11:00" });
    // A time without its day is the next one to come.
    const time = (start: string) => foundInEmail({ ...nothing, start }, now).when?.date;
    expect(time("12:30")).toBe("2026-12-27");
    expect(time("08:00")).toBe("2026-12-28");
  });
});

describe("its times", () => {
  it("keep their length when the start moves", () => {
    const move = (start: string, ...[date, from, to, last]: Parameters<typeof at>) => {
      const moved = moveStart(
        { ...at(date, from, to, last), hours: { start: from!, end: to! } },
        start,
      );
      return [moved.hours!.start, lastDay(moved), moved.hours!.end];
    };
    const day = "2026-12-31";
    expect(move("13:15", day, "10:00", "11:30")).toEqual(["13:15", day, "14:45"]);
    expect(move("23:30", day, "10:00", "11:00")).toEqual(["23:30", "2027-01-01", "00:30"]);
    expect(move("09:00", day, "23:30", "00:30")).toEqual(["09:00", day, "10:00"]);
    // Over several days too, into the next one if it comes to that.
    expect(move("19:00", day, "18:00", "14:00", "2027-01-02")).toEqual([
      "19:00",
      "2027-01-02",
      "15:00",
    ]);
    expect(move("18:00", day, "10:00", "20:00", "2027-01-02")).toEqual([
      "18:00",
      "2027-01-03",
      "04:00",
    ]);
  });

  it("end the next day when the end is before the start, unless that changes", () => {
    const night = at("2026-12-31", "23:00", "01:00");
    expect(lastDay(night)).toBe("2027-01-01");
    // The rest of "23:45", or all day.
    expect(lastDay({ ...night, hours: { start: "23:00", end: "23:45" } })).toBe("2026-12-31");
    expect(lastDay({ ...night, hours: null })).toBe("2026-12-31");
    expect(lastDay(at("2026-12-31", "10:00", "10:00"))).toBe("2026-12-31");
    // Also once the start was moved there.
    const moved = moveStart(
      { ...at("2026-12-31"), hours: { start: "10:00", end: "12:00" } },
      "23:00",
    );
    expect(lastDay({ ...moved, hours: { start: "23:00", end: "23:45" } })).toBe("2026-12-31");
    // A last day that was chosen stays, and one before the first can't be.
    const chosen = at("2026-12-31", "23:00", "23:45", "2027-01-01");
    expect(lastDay(chosen)).toBe("2027-01-01");
    expect(lastDay(at("2026-12-31", "10:00", "11:00", "2026-12-30"))).toBe("2026-12-31");
  });

  it("keep their days apart when the first moves, also halfway through typing a year", () => {
    const stay = at("2026-12-30", undefined, undefined, "2027-01-02");
    expect(moveDate(stay, "2027-05-16").lastDate).toBe("2027-05-19");
    expect(moveDate(moveDate(stay, "0002-05-16"), "2027-05-16").lastDate).toBe("2027-05-19");
    expect(moveDate(stay, "12027-05-16").lastDate).toBe("12027-05-16");
  });
});

describe("the line on the email", () => {
  it("says AM or PM once when both are the same", () => {
    expect(line("2026-12-28", "10:00", "11:00")).toBe("Mon, Dec 28, 10:00 – 11:00 AM");
    expect(line("2026-12-28", "11:00", "12:30")).toBe("Mon, Dec 28, 11:00 AM – 12:30 PM");
    expect(line("2026-12-28", "22:00", "01:00")).toBe("Mon, Dec 28, 10:00 PM – 1:00 AM");
  });

  it("says all day, and another year", () => {
    expect(line("2026-12-28")).toBe("Mon, Dec 28, all day");
    expect(line("2027-01-02")).toBe("Sat, Jan 2, 2027, all day");
    expect(line("soon")).toBeNull();
  });

  it("has both days of an event over several, and a year of theirs once", () => {
    expect(line("2026-12-28", undefined, undefined, "2026-12-30")).toBe(
      "Mon, Dec 28 – Wed, Dec 30, all day",
    );
    expect(line("2027-05-16", undefined, undefined, "2027-05-23")).toBe(
      "Sun, May 16 – Sun, May 23, 2027, all day",
    );
    expect(line("2027-06-04", "18:00", "14:00", "2027-06-06")).toBe(
      "Fri, Jun 4, 6:00 PM – Sun, Jun 6, 2027, 2:00 PM",
    );
    expect(line("2026-12-30", undefined, undefined, "2027-01-02")).toBe(
      "Wed, Dec 30 – Sat, Jan 2, 2027, all day",
    );
    expect(line("2025-12-30", undefined, undefined, "2026-01-02")).toBe(
      "Tue, Dec 30, 2025 – Fri, Jan 2, 2026, all day",
    );
    expect(line("2026-12-28", "11:00", "10:00")).toBe(
      "Mon, Dec 28, 11:00 AM – Tue, Dec 29, 10:00 AM",
    );
  });

  it("has the place, if there is one", () => {
    const event = at("2026-12-28");
    expect(cardLine({ ...event, place: "Trailhead" }, now, "en-US")).toBe(
      "On your calendar · Mon, Dec 28, all day · Trailhead",
    );
    expect(cardLine({ ...event, place: "" }, now, "en-US")).toBe(
      "On your calendar · Mon, Dec 28, all day",
    );
  });
});
