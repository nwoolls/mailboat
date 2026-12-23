import type {
  ExportPreview,
  ImportProgress,
  ImportState,
  LabelStyle,
  MailboxProgress,
  PreviewMailbox,
  SkipReason,
} from "../../../platform/tauri/bindings";
import { formatSize } from "../../reader/model/attachments";

/** A mailbox's key: its path, as the import names mailboxes. */
export function pathKey(path: string[]): string {
  return JSON.stringify(path);
}

/** The line under the mailboxes when Mail is still writing some of them. */
export function stillExportingLine(mailboxes: number): string {
  const which = mailboxes === 1 ? "1 mailbox" : `${mailboxes.toLocaleString("en-US")} mailboxes`;
  return `Mail is still exporting ${which}. Choose the folder again when it’s done to include ${mailboxes === 1 ? "it" : "them"}.`;
}

/** The line offering the other exports saved beside a single picked one. */
export function besideLine(mailboxes: number): string {
  const which =
    mailboxes === 1
      ? "1 more mailbox is"
      : `${mailboxes.toLocaleString("en-US")} more mailboxes are`;
  return `${which} in the same folder.`;
}

/** What the Gmail label column shows for a mailbox, with the choices made. */
export function labelShown(
  mailbox: PreviewMailbox,
  style: LabelStyle,
  topToInbox: boolean,
): { text: string; muted: boolean } {
  const label = style === "nested" ? mailbox.nestedLabel : mailbox.flatLabel;
  if (label) return { text: label, muted: false };
  if (mailbox.topInbox) return { text: topToInbox ? "Inbox" : "None, archived", muted: true };
  return { text: "None", muted: true };
}

/** The total of the mailboxes chosen, for the line above Import. */
export function selection(
  preview: ExportPreview,
  chosen: ReadonlySet<string>,
): { emails: number; bytes: number; tooLarge: number } {
  let emails = 0;
  let bytes = 0;
  let tooLarge = 0;
  for (const m of preview.mailboxes) {
    if (!chosen.has(pathKey(m.path))) continue;
    emails += m.emails;
    bytes += m.bytes;
    tooLarge += m.tooLarge;
  }
  return { emails, bytes, tooLarge };
}

export function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** "1,809 emails · 3 GB", and what will be skipped for size. */
export function selectionLine(s: { emails: number; bytes: number; tooLarge: number }): {
  summary: string;
  tooLarge: string | null;
} {
  return {
    summary: `${count(s.emails, "email")} · ${formatSize(s.bytes)}`,
    tooLarge:
      s.tooLarge > 0 ? `${s.tooLarge.toLocaleString("en-US")} over 150 MB, will be skipped` : null,
  };
}

/**
 * The share done, by size: a few large emails take most of the time. It
 * counts what was sent, skipped, or found already in Gmail.
 */
export function percent(p: Pick<ImportProgress, "bytes" | "bytesDone">): number {
  if (p.bytes <= 0) return 0;
  // Multiplied first, so 57% of the way is 57, not 56.99…
  return Math.min(100, Math.floor((p.bytesDone * 100) / p.bytes));
}

/**
 * How fast this run is going: the first report seen while running, and the
 * time it came. Kept per run, so a resumed import isn't timed from when it
 * first started (a pause or a quit would make it look slow).
 */
export type Pace = { at: number; bytesDone: number };

/** The time left, once there's enough of this run to tell. */
export function timeLeft(
  p: Pick<ImportProgress, "bytes" | "bytesDone">,
  since: Pace | null,
  now: number,
): string | null {
  if (!since) return null;
  const elapsed = now - since.at;
  const sent = p.bytesDone - since.bytesDone;
  if (elapsed < 10_000 || sent <= 0) return null;
  const left = ((p.bytes - p.bytesDone) / sent) * elapsed;
  return leftText(left);
}

/** "About 25 minutes left", rounded the way people say it. */
export function leftText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "Less than a minute left";
  if (minutes === 1) return "About a minute left";
  if (minutes < 60) return `About ${minutes} minutes left`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? "About an hour left" : `About ${hours} hours left`;
}

/** "1 hour 12 minutes", for how long a finished import took. */
export function tookText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const m = rest === 1 ? "1 minute" : `${rest} minutes`;
  if (hours === 0) return m;
  const h = hours === 1 ? "1 hour" : `${hours} hours`;
  return rest === 0 ? h : `${h} ${m}`;
}

export type MailboxState = "done" | "uploading" | "waiting";

/**
 * Each mailbox's line in the progress sheet: done once every email is
 * imported or skipped; the first one that isn't is the one uploading (the
 * import goes through them in order), the rest wait. Until the export has
 * been read through (`prepared`), every mailbox waits, paused or not: one
 * not counted yet has no emails so far, which isn't the same as done.
 */
export function mailboxStates(
  mailboxes: MailboxProgress[],
  state: ImportState,
  prepared: boolean,
): { mailbox: MailboxProgress; state: MailboxState }[] {
  if (!prepared) return mailboxes.map((mailbox) => ({ mailbox, state: "waiting" }));
  const running = state === "running";
  let found = false;
  return mailboxes.map((mailbox) => {
    if (mailbox.done + mailbox.skipped >= mailbox.emails) return { mailbox, state: "done" };
    if (!found && running) {
      found = true;
      return { mailbox, state: "uploading" };
    }
    return { mailbox, state: "waiting" };
  });
}

/** Whether the import has ended: its report is shown. */
export function finished(p: Pick<ImportProgress, "state">): boolean {
  return p.state === "done" || p.state === "stopped";
}

/** Why it's paused, in a line, with what to do about it. */
export function pausedText(
  p: Pick<ImportProgress, "pauseReason" | "pauseDetail" | "sourceName">,
): string {
  switch (p.pauseReason) {
    case "signIn":
      return "Gmail needs you to sign in again. Sign in to this account, then resume.";
    case "sourceMissing":
      return `Can’t find ${p.sourceName}, or it changed since the import began. Locate it to continue.`;
    case "labelRefused":
      return `Gmail refused a label: ${p.pauseDetail ?? "no reason given"}. Rename the mailbox's label in Gmail or try again later.`;
    default:
      return "Paused. Nothing more is sent until you resume.";
  }
}

/** The minimized tab's two lines. */
export function tabLines(
  p: ImportProgress,
  left: string | null,
): { title: string; detail: string } {
  const lines = importLines(p, left);
  // A test run sends nothing, so the tab never passes for an import.
  return p.testRun ? { ...lines, title: `Test run · ${lines.title}` } : lines;
}

function importLines(p: ImportProgress, left: string | null): { title: string; detail: string } {
  const emails = `${p.done.toLocaleString("en-US")} of ${count(p.emails, "email")}`;
  switch (p.state) {
    case "preparing":
      return { title: "Reading the export", detail: `${formatSize(p.preparedBytes)} read` };
    case "paused":
      return {
        title: "Import paused",
        detail: p.pauseReason === "sourceMissing" ? `Can’t find ${p.sourceName}` : emails,
      };
    case "done":
    case "stopped":
      return {
        title: p.state === "done" ? "Import finished" : "Import stopped",
        detail: p.skipped > 0 ? `${count(p.skipped, "email")} not imported` : emails,
      };
    default:
      return {
        title: p.waiting ? "Waiting for Gmail" : `Importing · ${percent(p)}%`,
        detail: left ? `${emails} · ${left.replace(/^About /, "about ")}` : emails,
      };
  }
}

/** Why an email wasn't imported, as the report says it. */
export function skipText(
  reason: SkipReason,
  bytes: number,
  detail: string | null,
): {
  why: string;
  more: string;
} {
  switch (reason) {
    case "tooLarge":
      return { why: `Too large: ${formatSize(bytes)}`, more: "Gmail’s limit is 150 MB" };
    case "noSender":
      return { why: "No sender", more: "Gmail needs a From line to import an email" };
    case "empty":
      return { why: "Empty", more: "The email has nothing in it" };
    default:
      return {
        why: "Gmail refused it",
        more: detail ? `Gmail’s answer: ${detail}` : "Gmail gave no reason",
      };
  }
}

/**
 * How many emails the import's done ones are in Gmail, when some were
 * copies of one another (the same email, which Gmail keeps once). Null
 * when there were none, and in a test run.
 */
export function copiesLine(p: Pick<ImportProgress, "done" | "inGmail" | "testRun">): string | null {
  const copies = p.done - p.inGmail;
  if (p.testRun || copies <= 0) return null;
  return `In Gmail as ${count(p.inGmail, "email")}: ${
    copies === 1 ? "1 was a copy" : `${copies.toLocaleString("en-US")} were copies`
  } of another.`;
}

/**
 * An email large enough to go up in more than one piece (the import's
 * pieces are 8 MiB, `IMPORT_CHUNK`), so a bar shows how far it's got.
 * A smaller one goes in one step, and its bar would only flash.
 */
export function showsUpload(bytes: number): boolean {
  return bytes > 8 * 1024 * 1024;
}

/**
 * The mailbox rows the progress sheet shows. With finished mailboxes
 * hidden, those already done when they were hidden (`doneWhenHidden`)
 * are left out; one that finishes later stays, marked to leave after a
 * moment (`leaving`), so the list doesn't jump under the pointer.
 */
export function shownMailboxes<T extends { mailbox: MailboxProgress; state: MailboxState }>(
  rows: T[],
  hidden: ReadonlySet<string> | null,
): (T & { leaving: boolean })[] {
  return rows.flatMap((row): (T & { leaving: boolean })[] => {
    if (hidden === null || row.state !== "done") return [{ ...row, leaving: false }];
    return hidden.has(pathKey(row.mailbox.path)) ? [] : [{ ...row, leaving: true }];
  });
}

/** A date from the email's own headers, for the report and progress. */
export function emailDate(ms: number | null): string {
  if (ms === null) return "Unknown";
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
