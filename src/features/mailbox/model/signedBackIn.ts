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

/**
 * Whether a failed request for older mail is worth asking again: it was
 * sent (`askedAt`, ms) before an account it covers was signed back in
 * (`backAt`, ms per account), so it may have failed only because that
 * account was signed out. A request sent after the return already had the
 * account back.
 */
export function askAgainAfterSignIn(
  backAt: ReadonlyMap<AccountId, number>,
  accounts: AccountFilter,
  askedAt: number,
): boolean {
  for (const [id, at] of backAt) if (at > askedAt && covers(accounts, id)) return true;
  return false;
}
