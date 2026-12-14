// Crates the app uses directly that Tauri's own crates use too, held to the
// same version as Tauri's, so the Linux build has one copy and the app's code
// speaks to the same library the plugins do (`tauriAligned.test.ts` reads
// Cargo.lock).
//
// zbus (D-Bus): Linux notifications (src-tauri/src/notifications.rs) and the
// theme (src-tauri/src/theme.rs). Dependabot ignores zbus's major versions
// (.github/dependabot.yml), because it would move the app ahead of Tauri on
// its own; when Tauri's plugins move to a new major, the test fails until
// src-tauri/Cargo.toml follows them, by hand.

/** The app's crate in Cargo.lock. */
export const APP_CRATE = "desktop";

/** Each aligned crate, and the Tauri crates whose version it must match. */
export const ALIGNED: Record<string, string[]> = {
  zbus: ["tauri-plugin-notification", "notify-rust", "tauri-plugin-single-instance"],
};

type LockPackage = { name: string; version: string; dependencies: string[] };

/** The packages in a Cargo.lock (name, version, dependency entries). */
export function lockPackages(lock: string): LockPackage[] {
  return lock
    .split(/^\[\[package\]\]$/m)
    .slice(1)
    .map((block) => ({
      name: /^name = "([^"]+)"$/m.exec(block)?.[1] ?? "",
      version: /^version = "([^"]+)"$/m.exec(block)?.[1] ?? "",
      dependencies: [
        ...(/^dependencies = \[([^\]]*)\]/m.exec(block)?.[1]?.matchAll(/"([^"]+)"/g) ?? []),
      ].map((m) => m[1] ?? ""),
    }));
}

/**
 * The version of `dep` that `from` depends on, or undefined when it doesn't.
 * Cargo.lock writes a dependency as its bare name when one version is
 * locked, and adds the version when there are several.
 */
export function dependencyVersion(
  packages: LockPackage[],
  from: string,
  dep: string,
): string | undefined {
  const entry = packages
    .find((p) => p.name === from)
    ?.dependencies.find((d) => d === dep || d.startsWith(`${dep} `));
  if (entry === undefined) return undefined;
  const version = entry.split(" ")[1];
  if (version !== undefined) return version;
  return packages.find((p) => p.name === dep)?.version;
}

/** What is out of line with Tauri's crates, one message each; empty when all match. */
export function misaligned(lock: string): string[] {
  const packages = lockPackages(lock);
  const problems: string[] = [];
  for (const [crate, tauriCrates] of Object.entries(ALIGNED)) {
    const ours = dependencyVersion(packages, APP_CRATE, crate);
    if (ours === undefined) {
      problems.push(`${APP_CRATE} no longer depends on ${crate}: remove it from ALIGNED`);
      continue;
    }
    let used = 0;
    for (const tauriCrate of tauriCrates) {
      const theirs = dependencyVersion(packages, tauriCrate, crate);
      if (theirs === undefined) continue;
      used++;
      if (theirs !== ours) {
        problems.push(
          `${tauriCrate} uses ${crate} ${theirs} but the app uses ${ours}: ` +
            `move ${crate} in src-tauri/Cargo.toml to Tauri's version`,
        );
      }
    }
    if (used === 0) {
      problems.push(
        `none of ${tauriCrates.join(", ")} depends on ${crate} any more: ` +
          `check which Tauri crate brings it in and update ALIGNED`,
      );
    }
  }
  return problems;
}
