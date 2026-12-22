import { useSyncExternalStore } from "react";

/**
 * What the What's new sheet shows, if it's open: the version on offer,
 * from the update notice (with Install and restart), or the version that's
 * running, from Settings → About, the Help menu, ⌘K or the first start
 * after an update. One sheet for the whole window, so any of them can open
 * it. `url` is the page when it was already found (at start), so it isn't
 * asked for twice.
 */
export type WhatsNewRequest = { from: "notice"; version: string } | { from: "app"; url?: string };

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

/**
 * Opens the start's page unless another sheet is open, and says whether the
 * sheet is (or is about to be) showing that page. Asked twice for the same
 * page (React's second effect), it's still that page's sheet.
 */
export function openWhatsNewIfClosed(url: string): boolean {
  if (request !== null) return request.from === "app" && request.url === url;
  set({ from: "app", url });
  return true;
}

export function closeWhatsNew() {
  set(null);
}
