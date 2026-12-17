import type { FillProgress, Subscription } from "../../../platform/tauri/bindings";

/**
 * The Subscriptions view (`mail_core::subscriptions`, owner 2026-12-17:
 * mockup A): mailing lists with mail in the last 30 days, busiest first,
 * each with Unsubscribe. What it says, and which rows it shows.
 */

export const SUBSCRIPTIONS_TITLE = "Subscriptions";

export const SUBSCRIPTIONS_DESCRIPTION =
  "Mailing lists that sent you mail in the last 30 days, busiest first. After you unsubscribe, a list can take a few days to stop.";

export const EMPTY_TITLE = "No mailing lists in the last 30 days";

export const EMPTY_BODY =
  "Newsletters and other lists you get mail from show up here, with a way to unsubscribe.";

export const FILL_HINT = "Lists show up as they’re found. It keeps going if you leave this view.";

/** A row's identity: a list is per account. */
export function subscriptionKey(s: Pick<Subscription, "accountId" | "key">): string {
  return `${s.accountId}:${s.key}`;
}

const grouped = (n: number) => n.toLocaleString("en-US");

/** "1 email", "23 emails". */
export function emailCount(n: number): string {
  return `${grouped(n)} ${n === 1 ? "email" : "emails"}`;
}

/**
 * The rows to show: the lists as Rust has them, plus the ones left during
 * this visit, which stay (dimmed, "Unsubscribed") until the view is left,
 * in the order Rust sorts them (busiest first, then by name).
 */
export function shownRows(
  lists: Subscription[],
  left: Subscription[],
): { row: Subscription; left: boolean }[] {
  const listed = new Set(lists.map(subscriptionKey));
  const leftKeys = new Set(left.map(subscriptionKey));
  const rows = [
    ...lists.map((row) => ({ row, left: leftKeys.has(subscriptionKey(row)) })),
    ...left.filter((row) => !listed.has(subscriptionKey(row))).map((row) => ({ row, left: true })),
  ];
  return rows.toSorted(
    (a, b) =>
      b.row.count - a.row.count ||
      a.row.name.toLowerCase().localeCompare(b.row.name.toLowerCase()) ||
      a.row.accountId - b.row.accountId,
  );
}

/** The fill-ins under way, added up over the accounts; `null` when none. */
export function fillTotal(
  fills: FillProgress[],
): { done: number; total: number; share: number } | null {
  const going = fills.filter((f) => f.done < f.total);
  if (going.length === 0) return null;
  const done = going.reduce((n, f) => n + f.done, 0);
  const total = going.reduce((n, f) => n + f.total, 0);
  return { done, total, share: total === 0 ? 0 : done / total };
}

/** Whether a fill-in this visit stopped on an error. */
export function fillFailed(fills: FillProgress[]): boolean {
  return fills.some((f) => f.failed);
}

export const FILL_FAILED =
  "Couldn’t check all your recent mail for lists. It tries again the next time you open Subscriptions.";

/** The status line while it fills in. */
export function fillStatus(done: number, total: number): string {
  return `Finding mailing lists in the last 30 days of mail… ${grouped(done)} of ${grouped(total)} emails`;
}

/** A newer progress report replaces the one it follows, per account. */
export function withProgress(fills: FillProgress[], next: FillProgress): FillProgress[] {
  return [...fills.filter((f) => f.accountId !== next.accountId), next];
}

/** The search that shows a list's emails. */
export function senderSearch(address: string): string {
  return `from:${address}`;
}

/** The first letter of a list's name, for its round badge. */
export function badgeLetter(name: string): string {
  const letter = [...name.trim()].find((c) => /\p{L}|\p{N}/u.test(c));
  return (letter ?? "?").toLocaleUpperCase();
}

/** Muted colors for the badges, one picked per list from its key. */
const BADGE_COLORS = [
  "#6b8f5e",
  "#3a6ea5",
  "#8a6bb0",
  "#b0694a",
  "#2f8a8a",
  "#9a7a2e",
  "#5a7ab0",
  "#a0567a",
];

export function badgeColor(key: string): string {
  let hash = 0;
  for (const c of key) hash = (hash * 31 + c.codePointAt(0)!) >>> 0;
  return BADGE_COLORS[hash % BADGE_COLORS.length]!;
}
