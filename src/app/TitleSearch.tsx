import { useEffect, useState } from "react";
import type { SearchPlacement } from "../features/layout/model/titleSearch";
import { forget, suggestions } from "../features/search/model/history";
import { rememberSearch, searchHistory } from "../features/search/ui/history";
import { ClearIcon, SearchIcon, SearchOptionsIcon } from "../shared/ui/icons";
import { SEARCH_FIELD, SearchOptions } from "../features/search/ui/SearchOptions";
import { accelLabel } from "../shared/lib/platform";
import { imeKey } from "../shared/lib/platform";

/** The search options form under the box (`SearchOptions`). */
export type SearchOptionsProps = {
  open: boolean;
  onOpen: (open: boolean) => void;
  /** The accounts the sidebar picks. */
  scope: number[];
  /** Save search…, with the box's text. */
  onSave: () => void;
};

/** The search box's DOM id; `/` focuses it from anywhere. */
export const SEARCH_INPUT_ID = "title-search";

/**
 * Focuses the search box with its text selected, so typing replaces the
 * last search (`/` and Search mail), as a browser's address bar does.
 */
export function focusSearch() {
  const box = document.getElementById(SEARCH_INPUT_ID);
  const placed = box instanceof HTMLInputElement && getComputedStyle(box).visibility !== "hidden";
  focusOncePlaced = !placed;
  if (!placed) return;
  box.focus();
  box.select();
}

/**
 * Search was asked for while its box couldn't take the focus: it was away
 * (Settings has its place), or back but not placed yet.
 */
let focusOncePlaced = false;

/**
 * Search, centered in the title bar as in VS Code. It searches the view
 * picked in the sidebar (one account or all). The toolbar measures where it
 * fits (`placement`, from `searchPlacement`): it shrinks with the window,
 * and moves left of center rather than run into the buttons. Until measured
 * it is hidden, so it never shows over them.
 *
 * Focused, it offers recent searches below (those containing what's typed):
 * ↑/↓ and Return, or a click, pick one; Esc or the clear button puts the
 * list away; each can be removed, or all cleared. Return saves the search
 * typed.
 *
 * The keys, as search fields on macOS and Windows have them: Return (or ↓
 * with the list put away) is done typing and hands the search to
 * `onDone`, which takes the keyboard to the results; Esc goes back a step
 * at a time: the list put away, then the text cleared, then out of the box.
 *
 * The button at its right end opens the search options (`SearchOptions`),
 * which write the search into the box as they're filled in.
 */
export function TitleSearch({
  value,
  onChange,
  placement,
  onDone,
  options,
}: {
  value: string;
  onChange: (text: string) => void;
  placement: SearchPlacement | null;
  /**
   * Done typing (Return, or ↓ with no list): go to the results for `text`.
   * Called with null when that's called off: the text edited or the box left.
   */
  onDone?: (text: string | null) => void;
  options?: SearchOptionsProps;
}) {
  // Tracked in state rather than with :focus-within, which WebKit doesn't
  // always restyle when the window goes to the background and back.
  const [focused, setFocused] = useState(false);
  const history = searchHistory.use();
  // Put away by Esc or a pick, until the text changes or focus returns.
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const placed = placement !== null;
  useEffect(() => {
    if (placed && focusOncePlaced) focusSearch();
  }, [placed]);
  const optionsOpen = options?.open ?? false;
  const offered = focused && !dismissed && !optionsOpen ? suggestions(history, value) : [];
  const change = (text: string) => {
    onDone?.(null);
    setDismissed(false);
    setActive(-1);
    onChange(text);
  };
  const pick = (text: string) => {
    onChange(text);
    rememberSearch(text);
    setDismissed(true);
    setActive(-1);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Not during an input method's conversion, which Return confirms and Esc
    // cancels (229: the key code some engines give a key it used). Its Esc
    // stays in the box, rather than the window's handler blurring it.
    if (imeKey(e)) {
      if (e.key === "Escape") e.stopPropagation();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (offered.length === 0) {
        // ↓ with no list: on to the results, as Return goes. Not with a
        // modifier, which edits the text (⇧↓ selects to the end).
        const plain = !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey;
        if (e.key === "ArrowDown" && plain && value.trim() && onDone) {
          e.preventDefault();
          onDone(value.trim());
        }
        return;
      }
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      // Through the list and back to what's typed (-1), round and round.
      const n = offered.length + 1;
      setActive((i) => ((i + 1 + step + n) % n) - 1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const chosen = offered[active];
      if (chosen !== undefined) pick(chosen);
      else {
        rememberSearch(value);
        setDismissed(true);
      }
      const text = (chosen ?? value).trim();
      if (text) onDone?.(text);
      return;
    }
    if (e.key !== "Escape") return;
    // With the search options open, Esc puts them away and keeps the text,
    // as it does from the form's own fields.
    if (options && optionsOpen) {
      e.preventDefault();
      e.stopPropagation();
      options.onOpen(false);
      return;
    }
    // The first Esc only puts the list away, the next clears the text (as
    // macOS and Windows search fields do), and the one after leaves the box.
    if (offered.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(true);
      setActive(-1);
    } else if (value) {
      e.preventDefault();
      e.stopPropagation();
      change("");
      setDismissed(true);
    }
  };
  return (
    <div
      {...{ [SEARCH_FIELD]: "" }}
      // z-30: the vertical centering transform makes this its own layer, so
      // without it the panels below would draw over the recent-searches list.
      style={
        placement
          ? { left: placement.left, width: placement.width }
          : { left: 0, width: 0, visibility: "hidden" }
      }
      className={`absolute top-1/2 z-30 flex h-7 -translate-y-1/2 items-center gap-2 rounded-md px-2.5 ring-1 transition-[background-color,box-shadow] duration-[120ms] ${
        focused
          ? "search-glow bg-selection ring-accent/50"
          : "bg-selection-subtle ring-stroke hover:bg-selection"
      }`}
    >
      <SearchIcon size={14} className="shrink-0 text-content/50" />
      <input
        id={SEARCH_INPUT_ID}
        type="text"
        role="searchbox"
        aria-label="Search mail"
        spellCheck={false}
        autoComplete="off"
        value={value}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
        onFocus={() => {
          setFocused(true);
          setDismissed(false);
          setActive(-1);
        }}
        onBlur={() => {
          setFocused(false);
          onDone?.(null);
        }}
        aria-expanded={offered.length > 0}
        aria-controls={HISTORY_ID}
        aria-activedescendant={active >= 0 ? `${HISTORY_ID}-${active}` : undefined}
        placeholder="Search mail"
        // The box shows focus with its border and glow; the field's own
        // focus outline would draw a second, inner box.
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-content/40 focus-visible:outline-none"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          title="Clear search"
          // Keeps the focus in the box, so it doesn't blur and refocus.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            // Focus first: focusing an unfocused box offers the list again,
            // and clearing puts it away (typing brings it back, as after Esc).
            document.getElementById(SEARCH_INPUT_ID)?.focus();
            change("");
            setDismissed(true);
          }}
          className={`${options ? "" : "-mr-1 "}flex h-5 w-5 shrink-0 items-center justify-center rounded text-content/50 hover:bg-selection hover:text-content`}
        >
          <ClearIcon size={12} />
        </button>
      ) : (
        !focused && (
          <kbd className="shrink-0 rounded border border-stroke px-1.5 font-sans text-[11px] leading-4 text-content/45">
            /
          </kbd>
        )
      )}
      {options && (
        <button
          type="button"
          aria-label="Search options"
          aria-expanded={optionsOpen}
          title={`Search options (${accelLabel("Cmd+/")})`}
          // Keeps the focus where it is: the form takes it when it opens.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => options.onOpen(!optionsOpen)}
          className={`-mr-1.5 flex h-5 w-5 shrink-0 items-center justify-center rounded ${
            optionsOpen
              ? "bg-accent/20 text-accent"
              : "text-content/50 hover:bg-selection hover:text-content"
          }`}
        >
          <SearchOptionsIcon size={14} />
        </button>
      )}
      {options && optionsOpen && (
        <SearchOptions
          text={value}
          onChange={change}
          scope={options.scope}
          onSave={options.onSave}
          onClose={() => {
            options.onOpen(false);
            document.getElementById(SEARCH_INPUT_ID)?.focus();
          }}
          onSearch={() => {
            const text = value.trim();
            options.onOpen(false);
            if (!text) return;
            rememberSearch(text);
            onDone?.(text);
          }}
        />
      )}
      {offered.length > 0 && (
        <div
          // Clicks here keep the focus in the box.
          onMouseDown={(e) => e.preventDefault()}
          className="menu absolute inset-x-0 top-full z-50 mt-1.5 rounded-lg p-1 text-[13px]"
        >
          <div className="px-2 pt-1 pb-1 text-xs text-content/45">Recent searches</div>
          <ul id={HISTORY_ID} role="listbox" aria-label="Recent searches">
            {offered.map((text, i) => (
              <li
                key={text}
                id={`${HISTORY_ID}-${i}`}
                role="option"
                aria-selected={i === active}
                onClick={() => pick(text)}
                onMouseMove={() => setActive(i)}
                className={`group flex h-7 cursor-default items-center gap-2 rounded-md px-2 ${
                  i === active ? "bg-selection-strong" : ""
                }`}
              >
                <SearchIcon size={12} className="shrink-0 text-content/40" />
                <span className="min-w-0 flex-1 truncate">{text}</span>
                <button
                  type="button"
                  aria-label={`Remove “${text}”`}
                  title="Remove from recent searches"
                  onClick={(e) => {
                    e.stopPropagation();
                    searchHistory.set(forget(history, text));
                    setActive(-1);
                  }}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-content/40 opacity-0 group-hover:opacity-100 group-aria-selected:opacity-100 hover:bg-selection hover:text-content"
                >
                  <ClearIcon size={10} />
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => searchHistory.set([])}
            className="mt-0.5 flex h-7 w-full items-center rounded-md px-2 text-left text-xs text-content/55 hover:bg-selection"
          >
            Clear recent searches
          </button>
        </div>
      )}
    </div>
  );
}

const HISTORY_ID = "search-history";
