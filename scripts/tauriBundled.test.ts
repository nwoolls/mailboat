import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { noticesText, PACKAGE_KINDS } from "./notices";
import { bundledComponents } from "./sbom";
import { bundledNotices, GSTREAMER_PLUGIN, gstreamerArch, TAURI_CLI } from "./tauriBundled";

const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

describe("what Tauri's bundler adds to the Linux packages", () => {
  it("was read from the Tauri CLI the build uses, as the AppImage tools were", () => {
    // A newer CLI may bundle another plugin or pin other digests: this fails
    // until tauriBundled.ts (and scripts/appimage-tools.sh) are checked again.
    const lock = /"@tauri-apps\/cli": \["@tauri-apps\/cli@([^"]+)"/.exec(read("bun.lock"))?.[1];
    expect(lock).toBe(TAURI_CLI);
    expect(read("scripts/appimage-tools.sh")).toContain(`if [ "$cli" != "${TAURI_CLI}" ]; then`);
  });

  it("is only on Linux, for each processor", () => {
    expect(gstreamerArch("x86_64-unknown-linux-gnu")).toBe("x86_64");
    expect(gstreamerArch("aarch64-unknown-linux-gnu")).toBe("aarch64");
    for (const target of [
      "universal-apple-darwin",
      "aarch64-apple-darwin",
      "x86_64-pc-windows-msvc",
      "aarch64-pc-windows-msvc",
    ]) {
      expect(gstreamerArch(target), target).toBeUndefined();
      expect(bundledComponents(target), target).toEqual([]);
      expect(bundledNotices(target), target).toEqual([]);
    }
  });

  it("lists the GStreamer plugin in the bill with its license and the digest Tauri pins", () => {
    const [plugin, ...rest] = bundledComponents("aarch64-unknown-linux-gnu");
    expect(rest).toEqual([]);
    expect(plugin).toMatchObject({
      name: "gst-plugin-tauri",
      version: "0.0.2",
      purl: "pkg:github/tauri-apps/tauri-gstreamer-plugin@gst-plugin-tauri-v0.0.2?file=libgsttauriasset-aarch64.so",
      scope: "required",
      licenses: [{ expression: "MIT OR Apache-2.0" }],
      hashes: [{ alg: "SHA-256", content: GSTREAMER_PLUGIN.sha256.aarch64 }],
    });
    expect(bundledComponents("x86_64-unknown-linux-gnu")[0]?.hashes).toEqual([
      { alg: "SHA-256", content: GSTREAMER_PLUGIN.sha256.x86_64 },
    ]);
    for (const digest of Object.values(GSTREAMER_PLUGIN.sha256)) {
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("gives the notices the plugin with its own MIT license, copyright line included", () => {
    const [plugin, ...rest] = bundledNotices("x86_64-unknown-linux-gnu");
    expect(rest).toEqual([]);
    expect(plugin).toMatchObject({
      kind: "Prebuilt library",
      name: "gst-plugin-tauri",
      version: "0.0.2",
      license: "MIT OR Apache-2.0",
      repository: "https://github.com/tauri-apps/tauri-gstreamer-plugin",
    });
    const { text, missing } = noticesText({
      app: "App",
      version: "0.0.0",
      target: "x86_64-unknown-linux-gnu",
      packages: [plugin!],
      standard: {},
    });
    expect(missing).toEqual([]);
    expect(text).toContain("gst-plugin-tauri 0.0.2 (Prebuilt library), license: MIT OR Apache-2.0");
    expect(text).toContain("Copyright (c) 2017 - Present Tauri Apps Contributors");
    expect(text).not.toContain("<copyright holders>");
  });

  it("writes only kinds the app's reader knows, or the whole list fails to open", () => {
    // The reader rejects every package line with a kind it doesn't name,
    // and then shows no list at all (it did, on Linux, 2026-12-13).
    const reader = read("crates/core/src/notices.rs");
    for (const kind of PACKAGE_KINDS) expect(reader, kind).toContain(`"${kind}" => PackageKind::`);
  });
});
