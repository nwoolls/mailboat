import { useSyncExternalStore } from "react";

/**
 * What the What's new sheet shows, if it's open: the version on offer,
 * from the update notice (with Install and restart), or the version that's
 * running, from Settings → About, the Help menu or ⌘K. One sheet for the
 * whole window, so any of them can open it.
 */
export type WhatsNewRequest = { from: "notice"; version: string } | { from: "app" };

let request: WhatsNewRequest | null = null;
const listeners = new Set<() => void>();

function set(next: WhatsNewRequest | null) {
  request = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useWhatsNew(): WhatsNewRequest | null {
  return useSyncExternalStore(subscribe, () => request);
}

export function openWhatsNew(next: WhatsNewRequest) {
  set(next);
}

export function closeWhatsNew() {
  set(null);
}
