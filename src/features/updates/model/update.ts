/** Where the app is with updating itself, as the window sees it. */
export type UpdateState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "upToDate" }
  /** A newer version is there. `error` is why the last try to install it failed. */
  | { kind: "available"; version: string; error?: string }
  | { kind: "installing"; version: string; downloaded: number; total: number | null }
  /** A look somebody asked for couldn't be made. */
  | { kind: "failed"; message: string };

/** What the Settings → About row says. */
export function describeUpdate(state: UpdateState): string {
  switch (state.kind) {
    case "idle":
      return "Not checked yet in this session.";
    case "checking":
      return "Checking…";
    case "upToDate":
      return "You have the latest version.";
    case "available":
      return state.error
        ? `Version ${state.version} is available, but it couldn’t be installed: ${state.error}`
        : `Version ${state.version} is available.`;
    case "installing":
      return `Downloading version ${state.version}…`;
    case "failed":
      return state.message;
  }
}

/** The download's progress as a whole percent, or null while the size isn't known. */
export function percent(downloaded: number, total: number | null): number | null {
  if (total === null || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
}

/** Whether "Check for updates" can be pressed: not while one is going on. */
export function canCheck(state: UpdateState): boolean {
  return state.kind !== "checking" && state.kind !== "installing";
}

/**
 * Whether the top-right notice shows: an update the person hasn't put off
 * with "Later" (for this version, until the next launch), and always while
 * one is installing.
 */
export function showNotice(state: UpdateState, dismissed: ReadonlySet<string>): boolean {
  if (state.kind === "installing") return true;
  return state.kind === "available" && !dismissed.has(state.version);
}

/**
 * The versions the release tooling accepts (`SEMVER` in
 * `scripts/releaseFiles.ts`, the same pattern), so every release that can
 * be tagged gets its links (review), and nothing else rides along in an
 * address.
 */
const SEMVER = /^(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/**
 * The version whose What's new page tells what's new in `version`: a beta
 * shows the page of the version it leads to (`0.8.0-beta.2` → `0.8.0`), as
 * `mail_core::whats_new::page_version` picks the page. Null for anything
 * that isn't a version.
 */
export function pageVersion(version: string): string | null {
  return SEMVER.exec(version)?.[1] ?? null;
}

/** The line under the What's new sheet's title: which version you have, and whether this one is on offer. */
export function whatsNewSubtitle(running: string | undefined, offered: boolean): string | null {
  if (running === undefined) return offered ? "Ready to install." : null;
  return offered ? `Ready to install. You have ${running}.` : `You have ${running}.`;
}

/**
 * A version's release page, where its notes are ("What's new" in the
 * update notice). The address follows from the version, as the release
 * workflow tags it (`v` and the version), so the version is all it takes
 * from the update check. The notes in the app, signed like the download,
 * are for later (docs/ROADMAP.md).
 */
export function releaseNotesUrl(repository: string, version: string): string | null {
  if (!SEMVER.test(version)) return null;
  return `${repository.replace(/\/+$/, "")}/releases/tag/v${encodeURIComponent(version)}`;
}
