import type { Address, Unsubscribe, UnsubscribeKind } from "../../../platform/tauri/bindings";
import { APP_NAME } from "../../../shared/lib/brand";

/**
 * Unsubscribe from an email's mailing list (`mail_core::unsubscribe`):
 * what the reader's button, its confirmation and the toast after it say.
 * The list is named as its sender is, and the address is the account's the
 * list mail came to.
 */

/** Who the list is, in its own words: the sender's name, else address. */
export function listName(from: Address): string {
  return from.name?.trim() || from.email;
}

/** The email's Unsubscribe as it shows, `null` when it shows nothing. */
export function unsubscribeShown(
  state: Unsubscribe,
): { kind: "offered"; offer: UnsubscribeKind } | { kind: "done"; at: number } | null {
  if (state.state === "offered") return { kind: "offered", offer: state.kind };
  if (state.state === "done") return { kind: "done", at: state.at };
  return null;
}

/** The button's tooltip. */
export function unsubscribeHint(kind: UnsubscribeKind, list: string): string {
  switch (kind) {
    case "oneClick":
      return `Ask ${list} to stop sending you this list`;
    case "email":
      return `Email ${list} to stop this list`;
    case "website":
      return `Open ${list}’s unsubscribe page in your browser`;
  }
}

/** The confirmation: asked every time, as it can't be undone. */
export function unsubscribeConfirm(
  kind: UnsubscribeKind,
  list: string,
  address: string | null,
): { title: string; body: string; confirmLabel: string } {
  const to = address ?? "your address";
  switch (kind) {
    case "oneClick":
      return {
        title: `Unsubscribe from ${list}?`,
        body: `${APP_NAME} asks ${list} to stop sending to ${to}. A few more emails may arrive while it catches up.`,
        confirmLabel: "Unsubscribe",
      };
    case "email":
      return {
        title: `Unsubscribe from ${list}?`,
        body: `${APP_NAME} sends ${list} an unsubscribe email from ${to}. You’ll find it in Sent.`,
        confirmLabel: "Send and unsubscribe",
      };
    case "website":
      return {
        title: `Unsubscribe on ${list}’s website?`,
        body: `${list} asks you to unsubscribe on its website. The page opens in your browser, where you finish.`,
        confirmLabel: "Open the page",
      };
  }
}

/** The toast once it's done; none for a page, which the browser shows. */
export function unsubscribedToast(kind: UnsubscribeKind, list: string): string | null {
  switch (kind) {
    case "oneClick":
      return `Unsubscribed from ${list}.`;
    case "email":
      return `Unsubscribe email sent to ${list}.`;
    case "website":
      return null;
  }
}

/** The tooltip on "Unsubscribed": when it was left. */
export function unsubscribedHint(at: number, locale?: string): string {
  const day = new Date(at).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `You unsubscribed from this list on ${day}.`;
}
