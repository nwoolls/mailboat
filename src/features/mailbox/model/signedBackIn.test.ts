import { describe, expect, it } from "vitest";
import type { AccountFilter, AccountSyncState, SyncStatus } from "../../../platform/tauri/bindings";
import { askAgainAfterSignIn, covers, signedBackIn } from "./signedBackIn";

const state = (accountId: number, status: SyncStatus): AccountSyncState => ({
  accountId,
  status,
  errorKind: null,
  errorMessage: null,
  lastSyncAt: null,
});

describe("signedBackIn", () => {
  it("is back only once a sync pass works, not while it runs", () => {
    let r = signedBackIn(new Set(), [state(1, "authError")]);
    expect(r.back).toEqual([]);
    r = signedBackIn(r.signedOut, [state(1, "syncing")]);
    expect(r.back).toEqual([]);
    r = signedBackIn(r.signedOut, [state(1, "idle")]);
    expect(r.back).toEqual([1]);
    // Told once.
    expect(signedBackIn(r.signedOut, [state(1, "idle")]).back).toEqual([]);
  });

  it("a retry that fails another way is the same sign-out", () => {
    let r = signedBackIn(new Set(), [state(1, "authError")]);
    r = signedBackIn(r.signedOut, [state(1, "backoff")]);
    expect(r.back).toEqual([]);
    expect(signedBackIn(r.signedOut, [state(1, "idle")]).back).toEqual([1]);
  });

  it("an account that was never signed out isn't back", () => {
    expect(signedBackIn(new Set(), [state(1, "syncing")]).back).toEqual([]);
    expect(signedBackIn(new Set(), [state(1, "idle")]).back).toEqual([]);
  });

  it("follows each account on its own", () => {
    let r = signedBackIn(new Set(), [state(1, "authError"), state(2, "authError")]);
    r = signedBackIn(r.signedOut, [state(1, "idle"), state(2, "authError")]);
    expect(r.back).toEqual([1]);
    r = signedBackIn(r.signedOut, [state(1, "idle"), state(2, "idle")]);
    expect(r.back).toEqual([2]);
  });
});

describe("covers", () => {
  it("all accounts, or the ones named", () => {
    expect(covers({ kind: "all" }, 3)).toBe(true);
    expect(covers({ kind: "only", ids: [1, 2] }, 2)).toBe(true);
    expect(covers({ kind: "only", ids: [1, 2] }, 3)).toBe(false);
  });
});

describe("askAgainAfterSignIn", () => {
  const all = { kind: "all" } as const;
  it("a request sent before the account came back", () => {
    expect(askAgainAfterSignIn(new Map([[1, 200]]), all, 100)).toBe(true);
  });
  it("not one sent after, nor at the same moment", () => {
    expect(askAgainAfterSignIn(new Map([[1, 200]]), all, 300)).toBe(false);
    expect(askAgainAfterSignIn(new Map([[1, 200]]), all, 200)).toBe(false);
  });
  it("only for an account the list covers", () => {
    const only2: AccountFilter = { kind: "only", ids: [2] };
    expect(askAgainAfterSignIn(new Map([[1, 200]]), only2, 100)).toBe(false);
    expect(
      askAgainAfterSignIn(
        new Map([
          [1, 200],
          [2, 50],
          [3, 300],
        ]),
        only2,
        100,
      ),
    ).toBe(false);
    expect(askAgainAfterSignIn(new Map([[2, 200]]), only2, 100)).toBe(true);
  });
  it("nobody came back", () => {
    expect(askAgainAfterSignIn(new Map(), all, 100)).toBe(false);
  });
});
