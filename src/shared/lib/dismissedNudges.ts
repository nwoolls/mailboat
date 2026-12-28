import { useSyncExternalStore } from "react";
import type { Nudge } from "../../platform/tauri/bindings";

/**
 * Emails dismissed from To Reply or Waiting since the app started, hidden
 * as rows and the open conversation are drawn. The lists already read keep
 * what Rust said, so a read landing late can't bring one back, and nothing
 * has to be read while another change is on its way to Gmail. Rust keeps
 * the dismissals themselves (`mail_core::nudges::dismiss`).
 */
let dismissed: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

/** With its date, as SQLite can give a deleted email's ID to another. */
export const nudgeKey = (nudge: Nudge) => `${nudge.messageId}:${nudge.at}`;

export function setNudgeDismissed(nudge: Nudge, on: boolean) {
  const next = new Set(dismissed);
  if (on) next.add(nudgeKey(nudge));
  else next.delete(nudgeKey(nudge));
  dismissed = next;
  for (const tell of listeners) tell();
}

export function useDismissedNudges(): ReadonlySet<string> {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => dismissed,
  );
}
