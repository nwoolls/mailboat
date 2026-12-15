import type { AccountFilter, AccountId, AccountSyncState } from "../../../platform/tauri/bindings";

/**
 * Follows which accounts Google has signed out, to tell when one is back.
 * An account is back once a whole sync pass works again (`idle`), not when
 * sign-in ends: that's when its new token is known to work. Every retry
 * reports `syncing` first, so only `idle` ends a sign-out, as in Rust's
 * `SignOuts` (`mail::notify`).
 */
export function signedBackIn(
  signedOut: ReadonlySet<AccountId>,
  states: readonly AccountSyncState[],
): { signedOut: ReadonlySet<AccountId>; back: AccountId[] } {
  const next = new Set(signedOut);
  const back: AccountId[] = [];
  for (const s of states) {
    if (s.status === "authError") next.add(s.accountId);
    else if (s.status === "idle" && next.delete(s.accountId)) back.push(s.accountId);
  }
  return { signedOut: next, back };
}

/** Whether a list's accounts include this one. */
export function covers(filter: AccountFilter, account: AccountId): boolean {
  return filter.kind === "all" || filter.ids.includes(account);
}
