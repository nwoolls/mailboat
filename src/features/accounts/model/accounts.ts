import type { Account, AccountId, AccountSyncState } from "../../../platform/tauri/bindings";

export type AccountIndex = Map<AccountId, Account>;

export function indexAccounts(accounts: Account[]): AccountIndex {
  return new Map(accounts.map((a) => [a.id, a]));
}

/** The error kind of a copy Google no longer accepts (`CoreError::ClientRetired`). */
export const CLIENT_RETIRED = "client_retired";

/**
 * Whether this copy of the app must be updated to keep signing in to
 * Google (docs/PAID.md → Rotating the secret). Never on the free route.
 */
export function updateRequired(states: readonly AccountSyncState[]): boolean {
  return states.some((s) => s.errorKind === CLIENT_RETIRED);
}

/** Initial for the account avatar. */
export function accountInitial(a: Pick<Account, "email" | "displayName">): string {
  return (a.displayName?.trim() || a.email).charAt(0).toUpperCase();
}

export type SyncBadge = { tone: "ok" | "busy" | "warn" | "error" | "paused"; label: string };

/**
 * Short status text for an account's sync state. `moving`: the account
 * waits to sign in after the app switched route, which is why it's out.
 */
export function syncBadge(state: AccountSyncState | undefined, moving = false): SyncBadge {
  // Out whatever its last sync said: it can't sync until it signs in.
  if (moving) return { tone: "error", label: "Sign in to finish switching" };
  switch (state?.status) {
    case undefined:
    case "idle":
      return { tone: "ok", label: "Up to date" };
    case "syncing":
      return { tone: "busy", label: "Syncing…" };
    case "backoff":
      return {
        tone: "warn",
        label:
          state.errorKind === "rate_limited"
            ? "Google asked to slow down — continuing shortly"
            : "Retrying soon",
      };
    case "authError":
      return { tone: "error", label: "Google signed you out · sign in again" };
    case "error":
      // The paid route without a license: stopped on purpose, and the
      // banner above the mail says why and what to do.
      if (state.errorKind === "license") return { tone: "paused", label: "Sync paused" };
      // Google no longer accepts this copy: the update notice says it whole.
      if (state.errorKind === CLIENT_RETIRED) return { tone: "warn", label: "Update required" };
      return { tone: "error", label: state.errorMessage ?? "Sync error" };
  }
}

/** Hover text for the account avatar: the badge, plus when it last synced. */
export function syncHint(
  state: AccountSyncState | undefined,
  locale?: string,
  moving = false,
): string {
  const badge = syncBadge(state, moving);
  if (badge.tone !== "ok" || !state?.lastSyncAt) return badge.label;
  const when = new Date(state.lastSyncAt).toLocaleString(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `${badge.label} · last synced ${when}`;
}

/**
 * The most serious problem across accounts, for the dot on the sidebar
 * toggle when the sidebar is hidden. Routine syncing isn't a problem.
 */
export function syncAttention(states: AccountSyncState[]): "warn" | "error" | null {
  const tones = new Set(states.map((s) => syncBadge(s).tone));
  if (tones.has("error")) return "error";
  if (tones.has("warn")) return "warn";
  return null;
}

/** Merges a status event into the cached list (one entry per account). */
export function upsertSyncState(
  list: AccountSyncState[],
  next: AccountSyncState,
): AccountSyncState[] {
  const rest = list.filter((s) => s.accountId !== next.accountId);
  return [...rest, next].toSorted((a, b) => a.accountId - b.accountId);
}
