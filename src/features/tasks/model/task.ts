import type {
  EmailTask,
  MessageId,
  MessageMeta,
  NewEmailTask,
  RefusedEmailTask,
  TaskApp,
  TaskFields,
  ThreadId,
} from "../../../platform/tauri/bindings";

export const TASK_APP_NAMES: Record<TaskApp, string> = { todoist: "Todoist" };

/** A task's form to show: a new one, or one for a task that wasn't added. */
export type TaskForm = {
  threadId: ThreadId;
  messageId: MessageId;
  /** The email's subject, the title until something better. */
  subject: string;
  /** The conversation is in the Inbox, so archiving it can be offered. */
  inInbox: boolean;
  /** The conversation has other emails, which archiving takes along. */
  more: boolean;
  /** The task that wasn't added, when the form opens again for it. */
  refused?: RefusedEmailTask;
};

/** The fields a person can change. */
export type TaskDraft = Pick<NewEmailTask, "title" | "due" | "notes" | "link">;

const pad = (n: number) => String(n).padStart(2, "0");

/** A day as `YYYY-MM-DD`, in local time. */
export function localDay(day: Date): string {
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** The form's starting fields: the subject, due today, with the link. */
export function startingDraft(form: TaskForm, today: string): TaskDraft {
  if (form.refused) {
    const { title, due, notes, link } = form.refused.task;
    return { title, due, notes, link };
  }
  return { title: form.subject, due: today, notes: "", link: true };
}

/**
 * The form with what AI read in the email, except in the fields the person
 * has changed. The same draft when nothing is filled in.
 */
export function fillIn(
  draft: TaskDraft,
  fields: TaskFields,
  changed: ReadonlySet<keyof TaskDraft>,
): TaskDraft {
  const filled: Partial<TaskDraft> = {};
  for (const key of ["title", "due", "notes"] as const) {
    const value = fields[key];
    if (value !== null && !changed.has(key)) filled[key] = value;
  }
  return Object.keys(filled).length > 0 ? { ...draft, ...filled } : draft;
}

/**
 * The email a conversation's "Create a task" is about: its newest, leaving
 * out drafts, and emails in the Trash unless they all are.
 */
export function taskEmail<T extends Pick<MessageMeta, "draft" | "trashed">>(
  messages: readonly T[],
): T | undefined {
  const mail = messages.filter((m) => !m.draft);
  return mail.findLast((m) => !m.trashed) ?? mail.at(-1);
}

/** "Due Thu, Dec 31", with the year when it isn't this year's. */
export function dueLine(due: string, now: Date = new Date()): string | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  if (!parts) return null;
  if (due === localDay(now)) return "Due today";
  const y = Number(parts[1]);
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (y !== now.getFullYear()) options.year = "numeric";
  const day = new Date(y, Number(parts[2]) - 1, Number(parts[3]));
  return `Due ${day.toLocaleDateString("en-US", options)}`;
}

/** The small line under a task's title on its email. */
export function cardLine(task: Pick<EmailTask, "app" | "due">, now: Date = new Date()): string {
  return [`Task in ${TASK_APP_NAMES[task.app]}`, task.due && dueLine(task.due, now)]
    .filter(Boolean)
    .join(" · ");
}
