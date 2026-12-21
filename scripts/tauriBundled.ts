// Files Tauri's bundler puts in the app's Linux packages that no lockfile
// lists, so the bills of materials (`sbom.ts`) and the third-party notices
// (`make-notices.ts`) add them for Linux targets.
//
// Tauri CLI 2.13.1 puts its GStreamer plugin, which plays `<audio>` and
// `<video>` over `asset://`, in every `.deb` and `.rpm` (the AppImage takes
// it only with the media framework, which the app doesn't bundle). Since
// 2.13.1 the bundler carries the plugin inside itself
// (crates/tauri-bundler/src/bundle/linux/gst-plugin/) instead of downloading
// it; the files are the plugin's release, with the SHA-256 digests 2.13.0
// pinned for its download.
// The app never loads it: Tauri's runtime points GStreamer at it only when
// the asset protocol is on, which the app doesn't use (docs/ARCHITECTURE.md,
// 2026-12-07). The crates the plugin links in are its own, not listed here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NoticePackage } from "./notices";

/** The Tauri CLI these were read from; a test fails when `bun.lock` moves on. */
export const TAURI_CLI = "2.13.1";

export const GSTREAMER_PLUGIN = {
  name: "gst-plugin-tauri",
  version: "0.0.2",
  release: "gst-plugin-tauri-v0.0.2",
  license: "MIT OR Apache-2.0",
  repository: "https://github.com/tauri-apps/tauri-gstreamer-plugin",
  authors: ["Tauri Programme within The Commons Conservancy"],
  /** The digests of the files Tauri CLI 2.13.1 embeds, per processor. */
  sha256: {
    x86_64: "7e94585bd146e20022df4fee574f10967840bae9ded3b5099a13b182cdb0d2f8",
    aarch64: "7b80b57e5bcb8b806fd620ca879d52ccdd9a4d65a196918ad9b0ea8feffb8e5a",
  },
} as const;

/** The plugin's processor for a Linux target, or none for another system. */
export function gstreamerArch(target: string): "x86_64" | "aarch64" | undefined {
  if (!target.endsWith("-unknown-linux-gnu")) return undefined;
  if (target.startsWith("x86_64-")) return "x86_64";
  if (target.startsWith("aarch64-")) return "aarch64";
  return undefined;
}

/**
 * The plugin as the notices list it, for a Linux target; none elsewhere.
 * Its license file is the one in its tagged release
 * (`bundled-licenses/gst-plugin-tauri/LICENSE-MIT`, copied from
 * gst-plugin-tauri-v0.0.2), so its own copyright line goes into the
 * notices. The notices are shared by the three packages, so the AppImage's
 * notices list it too; the bill of materials says where it ships.
 */
export function bundledNotices(target: string): NoticePackage[] {
  if (!gstreamerArch(target)) return [];
  const p = GSTREAMER_PLUGIN;
  const mit = readFileSync(
    join(import.meta.dirname, "bundled-licenses/gst-plugin-tauri/LICENSE-MIT"),
    "utf8",
  );
  return [
    {
      kind: "Prebuilt library",
      name: p.name,
      version: p.version,
      license: p.license,
      repository: p.repository,
      authors: [...p.authors],
      files: [{ name: "LICENSE-MIT", text: mit }],
    },
  ];
}
