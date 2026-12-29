import type { Address, Reaction } from "../../../platform/tauri/bindings";
import { reactionGroups } from "../model/reactions";

/** Gmail's emoji reactions to an email, with who sent each. */
export function Reactions({
  reactions,
  nameOf,
}: {
  reactions: Reaction[];
  nameOf: (person: Address) => string;
}) {
  return (
    <ul aria-label="Reactions" className="flex flex-wrap gap-1.5 pr-4 pb-3 pl-14 text-xs">
      {reactionGroups(reactions, nameOf).map(({ emoji, names }) => (
        <li
          key={emoji}
          className="flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full bg-selection px-2"
          title={names.join(", ")}
        >
          <span className="text-[13px] leading-none">{emoji}</span>
          <span className="truncate text-content/60">{names.join(", ")}</span>
        </li>
      ))}
    </ul>
  );
}
