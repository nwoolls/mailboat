import type { AccountId } from "../../../platform/tauri/bindings";
import { tidyStyle } from "../model/writingStyle";

/** Saves one account's style; rejects when it wasn't saved. */
export type SaveStyle = (account: AccountId, style: string) => Promise<unknown>;

type Line = {
  /** The last style sent, waiting or saved; null when the account's value is current. */
  sent: string | null;
  /** The last style a save confirmed; null when none has yet. */
  confirmed: string | null;
  /** Counts the saves sent, so a failure can tell whether a later one replaced it. */
  seq: number;
  /** Where the next save waits. */
  chain: Promise<void>;
};

// One line per account, outside the page, so saves keep their order and
// their last value when Settings is left and opened again.
const lines = new Map<AccountId, Line>();

function lineFor(account: AccountId): Line {
  let line = lines.get(account);
  if (!line) {
    line = { sent: null, confirmed: null, seq: 0, chain: Promise.resolve() };
    lines.set(account, line);
  }
  return line;
}

/**
 * The style last sent for the account, if any: what its box should show
 * when it opens, ahead of an account value that may not have caught up.
 */
export function sentStyle(account: AccountId): string | null {
  return lines.get(account)?.sent ?? null;
}

/**
 * Saves the account's style after any save still waiting for it. Nothing is
 * sent when it matches the last style sent (or, with none, `saved`, the
 * account's value). A failed save, when no later one was sent after it,
 * hands back to the last style a save confirmed (or, with none, `saved`):
 * the account's value may not have caught up with that confirmation yet.
 */
export function queueStyleSave(
  account: AccountId,
  style: string,
  saved: string,
  save: SaveStyle,
  onError: (e: unknown) => void,
): void {
  const line = lineFor(account);
  const next = tidyStyle(style);
  if (next === (line.sent ?? saved)) return;
  const seq = ++line.seq;
  line.sent = next;
  line.chain = line.chain.then(() =>
    save(account, next).then(
      () => {
        line.confirmed = next;
      },
      (e: unknown) => {
        if (line.seq === seq) line.sent = line.confirmed;
        onError(e);
      },
    ),
  );
}

/** Waits for every account's saves; for tests. */
export async function styleSavesSettled(): Promise<void> {
  await Promise.all([...lines.values()].map((l) => l.chain));
}

/** Forgets every account's line; for tests. */
export function forgetStyleSaves(): void {
  lines.clear();
}
