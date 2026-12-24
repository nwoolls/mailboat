import { describe, expect, it } from "vitest";
import type { AccountSyncState } from "../../../platform/tauri/bindings";
import {
  accountInitial,
  syncAttention,
  syncBadge,
  syncHint,
  updateRequired,
  upsertSyncState,
} from "./accounts";

const state = (accountId: number, status: AccountSyncState["status"]): AccountSyncState => ({
  accountId,
  status,
  errorKind: null,
  errorMessage: null,
  lastSyncAt: null,
});

describe("accounts", () => {
  it("initials prefer the display name", () => {
    expect(accountInitial({ email: "me@gmail.com", displayName: "jordan" })).toBe("J");
    expect(accountInitial({ email: "work@work.example.com", displayName: null })).toBe("W");
  });

  it("an auth error asks the user to sign in again", () => {
    expect(syncBadge(state(1, "authError"))).toEqual({
      tone: "error",
      label: "Google signed you out · sign in again",
    });
    expect(syncBadge(undefined).tone).toBe("ok");
    expect(syncBadge({ ...state(1, "backoff"), errorKind: "rate_limited" }).label).toMatch(
      /slow down/,
    );
    expect(syncBadge(state(1, "backoff")).label).toBe("Retrying soon");
  });

  it("an account waiting to finish switching route asks for that, whatever its sync says", () => {
    for (const s of [undefined, state(1, "idle"), state(1, "authError")])
      expect(syncBadge(s, true)).toEqual({ tone: "error", label: "Sign in to finish switching" });
  });

  it("an account stopped for want of a license is paused, not failing", () => {
    const stopped = { ...state(1, "error"), errorKind: "license", errorMessage: "ended" };
    expect(syncBadge(stopped)).toEqual({ tone: "paused", label: "Sync paused" });
    // The banner says it: no dot on the hidden sidebar's toggle.
    expect(syncAttention([stopped])).toBeNull();
    expect(syncBadge({ ...state(1, "error"), errorMessage: "Gmail said no" }).tone).toBe("error");
  });

  it("a copy Google no longer accepts asks for the update", () => {
    const retired = { ...state(2, "error"), errorKind: "client_retired", errorMessage: "long" };
    expect(syncBadge(retired)).toEqual({ tone: "warn", label: "Update required" });
    expect(updateRequired([state(1, "idle"), retired])).toBe(true);
    expect(updateRequired([state(1, "authError")])).toBe(false);
  });

  it("hover text adds the last sync time when up to date", () => {
    const synced = { ...state(1, "idle"), lastSyncAt: new Date(2026, 9, 15, 15, 12).getTime() };
    expect(syncHint(synced, "en-US")).toBe("Up to date · last synced Oct 15, 3:12 PM");
    expect(syncHint(state(1, "idle"))).toBe("Up to date");
    expect(syncHint(state(1, "authError"))).toBe("Google signed you out · sign in again");
  });

  it("only retries and errors call for attention, errors first", () => {
    expect(syncAttention([state(1, "idle"), state(2, "syncing")])).toBeNull();
    expect(syncAttention([state(1, "backoff"), state(2, "idle")])).toBe("warn");
    expect(syncAttention([state(1, "backoff"), state(2, "error")])).toBe("error");
  });

  it("status events replace only their own account's entry", () => {
    const list = [state(1, "idle"), state(2, "idle")];
    const next = upsertSyncState(list, state(2, "authError"));
    expect(next.map((s) => s.status)).toEqual(["idle", "authError"]);
  });
});
