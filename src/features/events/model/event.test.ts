import { describe, expect, it } from "vitest";
import type { EventFields } from "../../../platform/tauri/bindings";
import {
  cardLine,
  endsNextDay,
  foundInEmail,
  moveStart,
  nextHour,
  startingEvent,
  whenLine,
} from "./event";

const now = new Date(2026, 11, 27, 9, 20);
/** The clock's narrow spaces as plain ones. */
const plain = (text: string | null) => text && text.replace(/\s/g, " ");
const line = (date: string, start?: string, end?: string) =>
  plain(whenLine({ date, hours: start && end ? { start, end } : null }, now, "en-US"));

describe("the form's fields", () => {
  it("start with the subject and the next whole hour, inviting no one", () => {
    expect(startingEvent({ subject: "Cabin weekend" }, null, now)).toEqual({
      title: "Cabin weekend",
      when: { date: "2026-12-27", hours: { start: "10:00", end: "11:00" } },
      place: "",
      guests: [],
      invite: false,
      notes: "",
      link: true,
    });
  });

  it("find the next hour past midnight too", () => {
    expect(nextHour(new Date(2026, 11, 31, 23, 5))).toEqual({
      date: "2027-01-01",
      hours: { start: "00:00", end: "01:00" },
    });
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
    const event = { messageId: 3, date: "2027-01-02", hours: null, ...draft };
    const refused = { id: 1, event, threadId: 7, error: "No network.", needsSignIn: false };
    expect(startingEvent({ subject: "Cabin weekend" }, refused, now)).toEqual({
      ...draft,
      when: { date: "2027-01-02", hours: null },
    });
  });
});

describe("filling in from the email", () => {
  const nothing: EventFields = {
    title: null,
    date: null,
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
    expect(when({ allDay: true })).toEqual({ date: "2027-01-02", hours: null });
    expect(when({})?.hours).toEqual({ start: "10:00", end: "11:00" });
    // A time without its day is the next one to come.
    const time = (start: string) => foundInEmail({ ...nothing, start }, now).when?.date;
    expect(time("12:30")).toBe("2026-12-27");
    expect(time("08:00")).toBe("2026-12-28");
  });
});

describe("its times", () => {
  it("keep their length when the start moves", () => {
    expect(moveStart({ start: "10:00", end: "11:30" }, "13:15")).toEqual({
      start: "13:15",
      end: "14:45",
    });
    expect(moveStart({ start: "10:00", end: "11:00" }, "23:30")).toEqual({
      start: "23:30",
      end: "00:30",
    });
    expect(moveStart({ start: "23:30", end: "00:30" }, "09:00")).toEqual({
      start: "09:00",
      end: "10:00",
    });
  });

  it("end the next day when the end is before the start", () => {
    expect(endsNextDay({ start: "23:00", end: "01:00" })).toBe(true);
    expect(endsNextDay({ start: "10:00", end: "10:00" })).toBe(false);
  });
});

describe("the line on the email", () => {
  it("says AM or PM once when both are the same", () => {
    expect(line("2026-12-28", "10:00", "11:00")).toBe("Mon, Dec 28, 10:00 – 11:00 AM");
    expect(line("2026-12-28", "11:00", "12:30")).toBe("Mon, Dec 28, 11:00 AM – 12:30 PM");
    expect(line("2026-12-28", "11:00", "10:00")).toBe("Mon, Dec 28, 11:00 AM – 10:00 AM");
  });

  it("says all day, and another year", () => {
    expect(line("2026-12-28")).toBe("Mon, Dec 28, all day");
    expect(line("2027-01-02")).toBe("Sat, Jan 2, 2027, all day");
    expect(line("soon")).toBeNull();
  });

  it("has the place, if there is one", () => {
    const event = { date: "2026-12-28", hours: null };
    expect(cardLine({ ...event, place: "Trailhead" }, now, "en-US")).toBe(
      "On your calendar · Mon, Dec 28, all day · Trailhead",
    );
    expect(cardLine({ ...event, place: "" }, now, "en-US")).toBe(
      "On your calendar · Mon, Dec 28, all day",
    );
  });
});
