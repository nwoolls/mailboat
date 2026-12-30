import { useEffect, useRef } from "react";
import { accelLabel, accelMatches, imeKey } from "../../../shared/lib/platform";
import { ChevronIcon, ClearIcon, SearchIcon } from "../../../shared/ui/icons";
import { matchLabel } from "../model/find";
import type { Find } from "./useFind";

/**
 * Find in this conversation (⌘F): floats over the top right of the reader,
 * so the emails don't move when it opens (owner, 2026-12-29).
 */
export function FindBar({
  find,
  run,
  below,
  onClose,
}: {
  find: Find;
  /** Counts the ⌘F presses: each goes back to the text, selected. */
  run: number;
  /** Under the way back to the list, in a narrow window. */
  below: boolean;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (run === 0) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [run]);
  const stepRef = useRef(find.step);
  useEffect(() => {
    stepRef.current = find.step;
  });
  // ⌘G and ⇧⌘G work from anywhere, as in a browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const by = accelMatches(e, "Cmd+G") ? 1 : accelMatches(e, "Shift+Cmd+G") ? -1 : null;
      if (by === null) return;
      e.preventDefault();
      stepRef.current(by);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const typed = find.query.trim() !== "";
  const total = find.counts.reduce((sum, [, n]) => sum + n, 0);
  const none = typed && total === 0 && !find.reading;
  return (
    <div className="relative z-10 h-0">
      <div
        role="search"
        aria-label="Find in this conversation"
        className={`menu absolute right-3 flex w-[360px] max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-[10px] py-1 pr-1.5 pl-3 text-content ${
          below ? "top-12" : "top-3"
        }`}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || imeKey(e)) return;
          // Not the app's Esc too, which would hide the reader.
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      >
        <SearchIcon size={15} className="shrink-0 text-content/60" />
        <input
          ref={inputRef}
          type="text"
          aria-label="Find in this conversation"
          placeholder="Find in this conversation"
          value={find.query}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(e) => find.setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || imeKey(e)) return;
            e.preventDefault();
            find.step(e.shiftKey ? -1 : 1);
          }}
          className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-content/45"
        />
        <span
          role="status"
          className={`shrink-0 text-xs whitespace-nowrap tabular-nums ${none ? "text-danger" : "text-content/60"}`}
        >
          {none || total > 0 ? matchLabel(find.counts, find.at) : ""}
        </span>
        <span className="flex shrink-0">
          <BarButton
            label={`Previous match (${accelLabel("Shift+Enter")})`}
            onClick={() => find.step(-1)}
            disabled={total === 0}
          >
            <ChevronIcon size={16} className="-rotate-90" />
          </BarButton>
          <BarButton
            label={`Next match (${accelLabel("Enter")})`}
            onClick={() => find.step(1)}
            disabled={total === 0}
          >
            <ChevronIcon size={16} className="rotate-90" />
          </BarButton>
          <BarButton label="Close (Esc)" onClick={onClose}>
            <ClearIcon size={16} />
          </BarButton>
        </span>
      </div>
    </div>
  );
}

function BarButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label.replace(/ \(.*/, "")}
      title={label}
      disabled={disabled}
      // The text keeps the keyboard, so Return goes on working.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-md hover:bg-selection disabled:opacity-40"
    >
      {children}
    </button>
  );
}
