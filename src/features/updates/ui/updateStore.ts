import { useMutationState } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { type AccountId, commands, events } from "../../../platform/tauri/bindings";
import { IS_TAURI, IpcError, unwrap } from "../../../platform/tauri/ipc";
import { SIGN_IN, useSyncStates } from "../../../shared/lib/queries";
import { CLIENT_RETIRED, updateRequired } from "../../accounts/model/accounts";
import { saveOpenDrafts } from "../../compose/ui/useCompose";
import { canCheck, type UpdateState } from "../model/update";

/**
 * The app's own update, shared by Settings → About and the top-right notice:
 * one state, held here, since an update found in the background must show in
 * both. Rust does the looking and installing (`src-tauri/src/updates.rs`).
 */
let state: UpdateState = { kind: "idle" };
/** Versions put off with "Later". Only for this run: the notice returns at launch. */
let putOff: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function set(next: UpdateState) {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(subscribe, () => state);
}

export function usePutOffUpdates(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => putOff);
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Whether this copy must be updated to keep signing in to Google: an
 * account's sync says so, or the last sign-in did (the first account's,
 * before there's any to sync).
 */
export function useUpdateRequired(): boolean {
  const signIn = useMutationState({
    filters: { mutationKey: SIGN_IN },
    select: (m) => m.state.error,
  }).at(-1);
  const states = useSyncStates().data ?? [];
  return updateRequired(states) || (signIn instanceof IpcError && signIn.kind === CLIENT_RETIRED);
}

/** Whether that's so for one account; another's access can go on a while. */
export function useAccountUpdateRequired(account: AccountId): boolean {
  return updateRequired((useSyncStates().data ?? []).filter((s) => s.accountId === account));
}

/**
 * Looks for the newest update, past one found earlier: that one may still
 * carry what Google stopped accepting. It stands if the look fails.
 */
export async function lookForNewest(): Promise<void> {
  const before = state;
  await checkForUpdates();
  if (state.kind === "failed" && before.kind === "available") set(before);
}

/** "Check for updates". */
export async function checkForUpdates(): Promise<void> {
  if (!canCheck(state)) return;
  set({ kind: "checking" });
  try {
    const found = await unwrap(commands.updateCheck());
    set(found ? { kind: "available", version: found.version } : { kind: "upToDate" });
  } catch (e) {
    set({ kind: "failed", message: errorText(e) });
  }
}

/**
 * "Install and restart": the messages being written are saved first (the
 * app restarts at once, and anything typed since the last save would be
 * lost); if one can't be saved, nothing is installed. Then Rust downloads the
 * update and checks its signature. What was written during the download is
 * saved the same way, and Rust installs the update and starts the new
 * version, so this only comes back with an error.
 */
export async function installUpdate(): Promise<void> {
  if (state.kind !== "available") return;
  const { version } = state;
  set({ kind: "installing", version, downloaded: 0, total: null });
  try {
    if (!(await saveOpenDrafts())) return notSaved(version);
    await unwrap(commands.updateDownload());
    if (!(await saveOpenDrafts())) return notSaved(version);
    await unwrap(commands.updateInstall());
  } catch (e) {
    set({ kind: "available", version, error: errorText(e) });
  }
}

function notSaved(version: string) {
  set({
    kind: "available",
    version,
    error:
      "Couldn’t save a message you’re writing, so nothing was installed. Save or send it, then try again.",
  });
}

/** "Later": not again for this version until the next launch. */
export function putOffUpdate(version: string) {
  putOff = new Set([...putOff, version]);
  for (const listener of listeners) listener();
}

/** What Rust says on its own: an update found by a look nobody asked for, and a download's progress. */
export function useUpdateEvents() {
  useEffect(() => {
    if (!IS_TAURI) return;
    const unlisteners = [
      events.updateAvailableEvent.listen((e) => {
        // Not in the middle of installing one.
        if (state.kind === "installing") return;
        set({ kind: "available", version: e.payload.version });
      }),
      events.updateProgressEvent.listen((e) => {
        if (state.kind !== "installing") return;
        set({ ...state, downloaded: e.payload.downloaded, total: e.payload.total });
      }),
    ];
    return () => {
      for (const unlisten of unlisteners) void unlisten.then((fn) => fn());
    };
  }, []);
}
