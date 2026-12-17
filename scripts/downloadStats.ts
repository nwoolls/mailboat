// The logic behind `bun run downloads` (scripts/download-stats.ts): sorting a
// release's files into what their download counts mean, the differences
// between snapshots taken over time, and the local HTML report.
//
// GitHub keeps only a running total per release file, so history comes from
// snapshots the owner takes (daily, by launchd) and keeps outside the
// repository. Three kinds of file matter:
//
// - `latest.json`: every update check fetches it (the website redirects to the
//   newest release's copy, and the Beta channel's to the `updates-beta`
//   release's). The app checks shortly after launch and then about daily, so
//   checks per day is close to the number of copies in use each day.
// - Installers by their version-free names: the website's download buttons.
//   The versioned disk image is an install from the release page.
// - Update payloads: the Mac app's tarball and the versioned Windows
//   installers and Linux packages (AppImage, .deb, .rpm), which the updater
//   downloads (a person can also pick a versioned one from the release page;
//   it counts here).
//
// Everything else (signatures, bills of materials, checksums, the `latest.json`
// of a test version, which only the release workflow reads) is left out.
//
// Each installer and payload also says which system and processor it is for.
// The Mac app has been one universal build since 0.5.0 (before then, Apple
// silicon only), so a Mac download doesn't say which kind of Mac it went to.
// Update checks can't be split that way: every copy reads the same
// `latest.json`.

/** The Beta channel's release, which only holds the channel's `latest.json`. */
export const BETA_CHANNEL_TAG = "updates-beta";

export type Asset = { id: number; name: string; count: number; createdAt: string };
export type Release = { tag: string; prerelease: boolean; publishedAt: string; assets: Asset[] };
/** `latest`: the tag GitHub called latest then (older snapshots don't have it). */
export type Snapshot = { at: string; latest?: string; releases: Release[] };

export type Kind = "install" | "update" | "check";
export type Os = "macOS" | "Windows" | "Linux";
export type Arch = "x64" | "Arm" | "Universal";
export const KINDS: readonly Kind[] = ["install", "update", "check"];
export const OSES: readonly Os[] = ["macOS", "Windows", "Linux"];
export const ARCHES: readonly Arch[] = ["x64", "Arm", "Universal"];

export type Classified = {
  kind: Kind;
  os: Os | null;
  arch: Arch | null;
  channel?: "stable" | "beta";
};

/** The Linux and Windows files: how the name ends, and what it is for. */
const PACKAGES: readonly (readonly [ending: string, os: Os, arch: Arch])[] = [
  ["_x64-setup.exe", "Windows", "x64"],
  ["_arm64-setup.exe", "Windows", "Arm"],
  ["_amd64.AppImage", "Linux", "x64"],
  ["_aarch64.AppImage", "Linux", "Arm"],
  ["_amd64.deb", "Linux", "x64"],
  ["_arm64.deb", "Linux", "Arm"],
  ["x86_64.rpm", "Linux", "x64"],
  ["aarch64.rpm", "Linux", "Arm"],
];

/**
 * What a release file's download count means, or null when it doesn't count.
 * The release's other files tell a universal Mac app from an Apple silicon
 * one (it is universal when the release has a universal disk image).
 */
export function classify(
  name: string,
  release: Pick<Release, "tag" | "prerelease"> & { assets?: Pick<Asset, "name">[] },
): Classified | null {
  if (name === "latest.json") {
    const check = { kind: "check", os: null, arch: null } as const;
    if (release.tag === BETA_CHANNEL_TAG) return { ...check, channel: "beta" };
    return release.prerelease ? null : { ...check, channel: "stable" };
  }
  if (release.tag === BETA_CHANNEL_TAG) return null;
  if (name.endsWith(".app.tar.gz") || name.endsWith(".dmg")) {
    const universal =
      name.endsWith("_universal.dmg") ||
      (release.assets ?? []).some((a) => a.name.endsWith("_universal.dmg"));
    const kind = name.endsWith(".dmg") ? "install" : "update";
    return { kind, os: "macOS", arch: universal ? "Universal" : "Arm" };
  }
  const match = PACKAGES.find(([ending]) => name.endsWith(ending));
  if (!match) return null;
  // The versioned name (`App_1.2.0_x64-setup.exe`, `App-1.2.0-1.x86_64.rpm`)
  // is the one the update manifest points at.
  const version = release.tag.replace(/^v/, "");
  const versioned = name.includes(`_${version}_`) || name.includes(`-${version}-`);
  return { kind: versioned ? "update" : "install", os: match[1], arch: match[2] };
}

/** How the report splits downloads: not at all, by system, by processor, or both. */
export type Split = "none" | "os" | "arch" | "both";
export const SPLITS: readonly Split[] = ["none", "os", "arch", "both"];

/** The group a download falls in for a split, in the order the report shows them. */
export function groupOf(c: Pick<Classified, "os" | "arch">, split: Split): string | null {
  if (split === "none" || !c.os || !c.arch) return null;
  if (split === "os") return c.os;
  if (split === "arch") return c.arch;
  return `${c.os} · ${c.arch}`;
}

/** Every group a split can have, in order. */
export function groupsFor(split: Split): string[] {
  if (split === "none") return [];
  if (split === "os") return [...OSES];
  if (split === "arch") return [...ARCHES];
  return OSES.flatMap((os) => ARCHES.map((arch) => `${os} · ${arch}`));
}

/** GitHub's release list (`GET /repos/{repo}/releases`), reduced to what a snapshot keeps. */
export function fromGitHub(releases: unknown[]): Release[] {
  return releases
    .map((r) => r as Record<string, unknown>)
    .filter((r) => !r.draft)
    .map((r) => ({
      tag: String(r.tag_name),
      prerelease: Boolean(r.prerelease),
      publishedAt: String(r.published_at ?? r.created_at),
      assets: ((r.assets as Record<string, unknown>[] | undefined) ?? []).map((a) => ({
        id: Number(a.id),
        name: String(a.name),
        count: Number(a.download_count),
        createdAt: String(a.created_at),
      })),
    }));
}

/** Snapshots from the JSON-lines file, oldest first; a broken line is skipped. */
export function parseSnapshots(text: string): Snapshot[] {
  const out: Snapshot[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const s = JSON.parse(line) as Snapshot;
      if (typeof s.at === "string" && Array.isArray(s.releases)) out.push(s);
    } catch {
      // A line cut short by a crash; the rest still count.
    }
  }
  return out.toSorted((a, b) => a.at.localeCompare(b.at));
}

export type Counts = Record<Kind, number>;
const zero = (): Counts => ({ install: 0, update: 0, check: 0 });

export type ReleaseTotals = { tag: string; prerelease: boolean; publishedAt: string } & Counts;

/** Whether a release is a test version (not the Beta channel's own release). */
export const isTestVersion = (r: Pick<Release, "tag" | "prerelease">) =>
  r.prerelease && r.tag !== BETA_CHANNEL_TAG;

/**
 * Running totals in one snapshot: per release (newest first) and per group
 * of the split (only groups with downloads, in order); without `betas`,
 * test versions are left out.
 */
export function totals(snapshot: Snapshot, betas = true, split: Split = "none") {
  const releases: ReleaseTotals[] = [];
  const groups = new Map<string, Counts>(groupsFor(split).map((g) => [g, zero()]));
  const all = zero();
  for (const release of snapshot.releases) {
    if (release.tag === BETA_CHANNEL_TAG || (!betas && isTestVersion(release))) continue;
    const row: ReleaseTotals = {
      tag: release.tag,
      prerelease: release.prerelease,
      publishedAt: release.publishedAt,
      ...zero(),
    };
    for (const asset of release.assets) {
      const c = classify(asset.name, release);
      if (!c) continue;
      row[c.kind] += asset.count;
      all[c.kind] += asset.count;
      const group = groupOf(c, split);
      if (group) groups.get(group)![c.kind] += asset.count;
    }
    releases.push(row);
  }
  for (const [g, c] of groups) if (!c.install && !c.update) groups.delete(g);
  return {
    releases: releases.toSorted((a, b) => b.publishedAt.localeCompare(a.publishedAt)),
    groups,
    all,
  };
}

const DAY = 24 * 60 * 60 * 1000;
const days = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;

export type Rate = { channel: "stable" | "beta"; tag: string; perDay: number; since: string };

/**
 * Update checks per day from one snapshot alone: the current `latest.json` of
 * each channel, over the time since it was put up (it is replaced on every
 * release, so its count starts from zero then). Less than an hour of data
 * gives no rate.
 */
export function checkRates(snapshot: Snapshot): Rate[] {
  // The website's address follows GitHub's "latest"; without it, the newest stable release.
  const stable =
    snapshot.releases.find((r) => r.tag === snapshot.latest) ??
    snapshot.releases
      .filter((r) => !r.prerelease && r.tag !== BETA_CHANNEL_TAG)
      .toSorted((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];
  const beta = snapshot.releases.find((r) => r.tag === BETA_CHANNEL_TAG);
  const rates: Rate[] = [];
  for (const [channel, release] of [
    ["stable", stable],
    ["beta", beta],
  ] as const) {
    const asset = release?.assets.find((a) => a.name === "latest.json");
    if (!release || !asset) continue;
    const span = days(asset.createdAt, snapshot.at);
    if (span < 1 / 24) continue;
    rates.push({ channel, tag: release.tag, perDay: asset.count / span, since: asset.createdAt });
  }
  return rates;
}

/** The last snapshot of each local day, so extra manual snapshots don't skew the rates. */
export function lastPerDay(
  snapshots: Snapshot[],
  dayOf: (iso: string) => string = localDay,
): Snapshot[] {
  const byDay = new Map<string, Snapshot>();
  for (const s of snapshots) byDay.set(dayOf(s.at), s);
  return [...byDay.values()].toSorted((a, b) => a.at.localeCompare(b.at));
}

const pad = (n: number) => String(n).padStart(2, "0");

export function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** `groups`: the same per-day rates for each group of the split (none without one). */
export type Point = { at: string; days: number; groups?: Record<string, Counts> } & Counts;

/**
 * What happened between each pair of snapshots: downloads added per kind,
 * per day (a gap of several days is spread evenly). A file new since the
 * earlier snapshot counts in full, so a release's first downloads, or a
 * replaced `latest.json`, aren't lost; a total that went down (a file
 * deleted and put back) counts as zero. Without `betas`, test versions'
 * downloads are left out (the Beta channel's update checks still count).
 * With a split, each point also carries every group's downloads.
 */
export function series(snapshots: Snapshot[], betas = true, split: Split = "none"): Point[] {
  const points: Point[] = [];
  for (let i = 1; i < snapshots.length; i++) {
    const prev = snapshots[i - 1]!;
    const cur = snapshots[i]!;
    const span = days(prev.at, cur.at);
    if (span <= 0) continue;
    const before = new Map<number, number>();
    for (const r of prev.releases) for (const a of r.assets) before.set(a.id, a.count);
    const added = zero();
    const groups = new Map<string, Counts>(groupsFor(split).map((g) => [g, zero()]));
    for (const release of cur.releases) {
      if (!betas && isTestVersion(release)) continue;
      for (const asset of release.assets) {
        const c = classify(asset.name, release);
        if (!c) continue;
        const was = before.get(asset.id);
        if (was === undefined && asset.createdAt < prev.at) continue; // no baseline for it
        const n = Math.max(0, asset.count - (was ?? 0));
        added[c.kind] += n;
        const group = groupOf(c, split);
        if (group) groups.get(group)![c.kind] += n;
      }
    }
    const perDay = (c: Counts): Counts => ({
      install: c.install / span,
      update: c.update / span,
      check: c.check / span,
    });
    points.push({
      at: cur.at,
      days: span,
      ...perDay(added),
      ...(split === "none"
        ? {}
        : { groups: Object.fromEntries([...groups].map(([g, c]) => [g, perDay(c)])) }),
    });
  }
  return points;
}

/**
 * The average of a kind's per-day rate over the last `window` days of
 * points. A point covers the days before it, so one that starts before the
 * window counts only for the part inside it. Points covering less than
 * `minDays` in all give no average: over a few hours a count can sit still
 * (GitHub's counts also lag), and a daily rate from that reads as zero.
 */
export function recentAverage(points: Point[], kind: Kind, window = 7, minDays = 1): number | null {
  if (!points.length) return null;
  const end = Date.parse(points.at(-1)!.at);
  let sum = 0;
  let span = 0;
  for (const p of points.toReversed()) {
    const ago = (end - Date.parse(p.at)) / DAY;
    if (ago >= window) break;
    const inside = Math.min(p.days, window - ago);
    sum += p[kind] * inside;
    span += inside;
  }
  return span >= minDays ? sum / span : null;
}

const xmlEscape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!,
  );

const str = (s: string) => `<string>${xmlEscape(s)}</string>`;

/**
 * The Bun the daily job runs: the one found on PATH (Homebrew's
 * `/opt/homebrew/bin/bun`, a link that follows upgrades) rather than the
 * running one's resolved path, which names a versioned folder that an upgrade
 * deletes. Without one on PATH, the running one.
 */
export function bunForJob(running: string, onPath: string | null | undefined): string {
  return onPath || running;
}

/** The launchd job that takes the daily snapshot: at 9:00, or on wake if the Mac slept through it. */
export function plistXml(job: {
  label: string;
  program: string[];
  env: Record<string, string>;
  log: string;
}): string {
  const env = Object.entries(job.env)
    .map(([k, v]) => `<key>${xmlEscape(k)}</key>${str(v)}`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${str(job.label)}
  <key>ProgramArguments</key><array>${job.program.map(str).join("")}</array>
  <key>EnvironmentVariables</key><dict>${env}</dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key>${str(job.log)}
  <key>StandardErrorPath</key>${str(job.log)}
</dict></plist>
`;
}
