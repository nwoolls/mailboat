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
    });
    const tail = done.catch(() => undefined);
    this.tails.set(account, tail);
    void tail.then(() => {
      if (this.tails.get(account) === tail) this.tails.delete(account);
    });
    return done;
  }

  /**
   * Keeps a place in `account`'s queue, behind the work queued so far, for
   * work not known yet (an Undo pressed before the change it undoes has
   * gone through). Work given to the place (`Place.run`) runs there, in
   * the order given; later work for the account waits until the place is
   * `release`d and its work has settled. Every place must be released.
   */
  hold(account: number | null): Place {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let turn!: () => void;
    let last: Promise<unknown> = new Promise<void>((resolve) => {
      turn = resolve;
    });
    void this.run(account, async () => {
      turn();
      await released;
      // Read after the release: all the work given to the place.
      await last;
    });
    return {
      run: <T>(work: () => Promise<T>) => {
        const result = last.then(work);
        last = result.catch(() => undefined);
        return result;
      },
      release,
    };
  }

  /** Whether any account still has work queued or under way. */
  busy(): boolean {
    return this.waiting > 0;
  }
}

/** A place kept in one account's queue (`AccountQueue.hold`). */
export type Place = {
  run<T>(work: () => Promise<T>): Promise<T>;
  release(): void;
};

/**
 * Places kept in each account's queue for one Undo, given to the action
 * that runs it; work for an account with no place here queues as usual.
 */
export type Places = ReadonlyMap<number | null, Place>;

/** Runs `work` in `account`'s place in `places`, or at the end of its queue. */
export function runIn<T>(
  places: Places | undefined,
  account: number | null,
  work: () => Promise<T>,
): Promise<T> {
  return places?.get(account)?.run(work) ?? mailChanges.run(account, work);
}

/** Keeps a place in each of these accounts' queues (`AccountQueue.hold`). */
export function holdPlaces(accounts: Iterable<number | null>): {
  places: Places;
  release: () => void;
} {
  const places = new Map<number | null, Place>();
  for (const account of accounts)
    if (!places.has(account)) places.set(account, mailChanges.hold(account));
  return { places, release: () => places.forEach((p) => p.release()) };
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
