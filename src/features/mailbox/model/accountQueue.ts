/**
 * Changes to mail go to Gmail one after another per account, in the order
 * they were made, so a later change can't reach Gmail before an earlier one
 * (a mark-read on open after a manual mark-unread; a label given again
 * between an Undo's emails). Accounts don't wait on each other. The screen
 * still shows each change at once: only the request waits.
 */
export class AccountQueue {
  private tails = new Map<number | null, Promise<unknown>>();
  private waiting = 0;
  private idle: (() => void)[] = [];

  /**
   * Runs `work` after every earlier piece of work for `account` has
   * settled (succeeded or failed). `null` is a queue of its own, for work
   * whose account isn't known.
   */
  run<T>(account: number | null, work: () => Promise<T>): Promise<T> {
    this.waiting += 1;
    const previous = this.tails.get(account) ?? Promise.resolve();
    // Counted done before the caller hears, so a caller that checks `busy`
    // as it settles doesn't count itself.
    const done = previous.then(work, work).finally(() => {
      this.waiting -= 1;
      if (this.waiting === 0) for (const callback of this.idle.splice(0)) callback();
    });
    const tail = done.catch(() => undefined);
    this.tails.set(account, tail);
    void tail.then(() => {
      if (this.tails.get(account) === tail) this.tails.delete(account);
    });
    return done;
  }

  /** Whether any account still has work queued or under way. */
  busy(): boolean {
    return this.waiting > 0;
  }

  /** Calls `callback` once nothing is queued, at once if nothing is. */
  whenIdle(callback: () => void): void {
    if (this.waiting === 0) callback();
    else this.idle.push(callback);
  }
}

/** The one queue the app's mail changes go through. */
export const mailChanges = new AccountQueue();

/**
 * Splits `ids` by account, keeping their order within each; an id whose
 * account isn't known goes under `null`.
 */
export function byAccount<T>(
  ids: readonly T[],
  accountOf: (id: T) => number | undefined,
): Map<number | null, T[]> {
  const groups = new Map<number | null, T[]>();
  for (const id of ids) {
    const account = accountOf(id) ?? null;
    const group = groups.get(account);
    if (group) group.push(id);
    else groups.set(account, [id]);
  }
  return groups;
}
