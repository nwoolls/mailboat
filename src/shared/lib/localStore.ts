import { useSyncExternalStore } from "react";
import { sharePageSetting, takePageSetting } from "./pageSettings";

/**
 * A setting kept in the web view's storage, shared by every part of the
 * window: `use()` re-renders when it changes, `set()` changes and saves it.
 * For window-only settings (feature flags, screensaver choices); anything
 * Rust needs lives in SQLite instead. `shared`: one a conversation's own
 * window shows too, so every window follows a change (`pageSettings`).
 */
export function localStore<T>(
  key: string,
  parse: (raw: string | null) => T,
  { shared = false } = {},
) {
  let current: T | null = null;
  const listeners = new Set<() => void>();
  const get = (): T => {
    current ??= parse(localStorage.getItem(key));
    return current;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const keep = (next: T, raw: string) => {
    current = next;
    localStorage.setItem(key, raw);
    for (const listener of listeners) listener();
  };
  const set = (next: T) => {
    const raw = JSON.stringify(next);
    keep(next, raw);
    if (shared) sharePageSetting(key, raw);
  };
  if (shared) takePageSetting(key, (raw) => keep(parse(raw), raw));
  return {
    get,
    set,
    /** Back to its default (what an empty store reads as). */
    reset() {
      set(parse(null));
    },
    use(): T {
      return useSyncExternalStore(subscribe, get);
    },
  };
}

export type LocalStore<T> = ReturnType<typeof localStore<T>>;
