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
// Not every download is a person: `withoutBots` takes out what can be told
// apart (see there), and the report is made from what is left.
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
/** The version each package manager offers, and winget's open pull request, when they could be read. */
export type Packages = {
  homebrew?: string;
  winget?: string;
  wingetPull?: { title: string; url: string };
};
/** `latest`: the tag GitHub called latest then. Older snapshots lack it, and `packages`. */
export type Snapshot = {
  at: string;
  latest?: string;
  packages?: Packages;
  releases: Release[];
};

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
  const versioned = isVersioned(name, release.tag);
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

/** Whether a file's name has its release's version in it, as the updater's and winget's do. */
const isVersioned = (name: string, tag: string) => {
  const version = tag.replace(/^v/, "");
  return name.includes(`_${version}_`) || name.includes(`-${version}-`);
};

const newest = (releases: Release[]) =>
  releases.toSorted((a, b) => b.publishedAt.localeCompare(a.publishedAt))[0];

/** The releases the updater could have offered at some time between two snapshots. */
function offered(prev: Snapshot, cur: Snapshot): Set<string> {
  const tags = new Set<string>();
  for (const s of [prev, cur]) {
    const all = s.releases.filter((r) => r.tag !== BETA_CHANNEL_TAG);
    const stable = s.latest ?? newest(all.filter((r) => !r.prerelease))?.tag;
    if (stable) tags.add(stable);
    // The Beta channel offers the newest release of either kind.
    const beta = newest(all)?.tag;
    if (beta) tags.add(beta);
  }
  for (const r of cur.releases) if (r.publishedAt > prev.at) tags.add(r.tag);
  return tags;
}

/** Downloads taken out of the counts: copies of whole releases, and old or winget installers. */
export type LeftOut = { crawled: number; notUpdates: number };

/**
 * The same snapshots with the downloads that weren't a person or an update
 * taken out of each file's count, as far as the counts can tell:
 *
 * - Something downloads whole releases, signatures and bills of materials
 *   included. Nobody else wants those, so a release's typical count for them
 *   is how often that happened, and it comes off each file it covers (the
 *   ones with a version in their name or a signature).
 * - The updater only offers the newest release of a channel, so a download of
 *   an older release's update file is something else: winget, which names the
 *   versioned Windows installers, a mirror or a scanner. While winget offers
 *   the current version, its downloads and the updater's are the same file,
 *   and all of them are left out.
 *
 * Downloads from before the first snapshot can't be dated, so only the first
 * rule applies to them. Bots that fetch the website's installers look like
 * people and stay in.
 */
export function withoutBots(snapshots: Snapshot[]): { snapshots: Snapshot[]; leftOut: LeftOut } {
  const notUpdates = new Map<number, number>();
  let leftOut: LeftOut = { crawled: 0, notUpdates: 0 };
  const cleaned = snapshots.map((cur, i) => {
    const prev = snapshots[i - 1];
    const before = new Map(prev?.releases.flatMap((r) => r.assets.map((a) => [a.id, a.count])));
    const current = prev ? offered(prev, cur) : new Set<string>();
    leftOut = { crawled: 0, notUpdates: 0 };
    const releases = cur.releases.map((release) => {
      const names = new Set(release.assets.map((a) => a.name));
      const side = release.assets
        .filter((a) => a.name.endsWith(".sig") || a.name.endsWith(".cdx.json"))
        .map((a) => a.count)
        .toSorted((a, b) => a - b);
      const crawls = side[Math.floor(side.length / 2)] ?? 0;
      const version = release.tag.replace(/^v/, "");
      const onWinget = [prev, cur].some((s) => s?.packages?.winget === version);
      const assets = release.assets.map((asset) => {
        const c = classify(asset.name, release);
        if (!c || c.kind === "check") return asset;
        if (prev && c.kind === "update") {
          const was = before.get(asset.id);
          const added =
            was === undefined && asset.createdAt < prev.at
              ? 0 // no baseline for it
              : Math.max(0, asset.count - (was ?? 0));
          if (!current.has(release.tag) || (onWinget && c.os === "Windows"))
            notUpdates.set(asset.id, (notUpdates.get(asset.id) ?? 0) + added);
        }
        const covered = isVersioned(asset.name, release.tag) || names.has(`${asset.name}.sig`);
        const crawled = covered ? Math.min(crawls, asset.count) : 0;
        const other = Math.min(notUpdates.get(asset.id) ?? 0, asset.count - crawled);
        leftOut.crawled += crawled;
        leftOut.notUpdates += other;
        return { ...asset, count: asset.count - crawled - other };
      });
      return { ...release, assets };
    });
    return { ...cur, releases };
  });
  return { snapshots: cleaned, leftOut };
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
 * Points joined until each covers about a day, so a few busy hours between
 * two snapshots aren't scaled up to a whole day's rate. The daily job can run
 * a little early or late, so 20 hours is enough. A shorter stretch at the end
 * is left out until the next snapshot completes it.
 */
export function wholeDays(points: Point[], minDays = 20 / 24): Point[] {
  const out: Point[] = [];
  let open: Point | null = null;
  for (const p of points) {
    open = open ? join(open, p) : p;
    if (open.days < minDays) continue;
    out.push(open);
    open = null;
  }
  return out;
}

/** Two neighboring points as one: the average of their rates, weighted by time. */
function join(a: Point, b: Point): Point {
  const span = a.days + b.days;
  const mix = (x: Counts, y: Counts): Counts => ({
    install: (x.install * a.days + y.install * b.days) / span,
    update: (x.update * a.days + y.update * b.days) / span,
    check: (x.check * a.days + y.check * b.days) / span,
  });
  const groups =
    a.groups && b.groups
      ? {
          groups: Object.fromEntries(
            Object.entries(b.groups).map(([g, c]) => [g, mix(a.groups![g] ?? zero(), c)]),
          ),
        }
      : {};
  return { at: b.at, days: span, ...mix(a, b), ...groups };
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
