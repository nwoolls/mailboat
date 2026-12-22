import { useSyncExternalStore } from "react";
import type { ImportProgress } from "../../../platform/tauri/bindings";
import { type Pace, timeLeft } from "../model/importView";

/**
 * Whether the import sheet is open. One import at a time, so one sheet: it
 * chooses what to import when there's no import, and shows the one there
 * is otherwise (its progress, or its report once it ends). Minimized, the
 * import shows as a tab at the bottom right, like a new message, and goes
 * on; so does an import the app picks up again at start.
 */
let open = false;
/** The sheet closed: the tab it minimized to takes the focus. */
let tabFocus = false;
/** Imports whose report was closed: a late event about one is ignored. */
const forgotten = new Set<number>();
let pace: (Pace & { id: number }) | null = null;
/** When the latest report came, the time left is worked out at. */
let latest = 0;
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useImportOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}

export function openImport() {
  open = true;
  tabFocus = false;
  changed();
}

/** Minimized or closed: an import under way goes on, shown as a tab. */
export function closeImport() {
  open = false;
  tabFocus = true;
  changed();
}

/**
 * Notes where a run began, from the import's progress events, so the time
 * left is worked out from this run alone: a pause, a wait for Gmail or a
 * quit starts it afresh.
 */
export function notePace(p: ImportProgress, now = Date.now()) {
  latest = now;
  const going = p.state === "running" && !p.waiting;
  if (!going) pace = null;
  else if (pace?.id !== p.id) pace = { id: p.id, at: now, bytesDone: p.bytesDone };
}

/**
 * The time left, as of the latest report (reports come after each email
 * and each piece of a large one, so it stays current while it runs).
 */
export function leftFor(p: ImportProgress): string | null {
  return timeLeft(p, pace?.id === p.id ? pace : null, latest);
}

/** Once, after the sheet closed: whether the tab should take the focus. */
export function takeTabFocus(): boolean {
  const take = tabFocus;
  tabFocus = false;
  return take;
}

/** The import's report was closed (`import_dismiss`). */
export function forgetImport(id: number) {
  forgotten.add(id);
}

/** Whether an import's report was closed, so its events are stale. */
export function isForgotten(id: number): boolean {
  return forgotten.has(id);
}
