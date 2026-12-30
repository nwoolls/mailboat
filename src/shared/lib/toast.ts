import { useSyncExternalStore } from "react";
import type { NewToast, ToastData } from "../ui/Toasts";

/** How long a toast stays up. */
export const TOAST_MS = 6000;
/** Past this many, the oldest goes. Ones that are `timed` don't, so there can
 *  be more of those. */
const MOST = 8;
/** How many show; the rest are tucked behind the top one. */
const SHOWN = 3;

/**
 * The toasts on screen, oldest first, shared app-wide so anything (the
 * toolbar's actions, an attachment save) can show a line at the bottom of the
 * window.
 */
let toasts: readonly ToastData[] = [];
let seq = 0;
let turn = 0;
const listeners = new Set<() => void>();
const set = (next: readonly ToastData[]) => {
  toasts = next;
  for (const listener of listeners) listener();
};

/** Whether a toast without an Undo leaves this one alone. */
const stays = (t: ToastData) => Boolean(t.timed || t.action?.undo);

/**
 * Shows a toast and returns its ID. It joins the others if it has an Undo;
 * without one, the last such goes. `instead`: the toast it follows up on
 * ("Sending…" to "Message sent"), whose place and ID it takes if that's
 * still up.
 */
export function showToast(toast: NewToast, instead?: number): number {
  const there = toasts.some((t) => t.id === instead);
  const shown = {
    ...toast,
    id: there ? instead! : ++seq,
    turn: ++turn,
    since: performance.now(),
  };
  const next = there ? toasts.map((t) => (t.id === shown.id ? shown : t)) : [...toasts, shown];
  const kept = next.filter((t) => t === shown || stays(t) || stays(shown));
  const oldest =
    kept.length > MOST
      ? kept.filter((t) => !t.timed && t !== shown).toSorted((a, b) => a.turn - b.turn)[0]
      : undefined;
  set(kept.filter((t) => t !== oldest));
  return shown.id;
}

/** Whether a toast is still up. */
export const toastUp = (id: number) => toasts.some((t) => t.id === id);

export function dismissToast(id: number): void {
  if (toastUp(id)) set(toasts.filter((t) => t.id !== id));
}

/** The newest toast with an Undo, which z and the system's undo key run:
 *  never one with another button, such as Show in Finder. */
export function newestUndo(from: readonly ToastData[] = toasts): ToastData | undefined {
  return from.findLast((t) => t.action?.undo);
}

/** Runs a toast's button. The toast goes first, so what its action says stays. */
export function runToast(toast: ToastData): void {
  dismissToast(toast.id);
  toast.action?.run();
}

/**
 * The toasts that show and the ones tucked away, each oldest first. The one
 * with the latest news always shows, even a follow-up in an old toast's
 * place. Next come the ones whose Undo runs out (`timed`): a message about to
 * go out can't be stopped later. Then the latest of the rest.
 */
export function arrange(all: readonly ToastData[]): { front: ToastData[]; back: ToastData[] } {
  const latest = all.toSorted((a, b) => b.turn - a.turn);
  const ranked = new Set([
    ...latest.slice(0, 1),
    ...latest.filter((t) => t.timed && t.action),
    ...latest.filter((t) => t.timed),
    ...latest,
  ]);
  const shown = new Set([...ranked].slice(0, SHOWN));
  return { front: all.filter((t) => shown.has(t)), back: all.filter((t) => !shown.has(t)) };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useToasts(): readonly ToastData[] {
  return useSyncExternalStore(subscribe, () => toasts);
}
