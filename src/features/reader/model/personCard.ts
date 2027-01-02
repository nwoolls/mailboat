import type { Address } from "../../../platform/tauri/bindings";

/** The name a person goes by in the email, or their address when it gives none. */
export function personName(a: Address): string {
  return a.name?.trim() || a.email;
}

/**
 * The search for their emails: the address alone, as typing it in the
 * search box would be. Gmail and the cache find it wherever it's written:
 * From, To, Cc or the text.
 */
export function personSearch(a: Address): string {
  return a.email;
}

/**
 * The card's bell: on when this person's mail notifies. Someone who does
 * because you've written to them can't be taken off a list they aren't on,
 * so the bell says why and stays (`fixed`).
 */
export function notifyBell(listed: boolean, writtenTo: boolean) {
  if (listed && writtenTo) return { on: true, fixed: false, label: "Remove from the list" };
  if (listed) return { on: true, fixed: false, label: "Stop notifying me about them" };
  if (writtenTo) return { on: true, fixed: true, label: "Notifies you: you’ve written to them" };
  return { on: false, fixed: false, label: "Notify me about them" };
}
