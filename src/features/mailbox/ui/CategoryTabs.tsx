import { useLayoutEffect, useRef } from "react";
import type { Category } from "../../../platform/tauri/bindings";
import { countText } from "../../accounts/model/sidebar";
import { CATEGORY_TITLES } from "../model/categories";

type Placed = { at: Category; x: number; width: number };

/**
 * Puts the pill under the `open` tab. It slides only from another tab
 * (and `slide`), and never with Reduce Motion (the CSS takes the
 * transition away); otherwise it jumps, with the transition off for that
 * one change.
 */
function placePill(
  groove: HTMLElement,
  pill: HTMLElement,
  last: Placed | null,
  open: Category,
  slide: boolean,
): Placed | null {
  const tab = groove.querySelector<HTMLElement>(`[data-category="${open}"]`);
  if (!tab) return last;
  const next = { at: open, x: tab.offsetLeft, width: tab.offsetWidth };
  if (last && last.at === next.at && last.x === next.x && last.width === next.width) return last;
  const slides = slide && last !== null && last.at !== open;
  if (!slides) pill.style.transition = "none";
  pill.style.width = `${next.width}px`;
  pill.style.transform = `translateX(${next.x}px)`;
  if (!slides) {
    // Commit the jump before the transition comes back.
    void pill.offsetWidth;
    pill.style.transition = "";
  }
  return next;
}

/**
 * The Inbox's categories, beside the list's title: pills in a sunken
 * groove, the open one lifted out of it (owner's pick, 2026-11-28; styles
 * in `index.css`). Unread counts sit in gray on the categories; Primary's
 * is the sidebar's Inbox count.
 *
 * The lifted pill is one element that slides between tabs. It stays
 * mounted while tabs change and is put in place without a transition when
 * the tabs first show or change size, so it only ever slides from the tab
 * that was open to the one clicked, never in from the left edge.
 */
export function CategoryTabs({
  tabs,
  open,
  unread,
  onOpen,
}: {
  tabs: Category[];
  open: Category;
  unread: (category: Category) => number;
  onOpen: (category: Category) => void;
}) {
  const groove = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  // Where the pill was last put: which tab, and its place.
  const placed = useRef<Placed | null>(null);

  // After every render: tabs or counts may have moved the open tab. Only a
  // different tab slides; the same tab in a new place jumps, and the same
  // place does nothing, so a render mid-slide doesn't cut it short.
  useLayoutEffect(() => {
    if (groove.current && pill.current)
      placed.current = placePill(groove.current, pill.current, placed.current, open, true);
  });
  // A tab growing or shrinking without a render (the text size) moves the rest.
  useLayoutEffect(() => {
    const el = groove.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      const at = placed.current?.at;
      if (at && pill.current)
        placed.current = placePill(el, pill.current, placed.current, at, false);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  return (
    <div
      ref={groove}
      role="tablist"
      aria-label="Inbox categories"
      data-category-tabs
      className="category-tabs"
    >
      <span ref={pill} aria-hidden className="category-pill" />
      {tabs.map((c) => {
        const n = c === "primary" ? null : countText(unread(c));
        const selected = c === open;
        return (
          <button
            key={c}
            type="button"
            role="tab"
            data-category={c}
            aria-selected={selected}
            className="category-tab"
            onClick={() => onOpen(c)}
          >
            {CATEGORY_TITLES[c]}
            {n && (
              <span className="category-count" aria-label={`, ${n} unread`}>
                {n}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
