import type {
  EmailEvent,
  EventFields,
  Hours,
  NewEmailEvent,
  RefusedEmailEvent,
} from "../../../platform/tauri/bindings";
import { type EmailForm, localDate, localDay } from "../../emailForms/model/emailForm";

/** When an event is: its first and last day, and its times unless it's all
 *  day. An end before the start on one day is meant for the day after
 *  (`lastDay`). */
export type When = { date: string; lastDate: string; hours: Hours | null };

/** The fields a person can change. `when` is one: changing any part of it
 *  keeps AI from changing the rest under it. */
export type EventDraft = Pick<
  NewEmailEvent,
  "title" | "place" | "guests" | "invite" | "notes" | "link"
> & { when: When };

const DAY = 24 * 60;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** `HH:MM` for so many minutes into a day, or into the days around it. */
function clock(at: number): string {
  const m = ((at % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** The day so many after another, both `YYYY-MM-DD`. */
function dayAfter(day: string, days: number): string {
  const at = new Date(`${day}T00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return Number.isNaN(at.getTime()) ? day : at.toISOString().slice(0, 10);
}
/** The days from one to another; 0 when either isn't one. */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00Z`) - Date.parse(`${from}T00:00Z`)) / 86_400_000) || 0;

/** The day an event ends, as the form shows it and Calendar gets it. It
 *  isn't stored in the draft, so an end typed as "1", then "14:30", goes
 *  through the next day and back. */
export function lastDay({ date, lastDate, hours }: When): string {
  if (daysBetween(date, lastDate) > 0) return lastDate;
  return hours && minutes(hours.end) < minutes(hours.start) ? dayAfter(date, 1) : date;
}

/** An hour from `start`, which a missing end stands for. */
const anHour = (start: string): Hours => ({ start, end: clock(minutes(start) + 60) });

/** The next whole hour, for an hour. */
export function nextHour(now: Date): When & { hours: Hours } {
  const start = new Date(now);
  start.setHours(now.getHours() + 1, 0, 0, 0);
  const date = localDay(start);
  return { date, lastDate: date, hours: anHour(clock(start.getHours() * 60)) };
}

/** The form's starting fields, before the email's people and text are read;
 *  or those of the event that wasn't added, when it opens again for it. */
export function startingEvent(
  form: Pick<EmailForm, "subject">,
  refused: RefusedEmailEvent | null,
  now: Date,
): EventDraft {
  if (refused) {
    const { title, date, lastDate, hours, place, guests, invite, notes, link } = refused.event;
    const when = { date, lastDate, hours };
    // The day after goes without saying, as before it was sent.
    const inferred = { ...when, lastDate: date };
    if (lastDay(inferred) === lastDate) when.lastDate = date;
    return { title, when, place, guests, invite, notes, link };
  }
  return {
    title: form.subject,
    when: nextHour(now),
    place: "",
    guests: [],
    invite: false,
    notes: "",
    link: true,
  };
}

/** What AI read in the email, without what it says nothing about. For a time
 *  it couldn't tell, the day keeps the default one; for a day, the time is
 *  the next one to come. */
export function foundInEmail(fields: EventFields, now: Date): Partial<EventDraft> {
  const { title, date, lastDate, start, end, allDay, place, notes } = fields;
  const hours = start
    ? end
      ? { start, end }
      : anHour(start)
    : allDay
      ? null
      : nextHour(now).hours;
  const next = new Date(now);
  if (start && minutes(start) <= now.getHours() * 60 + now.getMinutes())
    next.setDate(now.getDate() + 1);
  const first = date ?? localDay(next);
  return {
    ...(title !== null && { title }),
    ...((date !== null || start !== null) && {
      when: { date: first, lastDate: lastDate ?? first, hours },
    }),
    ...(place !== null && { place }),
    ...(notes !== null && { notes }),
  };
}

/** A new first day takes the last along, so the event stays as long. */
export function moveDate(when: When, date: string): When {
  return { ...when, date, lastDate: dayAfter(date, daysBetween(when.date, when.lastDate)) };
}

/** A new start takes the end along too, over midnight if need be. */
export function moveStart(when: When & { hours: Hours }, start: string): When {
  const { date, hours } = when;
  const end =
    daysBetween(date, lastDay(when)) * DAY +
    minutes(hours.end) +
    minutes(start) -
    minutes(hours.start);
  const lastDate = dayAfter(date, Math.floor(end / DAY));
  const moved = { date, lastDate: date, hours: { start, end: clock(end) } };
  // The day after goes without saying, unless it was chosen.
  return when.lastDate === date && lastDay(moved) === lastDate ? moved : { ...moved, lastDate };
}

/** "Sat, Jan 2, 10:00 – 11:00 AM", or with both days "Fri, Jun 4, 6:00 PM –
 *  Sun, Jun 6, 2:00 PM". The year is there when it isn't this year's. */
export function whenLine(when: When, now: Date = new Date(), locale?: string): string | null {
  const { date, hours } = when;
  const last = lastDay(when);
  const from = localDate(date, hours?.start);
  const to = localDate(last, hours?.end);
  if (!from || !to) return null;
  const [year, lastYear] = [from.getFullYear(), to.getFullYear()];
  const day = (d: Date, withYear: boolean) =>
    d.toLocaleDateString(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(withYear && { year: "numeric" }),
    });
  const time = (d: Date) => d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  // A late evening is one day's: "Fri, Jun 4, 10:00 PM – 1:00 AM".
  const evening = hours && to.getTime() - from.getTime() < 12 * 60 * 60_000;
  if (last !== date && !evening) {
    // Once, at the end, when it's the same for both.
    const first = day(from, year !== lastYear && year !== now.getFullYear());
    const end = day(to, lastYear !== now.getFullYear() || year !== lastYear);
    return hours ? `${first}, ${time(from)} – ${end}, ${time(to)}` : `${first} – ${end}, all day`;
  }
  const only = day(from, year !== now.getFullYear());
  if (!hours) return `${only}, all day`;
  const [start, end] = [time(from), time(to)];
  // "10:00 – 11:00 AM" says AM once.
  const half = /\s[AP]M$/;
  const once = half.exec(start)?.[0] === half.exec(end)?.[0] && last === date;
  return `${only}, ${once ? start.replace(half, "") : start} – ${end}`;
}

/** The small line under an event's title on its email. */
export function cardLine(
  event: When & Pick<EmailEvent, "place">,
  now: Date = new Date(),
  locale?: string,
): string {
  return ["On your calendar", whenLine(event, now, locale), event.place]
    .filter(Boolean)
    .join(" · ");
}
