/**
 * What can be done to one email in a conversation (its ⋯ menu, the
 * buttons that show over its header, and ⌘K's "This email" group),
 * rather than to the whole conversation.
 */
export type EmailAction = "reply" | "replyAll" | "forward" | "print" | "translate" | "original";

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
  null,
  { id: "print", title: "Print this email…", paletteTitle: "Print this email…" },
  { id: "translate", title: "Translate", paletteTitle: "Translate this email" },
  { id: "original", title: "Show original", paletteTitle: "Show original of this email" },
];

/** Every action, in menu order. */
export const EMAIL_ACTIONS: EmailActionInfo[] = EMAIL_MENU.filter(
  (a): a is EmailActionInfo => a !== null,
);

/** The ones shown as buttons over a hovered header, before its ⋯. */
export const EMAIL_BUTTONS: EmailAction[] = ["reply", "replyAll", "forward"];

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
export function emailStillOpen(
  open: { thread: { id: number }; messages: { id: number; draft: boolean }[] } | undefined,
  email: { threadId: number; messageId: number },
): boolean {
  return (
    open?.thread.id === email.threadId &&
    open.messages.some((m) => m.id === email.messageId && !m.draft)
  );
}
