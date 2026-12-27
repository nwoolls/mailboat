import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_CRATE, dependencyVersion, lockPackages, misaligned } from "./tauriAligned";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

/** A Cargo.lock with the app and two Tauri crates, each on the zbus given. */
function lock(app: string, notification: string, singleInstance = notification): string {
  const versions = [...new Set([app, notification, singleInstance])];
  const dep = (v: string) => (versions.length === 1 ? '"zbus"' : `"zbus ${v}"`);
  return [
    "version = 4",
    "",
    ...[
      ["desktop", "0.0.0", app],
      ["tauri-plugin-notification", "2.8.1", notification],
      ["tauri-plugin-single-instance", "2.5.5", singleInstance],
    ].map(([name, version, z = ""]) =>
      [
        "[[package]]",
        `name = "${name}"`,
        `version = "${version}"`,
        `dependencies = [\n "serde",\n ${dep(z)},\n]`,
        "",
      ].join("\n"),
    ),
    ...versions.map((v) => ["[[package]]", 'name = "zbus"', `version = "${v}"`, ""].join("\n")),
  ].join("\n");
}

describe("crates held to Tauri's version", () => {
  it("match in the repository's Cargo.lock", () => {
    expect(misaligned(read("Cargo.lock"))).toEqual([]);
  });

  it("pass when the app and Tauri's crates lock one zbus", () => {
    expect(misaligned(lock("5.19.0", "5.19.0"))).toEqual([]);
  });

  it("fail when Tauri's plugins move to a new zbus and the app stays behind", () => {
    expect(misaligned(lock("5.19.0", "6.6.0"))).toEqual([
      "tauri-plugin-notification uses zbus 6.6.0 but the app uses 5.19.0: " +
        "move zbus in src-tauri/Cargo.toml to Tauri's version",
      "tauri-plugin-single-instance uses zbus 6.6.0 but the app uses 5.19.0: " +
        "move zbus in src-tauri/Cargo.toml to Tauri's version",
    ]);
  });

  it("fail when the app moves ahead of Tauri's plugins", () => {
    expect(misaligned(lock("6.6.0", "5.19.0"))).toHaveLength(2);
  });

  it("fail when only one plugin differs", () => {
    expect(misaligned(lock("5.19.0", "5.19.0", "6.6.0"))).toEqual([
      "tauri-plugin-single-instance uses zbus 6.6.0 but the app uses 5.19.0: " +
        "move zbus in src-tauri/Cargo.toml to Tauri's version",
    ]);
  });

  it("fail when no Tauri crate uses the crate any more", () => {
    const alone = lock("5.19.0", "5.19.0").replace(/,\n "zbus",\n\]/g, ",\n]");
    // Put the app's own dependency back: only the plugins dropped it.
    const app = alone.replace(
      'name = "desktop"\nversion = "0.0.0"\ndependencies = [\n "serde",\n]',
      'name = "desktop"\nversion = "0.0.0"\ndependencies = [\n "serde",\n "zbus",\n]',
    );
    expect(misaligned(app)).toEqual([
      "none of tauri-plugin-notification, notify-rust, tauri-plugin-single-instance " +
        "depends on zbus any more: check which Tauri crate brings it in and update ALIGNED",
    ]);
  });

  it("fail when the app no longer uses the crate", () => {
    const gone = lock("5.19.0", "5.19.0").replace(
      'name = "desktop"\nversion = "0.0.0"\ndependencies = [\n "serde",\n "zbus",\n]',
      'name = "desktop"\nversion = "0.0.0"\ndependencies = [\n "serde",\n]',
    );
    expect(misaligned(gone)).toEqual(["desktop no longer depends on zbus: remove it from ALIGNED"]);
  });

  // Remove this test together with the ignore (docs/ROADMAP.md, "Issues filed
  // upstream").
  it("ignore zbus's advisory only while zbus is the version without a fix", () => {
    const ignored = read("deny.toml").includes("RUSTSEC-2026-0724");
    const zbus = dependencyVersion(lockPackages(read("Cargo.lock")), APP_CRATE, "zbus");
    expect(
      ignored && zbus !== "5.19.0",
      `zbus moved to ${zbus}: if it has the fix, remove RUSTSEC-2026-0724 from deny.toml`,
    ).toBe(false);
  });

  it("are the ones Dependabot leaves at their major version", () => {
    const config = read(".github/dependabot.yml");
    expect(config).toMatch(
      /- dependency-name: zbus\n\s+update-types: \["version-update:semver-major"\]/,
    );
  });
});
