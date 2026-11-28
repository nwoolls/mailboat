import { useLayoutEffect, useRef } from "react";
import type { Category } from "../../../platform/tauri/bindings";
import { countText } from "../../accounts/model/sidebar";
import { CATEGORY_TITLES, stepCategory } from "../model/categories";
/** The tab panel the tabs control: the list, rows or empty (`Shell`). */
export const INBOX_TABPANEL_ID = "inbox-category-panel";

export function categoryTabId(category: Category): string {
  return `category-tab-${category}`;
}

type Placed = { at: Category; x: number; width: number };

/** Scrolls the strip, and only the strip, so `tab` shows whole. */
function keepInView(strip: HTMLElement, tab: HTMLElement) {
  const left = tab.offsetLeft - 3;
  const right = tab.offsetLeft + tab.offsetWidth + 3;
  if (left < strip.scrollLeft) strip.scrollLeft = left;
  else if (right > strip.scrollLeft + strip.clientWidth)
    strip.scrollLeft = right - strip.clientWidth;
}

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
    const el = groove.current;
    if (!el || !pill.current) return;
    if (placed.current?.at !== open) {
      const tab = el.querySelector<HTMLElement>(`[data-category="${open}"]`);
      if (tab) {
        // A narrow list scrolls the strip: the open tab is brought into
        // view, and the keyboard follows it if it was on another tab.
        keepInView(el, tab);
        if (el.contains(document.activeElement) && document.activeElement !== tab) tab.focus();
      }
    }
    placed.current = placePill(el, pill.current, placed.current, open, true);
  });
  // A tab growing or shrinking without a render (the text size) moves the
  // rest, and the strip narrowing (the reader opening, the window) can hide
  // the open tab: it's brought back into view.
  useLayoutEffect(() => {
    const el = groove.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      const at = placed.current?.at;
      if (!at || !pill.current) return;
      placed.current = placePill(el, pill.current, placed.current, at, false);
      const tab = el.querySelector<HTMLElement>(`[data-category="${at}"]`);
      if (tab) keepInView(el, tab);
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
      // A tab list's own keys: ← and → (and Home, End) move between tabs
      // while one is focused, instead of the list's and the reader's.
      onKeyDown={(e) => {
        const to =
          e.key === "ArrowRight"
            ? stepCategory(tabs, open, 1)
            : e.key === "ArrowLeft"
              ? stepCategory(tabs, open, -1)
              : e.key === "Home"
                ? tabs[0]
                : e.key === "End"
                  ? tabs.at(-1)
                  : undefined;
        if (!to || e.metaKey || e.ctrlKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        onOpen(to);
      }}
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
            id={categoryTabId(c)}
            aria-controls={INBOX_TABPANEL_ID}
            // One Tab stop for the strip: the open tab.
            tabIndex={selected ? 0 : -1}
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
