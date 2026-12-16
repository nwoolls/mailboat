import { describe, expect, it } from "vitest";
import type { AccountSyncState, SyncStatus } from "../../../platform/tauri/bindings";
import { SignInReturns } from "./signInReturns";

const state = (accountId: number, status: SyncStatus): AccountSyncState => ({
  accountId,
  status,
  errorKind: null,
  errorMessage: null,
  lastSyncAt: null,
});
const all = { kind: "all" } as const;

describe("SignInReturns", () => {
  it("counts a return once a sync pass works, not while it runs", () => {
    const r = new SignInReturns();
    r.see("idle", state(1, "authError"));
    r.see("authError", state(1, "syncing"));
    expect(r.count(all)).toBe(0);
    r.see("syncing", state(1, "idle"));
    expect(r.count(all)).toBe(1);
    // A later pass isn't another return.
    r.see("idle", state(1, "syncing"));
    r.see("syncing", state(1, "idle"));
    expect(r.count(all)).toBe(1);
  });

  it("a retry that fails another way is the same sign-out", () => {
    const r = new SignInReturns();
    r.see(undefined, state(1, "authError"));
    r.see("authError", state(1, "backoff"));
    r.see("backoff", state(1, "idle"));
    expect(r.count(all)).toBe(1);
  });

  it("an account signed out at launch counts, from the first status list", () => {
    const r = new SignInReturns();
    r.see("authError", state(1, "syncing"));
    r.see("syncing", state(1, "idle"));
    expect(r.count(all)).toBe(1);
  });

  it("a pass that works without a sign-out isn't a return", () => {
    const r = new SignInReturns();
    r.see("syncing", state(1, "idle"));
    expect(r.count(all)).toBe(0);
  });

  it("counts only the accounts a list covers, and tells listeners", () => {
    const r = new SignInReturns();
    let told = 0;
    r.subscribe(() => (told += 1));
    r.see(undefined, state(1, "authError"));
    r.see(undefined, state(2, "authError"));
    r.see("authError", state(2, "idle"));
    expect(r.count({ kind: "only", ids: [1] })).toBe(0);
    expect(r.count({ kind: "only", ids: [2] })).toBe(1);
    expect(r.count(all)).toBe(1);
    expect(told).toBe(1);
    expect(r.version()).toBe(1);
  });
});
