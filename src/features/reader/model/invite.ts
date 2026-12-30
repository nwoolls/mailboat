import type {
  Answer,
  CalendarState,
  Clash,
  Invite,
  InviteCard,
  Moment,
} from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";

const dayFormat: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
const timeFormat: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

function sameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/**
 * A `YYYY-MM-DDTHH:MM:SS` time as written, held as that time in UTC and
 * formatted in UTC (`asWritten`), so this computer's own clock changes
 * can't move it (2:30 AM in its spring-forward hour showed as 3:30 AM).
 */
function wallClock(time: string): Date {
  const [date = "", clock = ""] = time.split("T");
  const [y, m, d] = date.split("-").map(Number);
  const [h, min, sec] = clock.split(":").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, h ?? 0, min ?? 0, sec ?? 0));
}
const asWritten = { timeZone: "UTC" } as const;

/** A `YYYY-MM-DD` date, read as that day wherever you are. */
function localDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/**
 * When the event is, in your time zone: "Tue, Oct 20 · 2:00 PM – 2:30 PM",
 * "Sun, Nov 1 · all day", or across days "Tue, Oct 20, 11:00 PM – Wed,
 * Oct 21, 1:00 AM". A time in a zone the app can't place (Rust places IANA
 * and Windows names) is shown as written, read the same way, with the
 * zone's name: "Tue, Oct 20 · 2:00 PM – 2:30 PM (Lunar Standard Time)".
 */
export function whenText(start: Moment, end: Moment | null, locale?: string): string {
  if (start.kind === "allDay") {
    const first = localDate(start.date);
    // An all-day end is the day after the last day.
    const last = end?.kind === "allDay" ? localDate(end.date) : null;
    if (last) last.setDate(last.getDate() - 1);
    const day = (d: Date) => d.toLocaleDateString(locale, dayFormat);
    return last && !sameDay(first, last) && last > first
      ? `${day(first)} – ${day(last)} · all day`
      : `${day(first)} · all day`;
  }
  if (start.kind === "local") {
    // Read as written (the zone couldn't be placed), formatted as the rest
    // are, with the zone's name after it. The end only when it is in the
    // same zone and after the start.
    const from = wallClock(start.time);
    const until = end?.kind === "local" && end.zone === start.zone ? wallClock(end.time) : null;
    const to = until && until > from ? until : null;
    const day = (d: Date) => d.toLocaleDateString(locale, { ...dayFormat, ...asWritten });
    const time = (d: Date) => d.toLocaleTimeString(locale, { ...timeFormat, ...asWritten });
    const zone = start.zone ? ` (${start.zone})` : "";
    if (!to) return `${day(from)} · ${time(from)}${zone}`;
    if (day(from) === day(to)) return `${day(from)} · ${time(from)} – ${time(to)}${zone}`;
    return `${day(from)}, ${time(from)} – ${day(to)}, ${time(to)}${zone}`;
  }
  const from = new Date(start.ms);
  const day = from.toLocaleDateString(locale, dayFormat);
  const time = (d: Date) => d.toLocaleTimeString(locale, timeFormat);
  if (end?.kind !== "at") return `${day} · ${time(from)}`;
  const to = new Date(end.ms);
  if (sameDay(from, to)) return `${day} · ${time(from)} – ${time(to)}`;
  return `${day}, ${time(from)} – ${to.toLocaleDateString(locale, dayFormat)}, ${time(to)}`;
}

const ANSWER_WORDS: Record<Answer, string> = {
  yes: "Going",
  maybe: "Maybe",
  no: "Not going",
  needsAction: "Not answered",
};

/** Your answer as the card says it. */
export function answerText(answer: Answer | null): string {
  return ANSWER_WORDS[answer ?? "needsAction"];
}

/** Your current answer: Calendar's if it has the event, else the email's. */
export function currentAnswer(card: InviteCard): Answer | null {
  const { calendar } = card;
  if (calendar.kind === "onCalendar" || calendar.kind === "repliedByEmail")
    return calendar.yourAnswer;
  return card.invite.yourAnswer;
}

/** The small heading above the event's title. */
export function headline(invite: Invite, calendar: CalendarState): string {
  if (invite.kind === "reply" && invite.replied) {
    const who = invite.replied.who.name ?? invite.replied.who.email;
    const verb = {
      yes: "accepted",
      no: "declined",
      maybe: "said maybe to",
      needsAction: "replied to",
    }[invite.replied.answer];
    return `${who} ${verb} your invitation`;
  }
  if (invite.kind === "reply") return "Reply to your invitation";
  const cancelled = invite.cancelled || (calendar.kind === "onCalendar" && calendar.cancelled);
  if (cancelled) return "Canceled";
  return invite.sequence > 0 ? "Updated invitation" : "Invitation";
}

/** Whether Yes / Maybe / No apply. */
export function canAnswer(card: InviteCard): boolean {
  const { invite, calendar } = card;
  if (invite.kind !== "request" || invite.cancelled) return false;
  if (calendar.kind === "onCalendar") return !calendar.cancelled;
  // Answered by email: answering again sends another reply.
  return calendar.kind === "notOnCalendar" || calendar.kind === "repliedByEmail";
}

/** Whether to offer "Remove from calendar" (a cancellation still on it). */
export function canRemove(card: InviteCard): boolean {
  const { invite, calendar } = card;
  return invite.cancelled && calendar.kind === "onCalendar" && !calendar.cancelled;
}

/** The line about clashes: "Clashes with 1:1 with Sam (2:15 PM)" or none. */
export function clashText(clashes: Clash[], locale?: string): string | null {
  if (clashes.length === 0) return null;
  const at = (c: Clash) =>
    c.start.kind === "at"
      ? ` (${new Date(c.start.ms).toLocaleTimeString(locale, timeFormat)})`
      : "";
  const first = `${clashes[0]!.title ?? "an event"}${at(clashes[0]!)}`;
  const more = clashes.length - 1;
  return `Clashes with ${first}${more > 0 ? ` and ${more} more` : ""}`;
}

/**
 * What a failed Yes, Maybe, No or Remove says. An answer Calendar couldn't
 * take goes by email, and that can break off once it may have gone.
 */
export function failedAction(what: Answer | "remove", e: Error): string {
  if (e instanceof IpcError && e.kind === "maybe_sent")
    return "Your answer may have been emailed. Look in Sent before answering again.";
  return `Couldn’t ${what === "remove" ? "remove the event" : "answer"}: ${e.message}`;
}
