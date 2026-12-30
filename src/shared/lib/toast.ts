import { useSyncExternalStore } from "react";
import type { ToastData } from "../ui/Toasts";

/** How long a toast stays up. */
export const TOAST_MS = 6000;
/** The most kept at once; past it the oldest goes, unless it's `timed`. */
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
export function showToast(toast: Omit<ToastData, "id">, instead?: number): number {
  const there = toasts.some((t) => t.id === instead);
  const shown = { ...toast, id: there ? instead! : ++seq };
  const next = there ? toasts.map((t) => (t.id === shown.id ? shown : t)) : [...toasts, shown];
  const kept = next.filter((t) => t === shown || stays(t) || stays(shown));
  const oldest = kept.length > MOST ? kept.find((t) => !t.timed && t !== shown) : undefined;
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
 * The toasts that show and the ones tucked away, each oldest first. One whose
 * Undo runs out (`timed`) keeps its place: a message about to go out can't
 * be stopped later.
 */
export function arrange(all: readonly ToastData[]): { front: ToastData[]; back: ToastData[] } {
  const timed = all.filter((t) => t.timed).slice(-SHOWN);
  const room = SHOWN - timed.length;
  const others = room > 0 ? all.filter((t) => !timed.includes(t)).slice(-room) : [];
  const shows = (t: ToastData) => timed.includes(t) || others.includes(t);
  return { front: all.filter(shows), back: all.filter((t) => !shows(t)) };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useToasts(): readonly ToastData[] {
  return useSyncExternalStore(subscribe, () => toasts);
}
