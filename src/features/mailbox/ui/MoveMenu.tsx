import { useRef, useState } from "react";
import type { Label, ThreadSummary } from "../../../platform/tauri/bindings";
import { nextMenuIndex } from "../../../shared/lib/menuNavigation";
import { imeKey } from "../../../shared/lib/platform";
import { useRealMovesOnly } from "../../../shared/lib/pointer";
import { InboxIcon, SpamIcon, TrashIcon } from "../../../shared/ui/icons";
import { type MenuAnchor, MenuSeparator } from "../../../shared/ui/Menu";
import { moveMenu, type Place } from "../model/moveMenu";
import type { ThreadAction } from "../model/threadActions";
import { usePickerPopover } from "./usePickerPopover";

const PLACE_ICONS = { Inbox: InboxIcon, Spam: SpamIcon, Trash: TrashIcon };

/**
 * Move to (`v`), as Gmail has it: one click, or Return, moves the chosen
 * conversations to a label (in place of the labels they have and the
 * Inbox), or to Inbox, Spam or Trash, and closes. Type to filter; a name no
 * label has offers to create it and move there. The Labels picker stays
 * for adding and removing several.
 */
export function MoveMenu({
  anchor,
  follow,
  labels,
  viewing,
  targets,
  onMove,
  onAction,
  onCreate,
  onClose,
}: {
  anchor: MenuAnchor;
  /** Where its button is now; left out for a point (`usePickerPopover`). */
  follow?: () => MenuAnchor | null;
  /** The user labels of the conversations' account. */
  labels: Label[];
  /** The label whose view is shown: they're already there. */
  viewing: Label["id"] | null;
  targets: ThreadSummary[];
  onMove: (label: Label) => void;
  /** Inbox, Spam or Trash: the same action as its button. */
  onAction: (action: ThreadAction) => void;
  /** Creates a label in the conversations' account and moves them there. */
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const ref = usePickerPopover(anchor, follow, onClose);
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [at, setAt] = useState(-1);
  const realMovesOnly = useRealMovesOnly();
  const menu = moveMenu(targets, labels, viewing, text);
  const places = [...menu.labels, ...menu.system];
  const highlighted = places[Math.min(at, places.length - 1)];

  const choose = (place: Place) => {
    onClose();
    if (place.kind === "label") onMove(place.label);
    else onAction(place.action);
  };
  const create = (name: string) => {
    onClose();
    onCreate(name);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = nextMenuIndex(
        highlighted ? places.indexOf(highlighted) : -1,
        places.length,
        e.key,
      );
      setAt(next);
      // Return picks the highlighted place only from the field.
      field.current?.focus();
      document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      // Only from the field: a button the keyboard is on does its own.
      e.preventDefault();
      // With one match, Return picks it without arrowing to it first.
      const pick = highlighted ?? (places.length === 1 ? places[0] : undefined);
      if (pick) choose(pick);
      else if (menu.fresh && places.length === 0) create(menu.fresh);
    }
  };
  const option = (place: Place) => {
    const Icon = place.kind === "system" ? PLACE_ICONS[place.name] : null;
    return (
      <button
        key={place.kind === "label" ? place.label.id : place.name}
        id={optionId(places.indexOf(place))}
        type="button"
        role="option"
        // Reached with the arrow keys, from the field.
        tabIndex={-1}
        aria-selected={place === highlighted}
        onClick={() => choose(place)}
        onPointerMove={() => setAt(places.indexOf(place))}
        className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left ${
          place === highlighted ? "bg-selection-strong" : ""
        }`}
      >
        <span aria-hidden className="flex w-3.5 shrink-0 justify-center text-content/60">
          {Icon ? (
            <Icon size={14} />
          ) : (
            <span
              className="h-2 w-2 rounded-full ring-1 ring-stroke"
              style={{
                background:
                  (place.kind === "label" ? place.label.colorBg : undefined) ?? "transparent",
              }}
            />
          )}
        </span>
        <span className="truncate">{place.name}</span>
      </button>
    );
  };

  return (
    <div
      ref={ref}
      popover="manual"
      role="dialog"
      aria-label="Move to"
      onKeyDown={onKeyDown}
      className="menu fixed m-0 flex max-h-[min(420px,70vh)] w-64 flex-col rounded-lg p-1 text-[13px] font-normal text-content outline-none"
      style={{ inset: "auto", left: anchor.x, top: anchor.y }}
    >
      <input
        ref={field}
        // Focus goes straight to the field so typing filters at once.
        autoFocus
        role="combobox"
        aria-expanded
        aria-autocomplete="list"
        aria-controls="move-menu-list"
        aria-activedescendant={highlighted ? optionId(places.indexOf(highlighted)) : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(-1);
        }}
        placeholder="Move to…"
        aria-label="Move to"
        className="mb-1 h-7 shrink-0 rounded-md bg-selection-subtle px-2 outline-none placeholder:text-content/40"
      />
      {menu.spansAccounts && (
        <p className="px-2 py-1.5 text-xs text-content/60">
          Labels belong to one account. Choose conversations from a single account to move them to a
          label.
        </p>
      )}
      <div className="min-h-0 overflow-y-auto" onPointerMoveCapture={realMovesOnly}>
        <div id="move-menu-list" role="listbox" aria-label="Places">
          {menu.labels.map(option)}
          {menu.system.length > 0 && (menu.labels.length > 0 || menu.spansAccounts) && (
            <MenuSeparator />
          )}
          {menu.system.map(option)}
        </div>
        {places.length === 0 && !menu.fresh && (
          <p className="px-2 py-1.5 text-xs text-content/50">Nothing matches.</p>
        )}
        {menu.fresh && (
          <button
            type="button"
            onClick={() => create(menu.fresh!)}
            className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-accent hover:bg-selection-strong"
          >
            <span aria-hidden className="w-3.5 shrink-0 text-center">
              +
            </span>
            <span className="truncate">Create “{menu.fresh}” and move</span>
          </button>
        )}
      </div>
    </div>
  );
}

const optionId = (index: number) => `move-menu-${index}`;
