import type { AccountId, MessageId, MessageMeta, ThreadId } from "../../../platform/tauri/bindings";

/** The email a form (Create a task, Create an event) is about. */
export type EmailForm = {
  threadId: ThreadId;
  messageId: MessageId;
  accountId: AccountId;
  /** The email's subject, the title until something better. */
  subject: string;
  /** The conversation is in the Inbox, so archiving it can be offered. */
  inInbox: boolean;
  /** The conversation has other emails, which archiving takes along. */
  more: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** A day as `YYYY-MM-DD`, in local time. */
export function localDay(day: Date): string {
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** A `YYYY-MM-DD` day with an optional `HH:MM`, in local time; null for anything else. */
export function localDate(day: string, time = "00:00"): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  return (
    d && t && new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]))
  );
}

/**
 * The form with what was found for it, except in the fields the person has
 * changed. The same draft when nothing is filled in.
 */
export function fillIn<D extends object>(
  draft: D,
  found: Partial<D>,
  changed: ReadonlySet<keyof D>,
): D {
  const filled = Object.fromEntries(
    Object.entries(found).filter(([key]) => !changed.has(key as keyof D)),
  );
  return Object.keys(filled).length > 0 ? { ...draft, ...filled } : draft;
}

/**
 * The email a conversation's "Create a task" or "Create an event" is about:
 * its newest, leaving out drafts, and emails in the Trash unless they all are.
 */
export function newestEmail<T extends Pick<MessageMeta, "draft" | "trashed">>(
  messages: readonly T[],
): T | undefined {
  const mail = messages.filter((m) => !m.draft);
  return mail.findLast((m) => !m.trashed) ?? mail.at(-1);
}

/** What a form remembers; window-only, kept in the web view's storage. */
export type FormPrefs = {
  /** "Archive the email" was ticked the last time. */
  archive: boolean;
};

/** Reads what was saved, or `archive` when there's nothing to read. */
export function parseFormPrefs(archive: boolean): (raw: string | null) => FormPrefs {
  return (raw) => {
    try {
      const saved = JSON.parse(raw ?? "null") as Partial<FormPrefs> | null;
      return { archive: typeof saved?.archive === "boolean" ? saved.archive : archive };
    } catch {
      return { archive };
    }
  };
}
