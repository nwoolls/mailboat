import { commands, events } from "../../platform/tauri/bindings";
import { IS_TAURI } from "../../platform/tauri/ipc";
import { windowLabel } from "../../platform/tauri/thisWindow";

/**
 * Settings kept in the page's own storage that every window should show
 * alike (text size, transparency, the order of emails). Each window runs
 * its own copy of the page, and in the demo and a clean start each has
 * storage of its own too, so a change goes through Rust to the others, and
 * a window opened later asks for what changed before it.
 */
const takers = new Map<string, (raw: string) => void>();

/** Says what to do when another window changes the setting. */
export function takePageSetting(key: string, take: (raw: string) => void) {
  takers.set(key, take);
}

/** Tells the other windows a setting changed here. */
export function sharePageSetting(key: string, raw: string) {
  if (IS_TAURI) void commands.pageSettingShare(key, raw);
}

/** Takes on the other windows' changes from now on; returns a function that stops. */
export function followPageSettings(): () => void {
  if (!IS_TAURI) return () => {};
  const unlisten = events.pageSettingEvent.listen(({ payload }) => {
    if (payload.window !== windowLabel()) takers.get(payload.key)?.(payload.value);
  });
  return () => void unlisten.then((fn) => fn());
}

/** Takes on what changed before this window opened. Call it before the first paint. */
export async function catchUpPageSettings(): Promise<void> {
  const shared = await commands.pageSettingsShared();
  for (const [key, raw] of Object.entries(shared)) if (raw !== undefined) takers.get(key)?.(raw);
}
