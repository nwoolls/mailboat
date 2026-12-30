import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { accelLabel, IS_MAC } from "../lib/platform";
import { arrange, dismissToast, newestUndo, runToast, TOAST_MS, useToasts } from "../lib/toast";

/** What's asked for; `showToast` adds the rest. */
export type NewToast = {
  message: string;
  tone?: "error";
  /** The button. `undo` marks an Undo, which z and the system's undo key
   *  also run (the newest one's), and which shows that key. */
  action?: { label: string; run: () => void; undo?: boolean };
  /** How long it stays up, if not the usual few seconds. */
  ms?: number;
  /** Its Undo works only while it's up (what it's about happens then), so
   *  the pointer doesn't hold it, and it's tucked away after the others. */
  timed?: boolean;
  /** Let a long message wrap instead of being cut off with an ellipsis. */
  wrap?: boolean;
};

export type ToastData = NewToast & {
  id: number;
  /** Counts up with everything shown, a follow-up in place too. */
  turn: number;
  /** When it was shown (`performance.now()`). */
  since: number;
};

/**
 * The lines at the bottom of the window after actions, each with an optional
 * button (Undo): a column of three with the newest at the bottom, and older
 * ones tucked behind the top one until the pointer or the keyboard is on
 * them (owner, 2026-12-29: mockup C). Each goes after a few seconds, except
 * while they're held open. Announced to screen readers as status updates.
 */
export function Toasts() {
  const toasts = useToasts();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const { back } = arrange(toasts);
  const undoKey = newestUndo(toasts)?.id;
  const listRef = useRef<HTMLDivElement>(null);
  useSlide(listRef);
  const pointer = useRef({ x: 0, y: 0 });
  // A toast that goes from under the pointer, or with the keyboard on it,
  // tells nobody that they left, which would hold the others open for good.
  useEffect(() => {
    const list = listRef.current;
    if (!held || !list) return;
    const over = (e: MouseEvent) => {
      if (!list.contains(e.target as Node)) setHovered(false);
    };
    const gone = new MutationObserver(() => {
      const { x, y } = pointer.current;
      const { left, right, top, bottom, height } = list.getBoundingClientRect();
      if (height === 0 || x < left || x > right || y < top || y > bottom) setHovered(false);
      if (!list.contains(document.activeElement)) setFocused(false);
    });
    document.addEventListener("mouseover", over);
    gone.observe(list, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("mouseover", over);
      gone.disconnect();
    };
  }, [held]);
  // The keyboard goes back to where it was before, when its button goes.
  const button = useRef<Element | null>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!button.current || button.current.isConnected) return;
    button.current = null;
    if (document.activeElement === document.body) cameFrom.current?.focus({ preventScroll: true });
  });

  return (
    <div
      role="status"
      aria-live="polite"
      // Only the new one is read out, not all of them again.
      aria-atomic="false"
      className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center"
    >
      <div
        ref={listRef}
        className={`relative flex max-w-[min(560px,90vw)] min-w-[min(350px,90vw)] flex-col gap-1.5 ${
          held ? "pointer-events-auto" : ""
        }`}
        onMouseMove={(e) => (pointer.current = { x: e.clientX, y: e.clientY })}
        onMouseOver={(e) => {
          pointer.current = { x: e.clientX, y: e.clientY };
          setHovered(true);
        }}
        onMouseLeave={() => setHovered(false)}
        onFocus={(e) => {
          button.current = e.target;
          if (!e.currentTarget.contains(e.relatedTarget))
            cameFrom.current = e.relatedTarget as HTMLElement | null;
          setFocused(true);
        }}
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          button.current = null;
          setFocused(false);
        }}
      >
        {toasts.map((toast) => (
          <Card
            key={toast.id}
            toast={toast}
            behind={held || !back.includes(toast) ? 0 : back.length - back.indexOf(toast)}
            held={held}
            undoKey={toast.id === undoKey}
          />
        ))}
      </div>
    </div>
  );
}

/** One toast. `behind`: how far behind the top one it's tucked (0: it shows). */
function Card({
  toast,
  behind,
  held,
  undoKey,
}: {
  toast: ToastData;
  behind: number;
  held: boolean;
  undoKey: boolean;
}) {
  // What's left of its time, from the full time again once it says something
  // else in place (a new object with the same ID). Counted from when it was
  // asked for, not drawn, so a busy window can't offer Undo for too long.
  const left = useRef<{ toast: ToastData; ms: number } | null>(null);
  const holding = held && !toast.timed;
  useEffect(() => {
    if (left.current?.toast !== toast)
      left.current = {
        toast,
        ms: Math.max(0, (toast.ms ?? TOAST_MS) - (performance.now() - toast.since)),
      };
    if (holding) return;
    const time = left.current;
    const from = performance.now();
    const timer = window.setTimeout(() => dismissToast(toast.id), time.ms);
    return () => {
      window.clearTimeout(timer);
      time.ms = Math.max(0, time.ms - (performance.now() - from));
    };
  }, [toast, holding]);
  const undo = toast.action?.undo;

  return (
    <div
      data-toast={toast.id}
      inert={behind > 0}
      style={
        behind > 0
          ? {
              transform: `translateY(${-7 * behind}px) scale(${1 - 0.05 * behind})`,
              zIndex: -behind,
              opacity: behind > 2 ? 0 : 1,
            }
          : undefined
      }
      className={behind > 0 ? "absolute inset-x-0 top-0 h-9 origin-top overflow-hidden" : ""}
    >
      <div
        className={`toast pointer-events-auto flex items-center gap-3 rounded-lg py-2 pr-2 pl-3.5 text-[13px] ${
          toast.tone === "error" ? "text-danger" : "text-content"
        }`}
      >
        <span className={`selectable min-w-0 flex-1 ${toast.wrap ? "" : "truncate"}`}>
          {toast.message}
        </span>
        {toast.action && (
          <button
            type="button"
            className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 font-medium text-accent hover:bg-selection"
            aria-keyshortcuts={undoKey ? (IS_MAC ? "Meta+Z" : "Control+Z") : undefined}
            onClick={() => runToast(toast)}
          >
            {toast.action.label}
            {undo && undoKey && (
              <kbd aria-hidden className="keycap">
                {accelLabel("Cmd+Z")}
              </kbd>
            )}
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss"
          className="shrink-0 rounded-md px-1.5 py-0.5 text-content/45 hover:bg-selection hover:text-content"
          onClick={() => dismissToast(toast.id)}
        >
          ✕
        </button>
      </div>
    </div>
  );
}

/** Slides the toasts to their new places as others come, go and open. */
function useSlide(listRef: React.RefObject<HTMLDivElement | null>) {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const before = places.current;
    places.current = new Map();
    for (const card of list.querySelectorAll<HTMLElement>("[data-toast]")) {
      // From the bottom, which is what stays put.
      const place = card.offsetTop - list.offsetHeight;
      const was = before.get(card.dataset.toast!);
      places.current.set(card.dataset.toast!, place);
      if (was === undefined || was === place || calm) continue;
      card.animate([{ transform: `translateY(${was - place}px)` }, {}], {
        duration: 180,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
    }
  });
}
