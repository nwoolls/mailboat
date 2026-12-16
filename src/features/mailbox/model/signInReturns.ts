import type {
  AccountFilter,
  AccountId,
  AccountSyncState,
  SyncStatus,
} from "../../../platform/tauri/bindings";

/**
 * Counts, per account, the times it came back after Google signed it out,
 * fed every sync status event as it arrives (`useMailEvents`). An account
 * is back once a whole sync pass works again (`idle`), not when sign-in
 * ends: that's when its new token is known to work. Every retry reports
 * `syncing` first, so only `idle` ends a sign-out, as in Rust's `SignOuts`
 * (`mail::notify`). A request for older mail keeps the count it was sent
 * with, so its "Try again" can tell whether an account came back since.
 */
export class SignInReturns {
  private signedOut = new Set<AccountId>();
  private counts = new Map<AccountId, number>();
  private total = 0;
  private listeners = new Set<() => void>();

  /**
   * Feeds a status event. `before` is the account's status the app had
   * until now (from the first status list too, so an account signed out
   * at launch counts).
   */
  see(before: SyncStatus | undefined, next: AccountSyncState) {
    const id = next.accountId;
    if (before === "authError" || next.status === "authError") this.signedOut.add(id);
    if (next.status !== "idle" || !this.signedOut.delete(id)) return;
    this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
    this.total += 1;
    for (const l of this.listeners) l();
  }

  /** The returns of the accounts a list covers, added up. */
  count(accounts: AccountFilter): number {
    let n = 0;
    for (const [id, c] of this.counts)
      if (accounts.kind === "all" || accounts.ids.includes(id)) n += c;
    return n;
  }

  /** For `useSyncExternalStore`: changes with every return. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  version = () => this.total;
}

/** The app's one count. */
export const signInReturns = new SignInReturns();
