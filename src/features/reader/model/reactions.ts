import type { Address, Reaction } from "../../../platform/tauri/bindings";

/** An emoji on an email and who reacted with it, in the order they did. */
export type ReactionGroup = { emoji: string; names: string[] };

export function reactionGroups(
  reactions: Reaction[],
  nameOf: (person: Address) => string,
): ReactionGroup[] {
  const groups = new Map<string, string[]>();
  for (const { emoji, from } of reactions) {
    const names = groups.get(emoji);
    if (names) names.push(nameOf(from));
    else groups.set(emoji, [nameOf(from)]);
  }
  return [...groups].map(([emoji, names]) => ({ emoji, names }));
}
