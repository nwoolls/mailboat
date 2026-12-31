import { describe, expect, it } from "vitest";
import { endLabels, niceTicks, packagesLine, renderReport, spark } from "./downloadReport";
import {
  BETA_CHANNEL_TAG,
  bunForJob,
  checkRates,
  classify,
  fromGitHub,
  parseSnapshots,
  plistXml,
  recentAverage,
  series,
  type Snapshot,
  type Split,
  SPLITS,
  totals,
  wholeDays,
  withoutBots,
} from "./downloadStats";
import { caskVersion, newestVersion, openPull, packageSummary } from "./packageStatus";

const stable = { tag: "v1.2.0", prerelease: false };
const beta = { tag: "v1.3.0-beta.1", prerelease: true };

describe("what a release file's count means", () => {
  it("counts latest.json as update checks on stable releases and the Beta channel only", () => {
    expect(classify("latest.json", stable)).toEqual({
      kind: "check",
      os: null,
      arch: null,
      channel: "stable",
    });
    expect(classify("latest.json", { tag: BETA_CHANNEL_TAG, prerelease: true })).toEqual({
      kind: "check",
      os: null,
      arch: null,
      channel: "beta",
    });
    // Only the release workflow reads a test version's own copy.
    expect(classify("latest.json", beta)).toBeNull();
  });

  it("tells the website's installers from the updater's files, with system and processor", () => {
    const universal = { ...stable, assets: [{ name: "App_1.2.0_universal.dmg" }] };
    const cases: [string, typeof stable, string, string, string][] = [
      ["App_universal.dmg", stable, "install", "macOS", "Universal"],
      ["App_aarch64.dmg", universal, "install", "macOS", "Universal"],
      ["App_1.2.0_universal.dmg", stable, "install", "macOS", "Universal"],
      ["App.app.tar.gz", universal, "update", "macOS", "Universal"],
      // Before the universal build, the Mac app was for Apple silicon only.
      ["App_aarch64.dmg", stable, "install", "macOS", "Arm"],
      ["App.app.tar.gz", stable, "update", "macOS", "Arm"],
      ["App_x64-setup.exe", stable, "install", "Windows", "x64"],
      ["App_arm64-setup.exe", stable, "install", "Windows", "Arm"],
      ["App_1.2.0_x64-setup.exe", stable, "update", "Windows", "x64"],
      ["App_1.3.0-beta.1_arm64-setup.exe", beta, "update", "Windows", "Arm"],
      ["App_amd64.AppImage", stable, "install", "Linux", "x64"],
      ["App_1.2.0_aarch64.AppImage", stable, "update", "Linux", "Arm"],
      ["App_amd64.deb", stable, "install", "Linux", "x64"],
      ["App_1.2.0_arm64.deb", stable, "update", "Linux", "Arm"],
      ["App-x86_64.rpm", stable, "install", "Linux", "x64"],
      ["App-1.2.0-1.aarch64.rpm", stable, "update", "Linux", "Arm"],
      ["App-1.3.0-beta.1-1.x86_64.rpm", beta, "update", "Linux", "x64"],
    ];
    for (const [name, release, kind, os, arch] of cases)
      expect([name, classify(name, release)]).toEqual([name, { kind, os, arch }]);
  });

  it("leaves out signatures, bills of materials and checksums", () => {
    for (const name of [
      "App.app.tar.gz.sig",
      "App_1.2.0_x64-setup.exe.sig",
      "App_1.2.0_x64.cdx.json",
      "App_1.2.0.intoto.jsonl",
      "App_1.2.0.sigstore.json",
      "SHA256SUMS",
    ])
      expect(classify(name, stable)).toBeNull();
  });
});

const asset = (id: number, name: string, count: number, createdAt = "2026-01-01T00:00:00Z") => ({
  id,
  name,
  count,
  createdAt,
});

function snap(
  at: string,
  counts: { checks: number; dmg: number; tar: number; betaChecks?: number },
): Snapshot {
  return {
    at,
    releases: [
      {
        tag: "v1.2.0",
        prerelease: false,
        publishedAt: "2026-01-01T00:00:00Z",
        assets: [
          asset(1, "latest.json", counts.checks),
          asset(2, "App_universal.dmg", counts.dmg),
          asset(3, "App.app.tar.gz", counts.tar),
          asset(4, "App.app.tar.gz.sig", 999),
        ],
      },
      {
        tag: "v1.1.0",
        prerelease: false,
        publishedAt: "2025-12-01T00:00:00Z",
        assets: [asset(5, "latest.json", 50, "2025-12-01T00:00:00Z")],
      },
      {
        tag: BETA_CHANNEL_TAG,
        prerelease: true,
        publishedAt: "2025-11-01T00:00:00Z",
        assets: [asset(6, "latest.json", counts.betaChecks ?? 0, "2026-01-01T00:00:00Z")],
      },
    ],
  };
}

function withTestVersion(at: string, dmg: number, betaChecks: number): Snapshot {
  const s = snap(at, { checks: 10, dmg: 1, tar: 0, betaChecks });
  s.releases.push({
    tag: "v1.3.0-beta.1",
    prerelease: true,
    publishedAt: "2026-01-02T00:00:00Z",
    assets: [asset(8, "App_universal.dmg", dmg), asset(9, "App.app.tar.gz", 4)],
  });
  return s;
}

describe("totals", () => {
  it("adds up each kind per release and per platform, newest release first", () => {
    const t = totals(snap("2026-01-05T00:00:00Z", { checks: 40, dmg: 7, tar: 3 }));
    expect(t.releases.map((r) => r.tag)).toEqual(["v1.2.0", "v1.1.0"]);
    expect(t.releases[0]).toMatchObject({ install: 7, update: 3, check: 40 });
    expect(t.all).toEqual({ install: 7, update: 3, check: 90 });
    expect(t.groups.size).toBe(0);
  });

  it("splits downloads by system, processor or both, leaving out groups with none", () => {
    const s = snap("2026-01-05T00:00:00Z", { checks: 40, dmg: 7, tar: 3 });
    s.releases[0]!.assets.push(asset(10, "App_x64-setup.exe", 2), asset(11, "App_arm64.deb", 1));
    const groups = (split: Split) => Object.fromEntries(totals(s, true, split).groups);
    const c = (install: number, update: number) => ({ install, update, check: 0 });
    expect(groups("os")).toEqual({ macOS: c(7, 3), Windows: c(2, 0), Linux: c(1, 0) });
    expect(groups("arch")).toEqual({ x64: c(2, 0), Arm: c(1, 0), Universal: c(7, 3) });
    expect(Object.keys(groups("both"))).toEqual([
      "macOS · Universal",
      "Windows · x64",
      "Linux · Arm",
    ]);
  });
});

describe("leaving test versions out", () => {
  it("drops their downloads from the totals", () => {
    const s = withTestVersion("2026-01-05T00:00:00Z", 3, 0);
    expect(totals(s).all).toMatchObject({ install: 4, update: 4 });
    expect(totals(s, false).all).toMatchObject({ install: 1, update: 0 });
    expect(totals(s, false).releases.map((r) => r.tag)).toEqual(["v1.2.0", "v1.1.0"]);
  });

  it("drops their downloads from the history but keeps the Beta channel's checks", () => {
    const points = series(
      [
        withTestVersion("2026-01-03T00:00:00Z", 3, 1),
        withTestVersion("2026-01-04T00:00:00Z", 8, 6),
      ],
      false,
    );
    expect(points[0]).toMatchObject({ install: 0, check: 5 });
  });
});

describe("update checks a day from one snapshot", () => {
  it("divides each channel's current latest.json by the time since it went up", () => {
    const rates = checkRates(
      snap("2026-01-05T00:00:00Z", { checks: 40, dmg: 0, tar: 0, betaChecks: 8 }),
    );
    expect(rates).toEqual([
      { channel: "stable", tag: "v1.2.0", perDay: 10, since: "2026-01-01T00:00:00Z" },
      { channel: "beta", tag: BETA_CHANNEL_TAG, perDay: 2, since: "2026-01-01T00:00:00Z" },
    ]);
  });

  it("follows the release GitHub calls latest when the snapshot has it", () => {
    const s = snap("2026-01-05T00:00:00Z", { checks: 40, dmg: 0, tar: 0 });
    s.latest = "v1.1.0";
    expect(checkRates(s)[0]).toMatchObject({ channel: "stable", tag: "v1.1.0" });
  });

  it("gives no rate for a file up less than an hour", () => {
    expect(checkRates(snap("2026-01-01T00:30:00Z", { checks: 5, dmg: 0, tar: 0 }))).toEqual([]);
  });
});

describe("history", () => {
  it("turns snapshot differences into a rate per day, spreading a gap over its days", () => {
    const points = series([
      snap("2026-01-02T00:00:00Z", { checks: 10, dmg: 1, tar: 0 }),
      snap("2026-01-03T00:00:00Z", { checks: 30, dmg: 4, tar: 1 }),
      snap("2026-01-05T00:00:00Z", { checks: 70, dmg: 4, tar: 5 }),
    ]);
    expect(points).toEqual([
      { at: "2026-01-03T00:00:00Z", days: 1, check: 20, install: 3, update: 1 },
      { at: "2026-01-05T00:00:00Z", days: 2, check: 20, install: 0, update: 2 },
    ]);
  });

  it("splits each day's downloads into the groups, and only with a split", () => {
    const days = [
      snap("2026-01-02T00:00:00Z", { checks: 10, dmg: 1, tar: 0 }),
      snap("2026-01-03T00:00:00Z", { checks: 30, dmg: 4, tar: 2 }),
    ];
    expect(series(days)[0]!.groups).toBeUndefined();
    expect(series(days, true, "os")[0]!.groups).toEqual({
      macOS: { install: 3, update: 2, check: 0 },
      Windows: { install: 0, update: 0, check: 0 },
      Linux: { install: 0, update: 0, check: 0 },
    });
  });

  it("splits each day's downloads so the groups add up to the day, under every split", () => {
    const at = (d: string, n: number) => {
      const x = snap(`${d}T00:00:00Z`, { checks: 0, dmg: n, tar: n });
      x.releases[0]!.assets.push(
        asset(20, "App_x64-setup.exe", 2 * n),
        asset(21, "App_1.2.0_arm64.deb", 3 * n),
      );
      return x;
    };
    for (const split of SPLITS.filter((s) => s !== "none")) {
      const [p] = series([at("2026-01-02", 1), at("2026-01-04", 5)], true, split);
      for (const k of ["install", "update"] as const) {
        const sum = Object.values(p!.groups!).reduce((n, c) => n + c[k], 0);
        expect([split, k, sum]).toEqual([split, k, p![k]]);
      }
    }
  });

  it("counts a file put up since the last snapshot in full, and a lower total as zero", () => {
    const before = snap("2026-01-02T00:00:00Z", { checks: 10, dmg: 5, tar: 0, betaChecks: 9 });
    const after = snap("2026-01-03T00:00:00Z", { checks: 12, dmg: 2, tar: 0 });
    // The Beta channel's latest.json was replaced (a new id, a lower count) after the first
    // snapshot; matched by name instead of id, its 6 would read as a drop from 9.
    after.releases[2]!.assets = [asset(7, "latest.json", 6, "2026-01-02T12:00:00Z")];
    expect(series([before, after])[0]).toMatchObject({ check: 2 + 6, install: 0 });
  });

  it("joins snapshots taken close together into whole days", () => {
    const at = (time: string, dmg: number) => snap(time, { checks: 0, dmg, tar: 0 });
    const first = at("2026-01-02T09:00:00Z", 0);
    // Taken by hand in the evening, then the daily one 11 hours later.
    const evening = at("2026-01-02T22:00:00Z", 2);
    const morning = at("2026-01-03T09:00:00Z", 8);
    const points = wholeDays(series([first, evening, morning], true, "os"));
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ at: morning.at });
    expect(points[0]!.days).toBeCloseTo(1);
    expect(points[0]!.install).toBeCloseTo(8);
    expect(points[0]!.groups!.macOS!.install).toBeCloseTo(8);
  });

  it("leaves out an unfinished day at the end", () => {
    const at = (time: string, dmg: number) => snap(time, { checks: 0, dmg, tar: 0 });
    const day = [at("2026-01-02T09:00:00Z", 0), at("2026-01-03T09:00:00Z", 4)];
    const later = [...day, at("2026-01-03T14:00:00Z", 9)];
    expect(wholeDays(series(later))).toEqual(wholeDays(series(day)));
  });

  it("gives no average until the history covers a day", () => {
    const p = (at: string, days: number, check: number) => ({
      at,
      days,
      check,
      install: 0,
      update: 0,
    });
    // Two snapshots a couple of hours apart, either side of midnight.
    expect(recentAverage([p("2026-01-11T00:15:00Z", 0.1, 0)], "check")).toBeNull();
    expect(
      recentAverage([p("2026-01-11T00:15:00Z", 0.1, 0), p("2026-01-12T00:15:00Z", 1, 20)], "check"),
    ).toBeCloseTo(20 / 1.1);
  });

  it("counts only the part of a long gap inside the week", () => {
    const p = (at: string, days: number, check: number) => ({
      at,
      days,
      check,
      install: 0,
      update: 0,
    });
    const points = [p("2026-01-10T00:00:00Z", 10, 100), p("2026-01-11T00:00:00Z", 1, 0)];
    expect(recentAverage(points, "check")).toBeCloseTo(600 / 7);
  });

  it("averages the last week, weighted by days", () => {
    const p = (at: string, days: number, check: number) => ({
      at,
      days,
      check,
      install: 0,
      update: 0,
    });
    const points = [
      p("2026-01-01T00:00:00Z", 1, 1000),
      p("2026-01-10T00:00:00Z", 3, 10),
      p("2026-01-11T00:00:00Z", 1, 30),
    ];
    expect(recentAverage(points, "check")).toBe(15);
    expect(recentAverage([], "check")).toBeNull();
  });

  it("reads the history file, skipping a line cut short", () => {
    const a = snap("2026-01-03T00:00:00Z", { checks: 1, dmg: 0, tar: 0 });
    const b = snap("2026-01-02T00:00:00Z", { checks: 1, dmg: 0, tar: 0 });
    const text = `${JSON.stringify(a)}\n{"at":"2026-01-04T0\n${JSON.stringify(b)}\n`;
    expect(parseSnapshots(text).map((s) => s.at)).toEqual([b.at, a.at]);
  });
});

describe("leaving out what wasn't a person or an update", () => {
  const exe = (v: string) => `App_${v}_x64-setup.exe`;
  /** 1.1.0 and the newer 1.2.0, with these counts for their versioned Windows installers. */
  const two = (at: string, old: number, current: number, winget?: string): Snapshot => ({
    at,
    latest: "v1.2.0",
    packages: { winget },
    releases: [
      {
        tag: "v1.2.0",
        prerelease: false,
        publishedAt: "2026-01-01T00:00:00Z",
        assets: [asset(1, exe("1.2.0"), current)],
      },
      {
        tag: "v1.1.0",
        prerelease: false,
        publishedAt: "2025-12-01T00:00:00Z",
        assets: [asset(2, exe("1.1.0"), old)],
      },
    ],
  });
  const updates = (snapshots: Snapshot[]) => totals(withoutBots(snapshots).snapshots.at(-1)!).all;

  it("takes a copy of the whole release off the files it covers", () => {
    const s = two("2026-01-05T00:00:00Z", 0, 5);
    s.releases[0]!.assets.push(
      asset(3, `${exe("1.2.0")}.sig`, 2),
      asset(4, "App_1.2.0_x64.cdx.json", 2),
      asset(5, "App_x64-setup.exe", 7),
      asset(6, "latest.json", 30),
    );
    const { snapshots, leftOut } = withoutBots([s]);
    // The website's installer and the update checks aren't part of such a copy.
    expect(totals(snapshots[0]!).all).toEqual({ install: 7, update: 3, check: 30 });
    expect(leftOut).toEqual({ crawled: 2, notUpdates: 0 });
  });

  it("counts an older release's file as an update only before the history starts", () => {
    const { snapshots, leftOut } = withoutBots([
      two("2026-01-05T00:00:00Z", 10, 1),
      two("2026-01-06T00:00:00Z", 52, 4),
    ]);
    expect(totals(snapshots[1]!).all.update).toBe(10 + 4);
    expect(leftOut.notUpdates).toBe(42);
    expect(series(snapshots)[0]!.update).toBe(3);
  });

  it("keeps updates to a release that was replaced between two snapshots", () => {
    const before = two("2025-12-20T00:00:00Z", 3, 0);
    before.latest = "v1.1.0";
    before.releases.shift();
    expect(updates([before, two("2026-01-02T00:00:00Z", 8, 2)]).update).toBe(10);
  });

  it("leaves out Windows downloads of the version winget offers, even the newest", () => {
    const days = (winget: string) => [
      two("2026-01-05T00:00:00Z", 0, 1, winget),
      two("2026-01-06T00:00:00Z", 0, 40, winget),
    ];
    expect(updates(days("1.2.0")).update).toBe(1);
    expect(updates(days("1.1.0")).update).toBe(40);
  });
});

describe("the package managers", () => {
  const pull = { title: "New version: o.App version 1.10.0", url: "https://example.com/1" };

  it("reads the cask's version, winget's newest and its open pull request", () => {
    const content = Buffer.from('cask "app" do\n  version "1.2.0"\n').toString("base64");
    expect(caskVersion({ content })).toBe("1.2.0");
    const dirs = ["1.9.0", "1.10.0", ".validation"].map((name) => ({ name, type: "dir" }));
    expect(newestVersion(dirs)).toBe("1.10.0");
    const item = (title: string, n: number) => ({
      title,
      html_url: `https://example.com/${n}`,
      created_at: `2026-01-0${n}T00:00:00Z`,
    });
    const items = [item(pull.title, 1), item("New version: other.Thing", 2)];
    expect(openPull({ items }, "o.App")).toEqual(pull);
    expect(openPull({ items: [] }, "o.App")).toBeUndefined();
  });

  it("says which one is behind the newest release", () => {
    const text = packageSummary({ homebrew: "1.10.0", winget: "1.9.0" }, "v1.10.0");
    expect(text).toContain("Homebrew  1.10.0\n");
    expect(text).toContain("winget    1.9.0 (behind: submit it with komac update)");
    expect(packageSummary({ winget: "1.9.0", wingetPull: pull }, "v1.10.0")).toContain(pull.url);
    const line = packagesLine({ winget: "1.9.0", wingetPull: pull }, "v1.10.0");
    expect(line).toContain("winget: 1.9.0, behind 1.10.0");
    expect(line).toContain("Homebrew: couldn&#39;t be read");
    expect(line).toContain(`href="${pull.url}"`);
    expect(packagesLine(undefined, "v1.10.0")).toBe("");
  });
});

describe("GitHub's release list", () => {
  it("keeps what a snapshot needs and drops drafts", () => {
    const releases = fromGitHub([
      {
        tag_name: "v1.2.0",
        prerelease: false,
        draft: false,
        published_at: "2026-01-01T00:00:00Z",
        assets: [
          {
            id: 1,
            name: "latest.json",
            download_count: 4,
            created_at: "2026-01-01T00:00:00Z",
            size: 9,
          },
        ],
      },
      { tag_name: "v1.3.0", prerelease: false, draft: true, published_at: null, assets: [] },
    ]);
    expect(releases).toEqual([
      {
        tag: "v1.2.0",
        prerelease: false,
        publishedAt: "2026-01-01T00:00:00Z",
        assets: [asset(1, "latest.json", 4)],
      },
    ]);
  });
});

describe("the daily job", () => {
  it("runs the Bun on PATH, which survives an upgrade, over the versioned one", () => {
    const running = "/opt/homebrew/Cellar/bun/1.4.3/bin/bun";
    expect(bunForJob(running, "/opt/homebrew/bin/bun")).toBe("/opt/homebrew/bin/bun");
    expect(bunForJob(running, null)).toBe(running);
  });

  it("escapes paths and passes the stats folder on", () => {
    const xml = plistXml({
      label: "app.download-stats",
      program: ["/bin/bun", "/src/a&b/<x>.ts", "snapshot"],
      env: { DOWNLOAD_STATS_DIR: "/data/a&b" },
      log: "/data/a&b/snapshot.log",
    });
    expect(xml).toContain("<string>/src/a&amp;b/&lt;x&gt;.ts</string>");
    expect(xml).toContain("<key>DOWNLOAD_STATS_DIR</key><string>/data/a&amp;b</string>");
    expect(xml).not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
  });
});

describe("the report", () => {
  it("rounds gridlines to steps of 1, 2 or 5", () => {
    expect(niceTicks(43)).toEqual([0, 20, 40, 60]);
    expect(niceTicks(8)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });

  it("says history is coming until there are three days, then draws it", () => {
    const one = renderReport(
      [snap("2026-01-02T12:00:00Z", { checks: 10, dmg: 1, tar: 0 })],
      "owner/app",
    );
    expect(one).toContain("at least two whole days");
    expect(one).not.toContain("Update checks a day (");
    const days = ["2026-01-02", "2026-01-03", "2026-01-04"].map((d, i) =>
      snap(`${d}T12:00:00Z`, { checks: 10 * (i + 1), dmg: i, tar: 0 }),
    );
    const three = renderReport(days, "owner/app");
    expect(three).toContain("Update checks a day (");
    expect(three).not.toContain("at least two whole days");
  });

  it("holds every choice of betas and split, behind checkboxes that start off", () => {
    const html = renderReport([withTestVersion("2026-01-05T00:00:00Z", 3, 2)], "owner/app");
    for (const id of ["betas", "by-os", "by-arch"])
      expect(html).toContain(`<input type="checkbox" id="${id}">`);
    const part = (name: string) =>
      html.split(`<div class="v ${name}">`)[1]!.split('<div class="v ')[0]!;
    expect(part("v-stable-none")).not.toContain("v1.3.0-beta.1");
    expect(part("v-betas-none")).toContain("v1.3.0-beta.1");
    expect(part("v-stable-none")).not.toContain("by system");
    expect(part("v-stable-os")).toContain("Downloads by system");
    expect(part("v-betas-both")).toContain("Downloads by system and processor");
    // The Beta channel's checks count either way.
    const rate = /<td>beta<\/td>.*?<\/tr>/;
    expect(part("v-stable-none").match(rate)![0]).toBe(part("v-betas-none").match(rate)![0]);
    expect(html).toContain(
      "body:has(#betas:not(:checked)):has(#by-os:not(:checked)):has(#by-arch:not(:checked)) .v-stable-none{display:block}",
    );
    expect(html).toContain(
      "body:has(#betas:checked):has(#by-os:checked):has(#by-arch:checked) .v-betas-both{display:block}",
    );
    expect(html).not.toContain("<script");
  });

  it("keeps the kinds' colors the same in every chart", () => {
    const days = ["2026-01-02", "2026-01-03", "2026-01-04"].map((d, i) =>
      snap(`${d}T12:00:00Z`, { checks: 10 * (i + 1), dmg: i, tar: i }),
    );
    const html = renderReport(days, "owner/app");
    // Update checks have a color of their own, not the installers'.
    expect(html).toMatch(/stroke="var\(--check\)"/);
    const checks = /Update checks a day \(.*?<\/figure>/s.exec(html)![0];
    expect(checks).not.toContain("var(--install)");
    expect(checks).not.toContain("var(--update)");
  });

  it("shows exactly one variant for each state of the three switches", () => {
    const html = renderReport([snap("2026-01-05T00:00:00Z", { checks: 1, dmg: 1, tar: 0 })], "o/a");
    const state = (id: string, on: boolean) => `:has(#${id}:${on ? "checked" : "not(:checked)"})`;
    for (const betas of [false, true])
      for (const os of [false, true])
        for (const arch of [false, true]) {
          const split = os && arch ? "both" : os ? "os" : arch ? "arch" : "none";
          const name = `v-${betas ? "betas" : "stable"}-${split}`;
          const rule = `body${state("betas", betas)}${state("by-os", os)}${state("by-arch", arch)} .${name}{display:block}`;
          expect(html.split(rule).length - 1).toBe(1);
          expect(html).toContain(`<div class="v ${name}">`);
        }
    expect(html.match(/\{display:block\}/g)).toHaveLength(8);
  });

  it("keeps a panel for a group whose files are gone from the latest snapshot", () => {
    const days = ["2026-01-02", "2026-01-03", "2026-01-04"].map((d, i) => {
      const x = snap(`${d}T12:00:00Z`, { checks: 1, dmg: i, tar: 0 });
      if (i < 2) x.releases[0]!.assets.push(asset(30, "App_amd64.AppImage", i * 5));
      return x;
    });
    const html = renderReport(days, "o/a");
    const os = html.split('<div class="v v-stable-os">')[1]!.split('<div class="v ')[0]!;
    expect(os).toContain('<div class="ptitle">Linux</div>');
    expect(os).toContain('<div class="ptitle">macOS</div>');
    // Not in the latest totals, though.
    expect(os).not.toMatch(/Downloads by system.*>Linux</s);
  });

  it("draws installs blue and updates orange in the bars and tiles too", () => {
    const s = snap("2026-01-05T00:00:00Z", { checks: 1, dmg: 4, tar: 2 });
    s.releases[0]!.assets.find((a) => a.name.endsWith(".sig"))!.count = 0;
    const html = renderReport([s], "o/a");
    const bars = /Downloads by release.*?<\/figure>/s.exec(html)![0];
    const fills = [...bars.matchAll(/<path d="[^"]*" fill="var\(--(\w+)\)" class="bar"/g)].map(
      (m) => m[1],
    );
    expect(fills).toEqual(["install", "update"]);
    expect(html).toContain(
      '<div class="tile" style="--k:var(--install)"><div class="label"><i></i>Installer',
    );
    expect(html).toContain(
      '<div class="tile" style="--k:var(--update)"><div class="label"><i></i>Update',
    );
  });

  it("draws a tile's sparkline over the last 30 days, spaced by time", () => {
    const p = (at: string, install: number) => ({ at, days: 1, install, update: 0, check: 0 });
    expect(
      spark(
        [p("2026-01-01T00:00:00Z", 1), p("2026-01-03T00:00:00Z", 2), p("2026-03-01T00:00:00Z", 3)],
        "install",
      ),
    ).toBe("");
    const svg = spark(
      [p("2026-03-01T00:00:00Z", 0), p("2026-03-02T00:00:00Z", 1), p("2026-03-11T00:00:00Z", 1)],
      "install",
    );
    // The second day sits a tenth of the way along, not halfway.
    expect(svg).toContain("M2.0,27.0L13.6,3.0L118.0,3.0");
  });

  it("moves end values apart where they would overlap", () => {
    const out = endLabels(
      [
        { y: 100, text: "3" },
        { y: 104, text: "4" },
        { y: 100, text: "3" },
      ],
      10,
      200,
    );
    expect(out).toEqual([
      { y: 100, text: "3" },
      { y: 113, text: "4" },
    ]);
    expect(
      endLabels(
        [
          { y: 200, text: "1" },
          { y: 199, text: "2" },
        ],
        10,
        200,
      ).map((e) => e.y),
    ).toEqual([187, 200]);
  });

  it("escapes what comes from GitHub", () => {
    const s = snap("2026-01-02T12:00:00Z", { checks: 1, dmg: 1, tar: 0 });
    s.releases[0]!.tag = "<b>";
    expect(renderReport([s], "owner/app")).not.toContain("<b>");
  });
});
