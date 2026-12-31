import type { Address } from "../../../platform/tauri/bindings";
import { type Reacted, reactionGroups } from "../model/reactions";

/**
 * Gmail's emoji reactions to an email, with who sent each. Yours is blue.
 * Clicking another adds the same one from you, where the email allows it.
 * They start where the email's text does: under the sender's name while it's
 * closed, at the card's edge once it's open, moving with the fold.
 */
export function Reactions({
  reactions,
  open,
  zoom,
  nameOf,
  isMe,
  onReact,
}: {
  reactions: Reacted[];
  open: boolean;
  /** The text size around them, which the open email's edge doesn't follow. */
  zoom: number;
  nameOf: (person: Address) => string;
  isMe: (person: Address) => boolean;
  onReact?: (emoji: string) => void;
}) {
  const chip = "flex min-h-6 max-w-full min-w-0 items-baseline gap-1.5 rounded-xl px-2 py-1";
  return (
    <ul
      aria-label="Reactions"
      className={`flex flex-wrap gap-1.5 pr-4 pb-3 text-xs transition-[padding-left] duration-200 ease-out motion-reduce:transition-none ${open ? "" : "pl-14"}`}
      style={open ? { paddingLeft: `calc(var(--spacing) * 4 / ${zoom})` } : undefined}
    >
      {reactionGroups(reactions, nameOf, isMe).map(({ emoji, names, mine }) => {
        const inside = (
          <>
            <span className="text-[13px] leading-none">{emoji}</span>
            <span
              className={`min-w-0 text-left break-words ${mine ? "text-content/80" : "text-content/60"}`}
            >
              {names.join(", ")}
            </span>
          </>
        );
        return (
          <li key={emoji} className="flex max-w-full min-w-0">
            {onReact && !mine ? (
              <button
                type="button"
                title={`React with ${emoji} too`}
                className={`${chip} bg-selection hover:bg-selection-strong`}
                onClick={() => onReact(emoji)}
              >
                {inside}
              </button>
            ) : (
              <span
                className={`${chip} ${mine ? "bg-accent/20 ring-1 ring-accent/60 ring-inset" : "bg-selection"}`}
              >
                {inside}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
