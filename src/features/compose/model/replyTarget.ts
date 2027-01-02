import type { MessageId, MessageMeta } from "../../../platform/tauri/bindings";
import { foldReactions } from "../../reader/model/reactions";

type Answerable = Pick<MessageMeta, "id" | "draft" | "trashed"> & {
  reaction?: MessageMeta["reaction"];
};

/** Text selected in one of a conversation's emails. */
export type SelectedText = { messageId: MessageId; text: string };

/**
 * Which email a reply (or forward) answers, and the text it quotes when
 * only a selection is quoted:
 * - an email chosen from its own buttons or menu: that one, quoting text
 *   selected in it (text selected in another email is ignored);
 * - otherwise the email holding the selected text, quoting just that;
 * - otherwise the newest email the reader shows: outside the Trash, or in
 *   it when the conversation was opened from the Trash, since the reader
 *   folds the others away (`newestToAnswer`).
 * Unsent drafts sit in conversations too, and are never answered. `null`
 * when there's nothing to answer: the chosen email is gone, or became a
 * draft, or the conversation is only drafts.
 */
export function replyTarget<M extends Answerable>(
  messages: M[],
  selected: SelectedText | null,
  chosen?: MessageId,
  inTrashView = false,
): { message: M; selection?: string } | null {
  const real = (id: MessageId) => messages.find((m) => m.id === id && !m.draft);
  if (chosen !== undefined) {
    const message = real(chosen);
    if (!message) return null;
    return selected?.messageId === chosen ? { message, selection: selected.text } : { message };
  }
  const selectedIn = selected ? real(selected.messageId) : undefined;
  if (selectedIn && selected) return { message: selectedIn, selection: selected.text };
  const newest = newestToAnswer(messages, inTrashView);
  return newest ? { message: newest } : null;
}

/**
 * The newest email a reply answers by default: not a draft or an emoji
 * reaction to another, and one the reader doesn't fold away (`foldedEmails`). That's one outside the Trash,
 * or, opened from the Trash view, one in it; when none is, the newest of
 * the rest.
 */
export function newestToAnswer<M extends Answerable>(
  messages: M[],
  inTrashView = false,
): M | undefined {
  const { emails } = foldReactions(messages);
  return (
    emails.findLast((m) => !m.draft && m.trashed === inTrashView) ??
    emails.findLast((m) => !m.draft)
  );
}

/** Whether an email went to someone besides one person, so Reply all adds them. */
export function hasSeveral(m: Pick<MessageMeta, "to" | "cc"> | undefined): boolean {
  return m !== undefined && m.to.length + m.cc.length > 1;
}
