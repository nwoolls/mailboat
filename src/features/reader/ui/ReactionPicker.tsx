import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PickerGroup } from "../../../platform/tauri/bindings";
import { imeKey } from "../../../shared/lib/platform";
import { useRealMovesOnly } from "../../../shared/lib/pointer";
import { localStore } from "../../../shared/lib/localStore";
import { useReactionEmojis } from "../../../shared/lib/queries";
import { AddIcon } from "../../../shared/ui/icons";
import type { MenuAnchor } from "../../../shared/ui/Menu";
import { usePickerPopover } from "../../mailbox/ui/usePickerPopover";
import {
  type ArrowKey,
  moveInGrid,
  parseRecent,
  pickerGroups,
  QUICK_EMOJIS,
  withRecent,
} from "../model/reactionPicker";

const recentEmojis = localStore("recentReactions", parseRecent);

/**
 * What had the keyboard. A click gives it to the smiley on Windows and Linux,
 * where the Mac gives it to the email: then it's the email, whose keys work.
 */
function cameFrom(): Element | null {
  const at = document.activeElement;
  if (!at || at.matches(":focus-visible")) return at;
  return at.closest("section[data-message-id]") ?? at;
}

/**
 * Chooses the emoji to react to an email with: six common ones, and "+" for
 * all of them with a search (owner, 2026-12-29: mockup A).
 */
export function ReactionPicker({
  anchor,
  follow,
  trigger,
  onPick,
  onClose,
}: {
  anchor: MenuAnchor;
  /** Where the email's button is now, as the email can move. */
  follow: () => MenuAnchor | null;
  /** The button that opened it, whose own click closes it. */
  trigger?: Element | null;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const ref = usePickerPopover(anchor, follow, onClose, trigger);
  const [all, setAll] = useState(false);
  // Once it shows (the effect above): nothing hidden can take the keyboard.
  const before = useRef<Element | null>(null);
  useEffect(() => {
    // Once: development runs effects twice, the second time from in here.
    before.current ??= cameFrom();
    ref.current?.querySelector("button")?.focus();
  }, [ref]);
  // Asked for as the first six show, so "+" has them.
  const emojis = useReactionEmojis().data;
  const pick = (emoji: string) => {
    recentEmojis.set(withRecent(recentEmojis.get(), emoji));
    onPick(emoji);
  };
  return (
    <div
      ref={ref}
      popover="manual"
      role="dialog"
      aria-label="React"
      onKeyDown={(e) => {
        if (imeKey(e) || e.key !== "Escape") return;
        e.preventDefault();
        onClose();
        // Back to the email, so its keys work again.
        if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true });
      }}
      className="menu fixed m-0 max-h-[min(420px,70vh)] rounded-lg p-1 text-[13px] font-normal text-content outline-none"
      style={{ inset: "auto", left: anchor.x, top: anchor.y }}
    >
      {all ? (
        <AllEmojis emojis={emojis} onPick={pick} />
      ) : (
        <QuickEmojis onPick={pick} onMore={() => setAll(true)} />
      )}
    </div>
  );
}

function QuickEmojis({ onPick, onMore }: { onPick: (emoji: string) => void; onMore: () => void }) {
  const button =
    "flex h-9 w-9 items-center justify-center rounded-md hover:bg-selection-strong focus-visible:bg-selection-strong focus-visible:outline-none";
  return (
    <div
      className="flex gap-0.5"
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const next =
          e.key === "ArrowRight"
            ? document.activeElement?.nextElementSibling
            : document.activeElement?.previousElementSibling;
        if (next instanceof HTMLElement) next.focus();
      }}
    >
      {QUICK_EMOJIS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          aria-label={`React with ${emoji}`}
          className={`${button} text-[21px] leading-none`}
          onClick={() => onPick(emoji)}
        >
          {emoji}
        </button>
      ))}
      <button
        type="button"
        aria-label="All emojis"
        title="All emojis"
        className={`${button} text-content/60`}
        onClick={onMore}
      >
        <AddIcon size={16} />
      </button>
    </div>
  );
}

function AllEmojis({
  emojis,
  onPick,
}: {
  emojis: PickerGroup[] | undefined;
  onPick: (emoji: string) => void;
}) {
  const recent = recentEmojis.use();
  const [text, setText] = useState("");
  const [at, setAt] = useState(-1);
  const field = useRef<HTMLInputElement>(null);
  const listId = useId();
  const realMovesOnly = useRealMovesOnly();
  const groups = useMemo(() => pickerGroups(emojis ?? [], recent, text), [emojis, recent, text]);
  const flat = groups.flatMap((g) => g.emojis);
  // Once something is typed, Return picks the first one found.
  const highlighted = at < 0 && text.trim() && flat.length > 0 ? 0 : at;
  const starts = groups.map((_, i) =>
    groups.slice(0, i).reduce((sum, g) => sum + g.emojis.length, 0),
  );

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeKey(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const emoji = flat[highlighted];
      if (emoji) onPick(emoji.emoji);
      return;
    }
    const sideways = e.key === "ArrowLeft" || e.key === "ArrowRight";
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && !sideways) return;
    // Until the arrows are in the list, left and right move in the text.
    if (sideways && at < 0) return;
    e.preventDefault();
    const next = moveInGrid(
      groups.map((g) => g.emojis.length),
      highlighted,
      e.key as ArrowKey,
    );
    setAt(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="flex max-h-[calc(min(420px,70vh)-8px)] w-[296px] flex-col">
      <input
        ref={field}
        autoFocus
        role="combobox"
        aria-expanded
        aria-autocomplete="list"
        aria-controls={listId}
        aria-activedescendant={highlighted >= 0 ? `${listId}-${highlighted}` : undefined}
        aria-label="Search emojis"
        placeholder="Search emojis"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(-1);
        }}
        onKeyDown={onKeyDown}
        className="mb-1 h-7 shrink-0 rounded-md bg-selection-subtle px-2 outline-none placeholder:text-content/40"
      />
      <div
        id={listId}
        role="listbox"
        aria-label="Emojis"
        className="min-h-0 overflow-y-auto overscroll-contain"
        {...realMovesOnly}
        onPointerMove={(e) => {
          const cell = (e.target as Element).closest<HTMLElement>("[data-at]");
          if (cell) setAt(Number(cell.dataset.at));
        }}
        onClick={(e) => {
          const cell = (e.target as Element).closest("[data-at]");
          if (cell?.textContent) onPick(cell.textContent);
        }}
      >
        {emojis && groups.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-content/50">No matching emojis.</p>
        )}
        {groups.map((g, i) => {
          const start = starts[i]!;
          const here = highlighted >= start && highlighted < start + g.emojis.length;
          return (
            <EmojiGroup
              key={g.name}
              group={g}
              start={start}
              listId={listId}
              highlighted={here ? highlighted : null}
            />
          );
        })}
      </div>
    </div>
  );
}

/** Memoized: moving the highlight redraws only the groups it left and reached. */
const EmojiGroup = memo(function EmojiGroup({
  group,
  start,
  listId,
  highlighted,
}: {
  group: PickerGroup;
  start: number;
  listId: string;
  highlighted: number | null;
}) {
  return (
    <div role="group" aria-label={group.name}>
      <div aria-hidden className="px-1.5 pt-1.5 pb-0.5 text-xs text-content/50">
        {group.name}
      </div>
      <div className="grid grid-cols-8">
        {group.emojis.map((e, i) => {
          const at = start + i;
          return (
            <div
              key={e.emoji}
              id={`${listId}-${at}`}
              data-at={at}
              role="option"
              aria-selected={at === highlighted}
              aria-label={e.name}
              title={e.name}
              className={`flex h-9 items-center justify-center rounded-md text-xl leading-none ${
                at === highlighted ? "bg-selection-strong" : ""
              }`}
            >
              {e.emoji}
            </div>
          );
        })}
      </div>
    </div>
  );
});
