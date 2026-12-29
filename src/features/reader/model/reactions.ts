import type { Address, MessageId, MessageMeta } from "../../../platform/tauri/bindings";

type Listed = Pick<MessageMeta, "id" | "draft" | "trashed"> & {
  reaction?: MessageMeta["reaction"];
};

/**
 * The conversation as it's shown: Gmail's emoji reactions go on the email
 * they answer rather than being emails of their own. One stays an email
 * while that email isn't beside it (only one of the two is in the Trash).
 *
 * Only for what the reader shows and what a reply answers. Anything that
 * acts on the conversation or counts its emails needs all of them.
 */
export function foldReactions<M extends Listed>(
  messages: M[],
): { emails: M[]; reactions: ReadonlyMap<MessageId, M[]> } {
  const reactions = new Map<MessageId, M[]>();
  const emails = messages.filter((m) => {
    const on = m.draft ? undefined : messages.find((t) => t.id === m.reaction?.on);
    if (!on || on.draft || on.trashed !== m.trashed) return true;
    reactions.set(on.id, [...(reactions.get(on.id) ?? []), m]);
    return false;
  });
  return { emails, reactions };
}

/** An emoji on an email and who reacted with it, in the order they did. */
export type ReactionGroup = { emoji: string; names: string[] };

/** Someone's same emoji twice counts once. */
export function reactionGroups(
  reactions: Pick<MessageMeta, "from" | "reaction">[],
  nameOf: (person: Address) => string,
): ReactionGroup[] {
  const groups = new Map<string, Map<string, string>>();
  for (const { from, reaction } of reactions) {
    if (!reaction) continue;
    const people = groups.get(reaction.emoji) ?? new Map<string, string>();
    groups.set(reaction.emoji, people);
    const email = from.email.toLowerCase();
    if (!people.has(email)) people.set(email, nameOf(from));
  }
  return [...groups].map(([emoji, people]) => ({ emoji, names: [...people.values()] }));
}
