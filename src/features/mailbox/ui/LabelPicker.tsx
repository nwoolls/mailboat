import { useId, useRef, useState } from "react";
import type { Label, ThreadSummary } from "../../../platform/tauri/bindings";
import { nextMenuIndex } from "../../../shared/lib/menuNavigation";
import type { MenuAnchor } from "../../../shared/ui/Menu";
import { filterLabels, newLabelName } from "../model/labelPicker";
import { labelState } from "../model/threadActions";
import { imeKey } from "../../../shared/lib/platform";
import { useRealMovesOnly } from "../../../shared/lib/pointer";
import { usePickerPopover } from "./usePickerPopover";

/**
 * Adds and removes user labels (`l`). Type to filter; ↑/↓ and Enter, or
 * click, toggle a label straight away. A tick means every chosen
 * conversation has the label, a dash that only some do. User labels belong
 * to one account, so a choice spanning accounts gets a note instead.
 *
 * Placed and dismissed by `usePickerPopover`.
 */
export function LabelPicker({
  anchor,
  follow,
  labels,
  targets,
  onToggle,
  onCreate,
  onClose,
}: {
  anchor: MenuAnchor;
  /**
   * Where the button it opened from is now, asked every frame while the
   * picker is open (a resize, or the toolbar moving the button); null once
   * that button is gone. Left out for a point (a right-click), where it
   * stays.
   */
  follow?: () => MenuAnchor | null;
  /** The user labels of the conversations' account. */
  labels: Label[];
  targets: Pick<ThreadSummary, "accountId" | "labelIds">[];
  onToggle: (label: Label) => void;
  /** Creates a label in the conversations' account (and applies it). */
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const ref = usePickerPopover(anchor, follow, onClose);
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [at, setAt] = useState(-1);
  const realMovesOnly = useRealMovesOnly();
  // Its own, since an email's picker and the conversation's can both be open.
  const listId = useId();
  const optionId = (label: Label) => `${listId}-${label.id}`;
  const accounts = new Set(targets.map((t) => t.accountId));
  const spansAccounts = accounts.size > 1;
  const shown = spansAccounts ? [] : filterLabels(labels, text);
  const highlighted = shown[Math.min(at, shown.length - 1)];
  // Typing a name no label has offers to create it, as Gmail does.
  const fresh = spansAccounts ? null : newLabelName(labels, text);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = nextMenuIndex(
        highlighted ? shown.indexOf(highlighted) : -1,
        shown.length,
        e.key,
      );
      setAt(next);
      // Return picks the highlighted label only from the field.
      field.current?.focus();
      const label = shown[next];
      if (label) document.getElementById(optionId(label))?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      // Only from the field: a button the keyboard is on does its own.
      e.preventDefault();
      // With one match, Return picks it without arrowing to it first.
      const pick = highlighted ?? (shown.length === 1 ? shown[0] : undefined);
      if (pick) onToggle(pick);
      else if (fresh) onCreate(fresh);
    }
  };

  return (
    <div
      ref={ref}
      popover="manual"
      role="dialog"
      aria-label="Labels"
      onKeyDown={onKeyDown}
      className="menu fixed m-0 flex max-h-[min(420px,70vh)] w-64 flex-col rounded-lg p-1 text-[13px] font-normal text-content outline-none"
      style={{ inset: "auto", left: anchor.x, top: anchor.y }}
    >
      {spansAccounts ? (
        <p className="px-2 py-1.5 text-xs text-content/60">
          Labels belong to one account. Choose conversations from a single account to label them.
        </p>
      ) : (
        <>
          <input
            ref={field}
            // Focus goes straight to the field so typing filters at once.
            autoFocus
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-activedescendant={highlighted ? optionId(highlighted) : undefined}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setAt(-1);
            }}
            placeholder="Filter labels"
            aria-label="Filter labels"
            aria-controls={listId}
            className="mb-1 h-7 rounded-md bg-selection-subtle px-2 outline-none placeholder:text-content/40"
          />
          <div id={listId} role="listbox" className="min-h-0 overflow-y-auto" {...realMovesOnly}>
            {shown.length === 0 && !fresh && (
              <p className="px-2 py-1.5 text-xs text-content/50">
                {labels.length === 0 ? "This account has no labels yet." : "No matching labels."}
              </p>
            )}
            {shown.map((label) => {
              const state = labelState(targets, label);
              return (
                <button
                  key={label.id}
                  id={optionId(label)}
                  type="button"
                  role="option"
                  aria-selected={label === highlighted}
                  aria-checked={state === "all" ? true : state === "some" ? "mixed" : false}
                  onClick={() => onToggle(label)}
                  onPointerMove={() => setAt(shown.indexOf(label))}
                  className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left ${
                    label === highlighted ? "bg-selection-strong" : ""
                  }`}
                >
                  <span aria-hidden className="w-3.5 shrink-0 text-center text-accent">
                    {state === "all" ? "✓" : state === "some" ? "–" : ""}
                  </span>
                  <span
                    aria-hidden
                    className="h-2 w-2 shrink-0 rounded-full ring-1 ring-stroke"
                    style={{ background: label.colorBg ?? "transparent" }}
                  />
                  <span className="truncate">{label.name}</span>
                </button>
              );
            })}
            {fresh && (
              <button
                type="button"
                onClick={() => onCreate(fresh)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-accent hover:bg-selection-strong"
              >
                <span aria-hidden className="w-3.5 shrink-0 text-center">
                  +
                </span>
                <span className="truncate">Create “{fresh}”</span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
