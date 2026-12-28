/**
 * What a screen reader says for a conversation's row (its `aria-label`).
 * The row's own text is laid out for the eye: the unread dot, the star and
 * the paperclip are drawn, not written, and the account is a colored ring.
 * This puts them in words, in the order that matters when moving down the
 * list: whether it's unread, who, what, when, then the rest.
 */
export function rowName(row: {
  unread: boolean;
  starred: boolean;
  /** Muted (the crossed-out bell); left out when absent. */
  muted?: boolean;
  /** The "Needs reply" mark; left out when absent. */
  needsReply?: boolean;
  /** The sender line's names (`senderParts`); "…" is left out. */
  senders: string[];
  subject: string;
  /** As the row shows it (`formatListDate`). */
  date: string;
  messageCount: number;
  hasAttachments: boolean;
  /** The label chips shown, and how many more there are (`rowLabels`). */
  labels: { shown: string[]; more: number };
  signInCode: string | null;
  /** The account's address, when the view mixes accounts. */
  account: string | null;
  /** The preview line as shown (an AI summary or the email's first words); null when hidden. */
  preview: string | null;
}): string {
  const senders = row.senders.filter((s) => s !== "…");
  return [
    row.unread && "unread",
    row.starred && "starred",
    row.muted && "muted",
    row.needsReply && "needs reply",
    senders.length > 0 ? senders.join(", ") : "(no sender)",
    row.subject.trim() || "(no subject)",
    row.date,
    row.messageCount > 1 && `${row.messageCount} messages`,
    row.hasAttachments && "has attachments",
    row.labels.shown.length > 0 &&
      `${row.labels.shown.length + row.labels.more === 1 ? "label" : "labels"} ${row.labels.shown.join(", ")}${row.labels.more > 0 ? ` and ${row.labels.more} more` : ""}`,
    row.signInCode && `sign-in code ${row.signInCode}`,
    row.account,
    row.preview?.trim(),
  ]
    .filter(Boolean)
    .join(", ");
}
