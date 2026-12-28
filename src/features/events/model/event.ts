import type {
  EmailEvent,
  EventFields,
  Hours,
  NewEmailEvent,
  RefusedEmailEvent,
} from "../../../platform/tauri/bindings";
import { type EmailForm, localDate, localDay } from "../../emailForms/model/emailForm";

/** When an event is: its day, and its times unless it's all day. */
export type When = { date: string; hours: Hours | null };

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

/** An hour from `start`, which a missing end stands for. */
const anHour = (start: string): Hours => ({ start, end: clock(minutes(start) + 60) });

/** The next whole hour, for an hour. */
export function nextHour(now: Date): When & { hours: Hours } {
  const start = new Date(now);
  start.setHours(now.getHours() + 1, 0, 0, 0);
  return { date: localDay(start), hours: anHour(clock(start.getHours() * 60)) };
}

/** The form's starting fields, before the email's people and text are read;
 *  or those of the event that wasn't added, when it opens again for it. */
export function startingEvent(
  form: Pick<EmailForm, "subject">,
  refused: RefusedEmailEvent | null,
  now: Date,
): EventDraft {
  if (refused) {
    const { title, date, hours, place, guests, invite, notes, link } = refused.event;
    return { title, when: { date, hours }, place, guests, invite, notes, link };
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
  const { title, date, start, end, allDay, place, notes } = fields;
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
  return {
    ...(title !== null && { title }),
    ...((date !== null || start !== null) && { when: { date: date ?? localDay(next), hours } }),
    ...(place !== null && { place }),
    ...(notes !== null && { notes }),
  };
}

/** A new start moves the end along, so the event stays as long as it was. */
export function moveStart(hours: Hours, start: string): Hours {
  return { start, end: clock(minutes(hours.end) + minutes(start) - minutes(hours.start)) };
}

/** It ends on the day after the one it starts on. */
export function endsNextDay({ start, end }: Hours): boolean {
  return minutes(end) < minutes(start);
}

/** "Sat, Jan 2, 10:00 – 11:00 AM", with the year when it isn't this year's. */
export function whenLine(
  { date, hours }: When,
  now: Date = new Date(),
  locale?: string,
): string | null {
  const from = localDate(date, hours?.start);
  const to = localDate(date, hours?.end);
  if (!from || !to) return null;
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (from.getFullYear() !== now.getFullYear()) options.year = "numeric";
  const day = from.toLocaleDateString(locale, options);
  if (!hours) return `${day}, all day`;
  const time = (d: Date) => d.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const [start, end] = [time(from), time(to)];
  // "10:00 – 11:00 AM" says AM once.
  const half = /\s[AP]M$/;
  const once = half.exec(start)?.[0] === half.exec(end)?.[0] && !endsNextDay(hours);
  return `${day}, ${once ? start.replace(half, "") : start} – ${end}`;
}

/** The small line under an event's title on its email. */
export function cardLine(
  event: Pick<EmailEvent, "date" | "hours" | "place">,
  now: Date = new Date(),
  locale?: string,
): string {
  return ["On your calendar", whenLine(event, now, locale), event.place]
    .filter(Boolean)
    .join(" · ");
}
