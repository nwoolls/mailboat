import type { Unsubscribe } from "../../../platform/tauri/bindings";

/**
 * What can be done to one email in a conversation (its ⋯ menu, the
 * buttons that show over its header, and ⌘K's "This email" group),
 * rather than to the whole conversation.
 */
export type EmailAction =
  | "react"
  | "reply"
  | "replyAll"
  | "forward"
  | "task"
  | "event"
  | "print"
  | "translate"
  | "original"
  | "unsubscribe"
  | "unreadFromHere"
  | "label"
  | "delete"
  | "toInbox";

type EmailActionInfo = {
  id: EmailAction;
  /** In the email's own menu, where "this email" goes without saying. */
  title: string;
  /** In ⌘K, beside the conversation's commands of the same name. */
  paletteTitle: string;
};

/** In menu order; a `null` is a separator. */
export const EMAIL_MENU: (EmailActionInfo | null)[] = [
  { id: "reply", title: "Reply", paletteTitle: "Reply to this email" },
  { id: "replyAll", title: "Reply all", paletteTitle: "Reply all to this email" },
  { id: "forward", title: "Forward", paletteTitle: "Forward this email" },
  // Only where Gmail takes one (`MessageMeta.canReact`).
  { id: "react", title: "React…", paletteTitle: "React to this email…" },
  null,
  // In the menu once a task app is connected; always in ⌘K, which opens
  // Settings → Integrations before that (owner, 2026-12-27).
  { id: "task", title: "Create a task…", paletteTitle: "Create a task from this email…" },
  { id: "event", title: "Create an event…", paletteTitle: "Create an event from this email…" },
  null,
  { id: "print", title: "Print this email…", paletteTitle: "Print this email…" },
  { id: "translate", title: "Translate", paletteTitle: "Translate this email" },
  { id: "original", title: "Show original", paletteTitle: "Show original of this email" },
  // Only on mail from a list the app can leave (`MessageMeta.unsubscribe`).
  {
    id: "unsubscribe",
    title: "Unsubscribe…",
    paletteTitle: "Unsubscribe from this email’s mailing list…",
  },
  null,
  {
    id: "unreadFromHere",
    title: "Mark unread from here",
    paletteTitle: "Mark unread from this email",
  },
  { id: "label", title: "Label this email…", paletteTitle: "Label this email…" },
  { id: "delete", title: "Delete this email", paletteTitle: "Delete this email" },
  // In the Trash, in Delete's place.
  { id: "toInbox", title: "Move this email to Inbox", paletteTitle: "Move this email to Inbox" },
];

/** Every action, in menu order. */
export const EMAIL_ACTIONS: EmailActionInfo[] = EMAIL_MENU.filter(
  (a): a is EmailActionInfo => a !== null,
);

/**
 * Whether an action applies to this email: one in the Trash can't be
 * deleted again (deleting forever needs a permission the app doesn't ask
 * for), and has Move this email to Inbox instead (owner, 2026-12-05),
 * which a conversation only partly in the Trash has no other way to do.
 * Unsubscribe is there only while the email offers it (not for a list
 * already left: its line says so). `tasks`: a task app is connected.
 */
export function emailActionApplies(
  id: EmailAction,
  email: { trashed: boolean; unsubscribe: Unsubscribe; canReact: boolean },
  tasks: boolean,
): boolean {
  if (id === "react") return email.canReact;
  if (id === "task") return tasks;
  if (id === "delete") return !email.trashed;
  if (id === "toInbox") return email.trashed;
  if (id === "unsubscribe") return email.unsubscribe.state === "offered";
  return true;
}

/** The ones shown as buttons over a hovered header, before its ⋯. */
export const EMAIL_BUTTONS: EmailAction[] = ["react", "reply", "replyAll", "forward"];

/** An action's title in the email's menu (and its buttons' tooltips). */
export function emailActionTitle(id: EmailAction): string {
  return EMAIL_ACTIONS.find((a) => a.id === id)!.title;
}

/**
 * Whether an email can still be acted on: it's in the open conversation,
 * as loaded, and isn't a draft. ⌘K keeps the email it found while it's
 * open, and meanwhile another conversation may have opened, or a sync
 * taken the email away.
 */
export function emailStillOpen<
  T extends { thread: { id: number }; messages: { id: number; draft: boolean }[] },
>(open: T | undefined, email: { threadId: number; messageId: number }): open is T {
  return (
    open?.thread.id === email.threadId &&
    open.messages.some((m) => m.id === email.messageId && !m.draft)
  );
}
