import type { Address } from "../../../platform/tauri/bindings";
import { fullAddress } from "./recipients";

/** What a person's card offers, in order. */
export type PersonCardItem = "write" | "copyAddress" | "copyFull" | "search";

/** The name a person goes by in the email, or their address when it gives none. */
export function personName(a: Address): string {
  return a.name?.trim() || a.email;
}

/**
 * The card's items: a new message to them, their address copied, the name
 * and address copied (only when the email gives a name, or it would copy
 * the same as the item above), and their emails searched.
 */
export function personCardItems(a: Address): PersonCardItem[] {
  return ["write", "copyAddress", ...(a.name?.trim() ? (["copyFull"] as const) : []), "search"];
}

/** What each copy item puts on the clipboard. */
export function personCopyText(a: Address, item: "copyAddress" | "copyFull"): string {
  return item === "copyFull" ? fullAddress(a) : a.email;
}

/**
 * The search for their emails: the address alone, as typing it in the
 * search box would be. Gmail and the cache find it wherever it's written:
 * From, To, Cc or the text.
 */
export function personSearch(a: Address): string {
  return a.email;
}
