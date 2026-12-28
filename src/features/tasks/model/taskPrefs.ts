/** What the task form remembers; window-only, kept in the web view's storage. */
export type TaskPrefs = {
  /** "Archive the email" was ticked the last time. */
  archive: boolean;
};

export const TASK_PREFS_KEY = "prefs.tasks";

/** What was saved, or on (owner, 2026-12-27). */
export function parseTaskPrefs(raw: string | null): TaskPrefs {
  try {
    const saved = JSON.parse(raw ?? "null") as Partial<TaskPrefs> | null;
    return { archive: saved?.archive !== false };
  } catch {
    return { archive: true };
  }
}
