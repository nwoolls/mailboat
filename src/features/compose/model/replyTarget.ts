import type { MessageId, MessageMeta } from "../../../platform/tauri/bindings";

/** Text selected in one of a conversation's emails. */
export type SelectedText = { messageId: MessageId; text: string };

/**
 * Which email a reply (or forward) answers, and the text it quotes when
 * only a selection is quoted:
 * - an email chosen from its own buttons or menu: that one, quoting text
 *   selected in it (text selected in another email is ignored);
 * - otherwise the email holding the selected text, quoting just that;
 * - otherwise the newest email.
 * Unsent drafts sit in conversations too, and are never answered. `null`
 * when there's nothing to answer: the chosen email is gone, or became a
 * draft, or the conversation is only drafts.
 */
export function replyTarget<M extends Pick<MessageMeta, "id" | "draft">>(
  messages: M[],
  selected: SelectedText | null,
  chosen?: MessageId,
): { message: M; selection?: string } | null {
  const real = (id: MessageId) => messages.find((m) => m.id === id && !m.draft);
  if (chosen !== undefined) {
    const message = real(chosen);
    if (!message) return null;
    return selected?.messageId === chosen ? { message, selection: selected.text } : { message };
  }
  const selectedIn = selected ? real(selected.messageId) : undefined;
  if (selectedIn && selected) return { message: selectedIn, selection: selected.text };
  const newest = messages.findLast((m) => !m.draft);
  return newest ? { message: newest } : null;
}
