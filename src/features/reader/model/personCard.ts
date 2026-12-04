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
