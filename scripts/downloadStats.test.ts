import { describe, expect, it } from "vitest";
import { niceTicks, renderReport } from "./downloadReport";
import {
  BETA_CHANNEL_TAG,
  bunForJob,
  checkRates,
  classify,
  fromGitHub,
  lastPerDay,
  parseSnapshots,
  plistXml,
  recentAverage,
  series,
  type Snapshot,
  totals,
} from "./downloadStats";

const stable = { tag: "v1.2.0", prerelease: false };
const beta = { tag: "v1.3.0-beta.1", prerelease: true };

describe("what a release file's count means", () => {
  it("counts latest.json as update checks on stable releases and the Beta channel only", () => {
    expect(classify("latest.json", stable)).toEqual({
      kind: "check",
      platform: null,
      channel: "stable",
    });
    expect(classify("latest.json", { tag: BETA_CHANNEL_TAG, prerelease: true })).toEqual({
      kind: "check",
      platform: null,
      channel: "beta",
    });
    // Only the release workflow reads a test version's own copy.
    expect(classify("latest.json", beta)).toBeNull();
  });

  it("tells the website's installers from the updater's files", () => {
    expect(classify("App_universal.dmg", stable)).toEqual({ kind: "install", platform: "Mac" });
    expect(classify("App_aarch64.dmg", stable)).toEqual({ kind: "install", platform: "Mac" });
    expect(classify("App_1.2.0_universal.dmg", stable)).toEqual({
      kind: "install",
      platform: "Mac",
    });
    expect(classify("App_x64-setup.exe", stable)).toEqual({
      kind: "install",
      platform: "Windows (x64)",
    });
    expect(classify("App_arm64-setup.exe", stable)).toEqual({
      kind: "install",
      platform: "Windows (Arm)",
    });
    expect(classify("App.app.tar.gz", stable)).toEqual({ kind: "update", platform: "Mac" });
    expect(classify("App_1.2.0_x64-setup.exe", stable)).toEqual({
      kind: "update",
      platform: "Windows (x64)",
    });
    expect(classify("App_1.3.0-beta.1_arm64-setup.exe", beta)).toEqual({
      kind: "update",
      platform: "Windows (Arm)",
    });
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
    expect(t.platforms.get("Mac")).toEqual({ install: 7, update: 3, check: 0 });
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

  it("counts a file put up since the last snapshot in full, and a lower total as zero", () => {
    const before = snap("2026-01-02T00:00:00Z", { checks: 10, dmg: 5, tar: 0, betaChecks: 9 });
    const after = snap("2026-01-03T00:00:00Z", { checks: 12, dmg: 2, tar: 0 });
    // The Beta channel's latest.json was replaced (a new id, a lower count) after the first
    // snapshot; matched by name instead of id, its 6 would read as a drop from 9.
    after.releases[2]!.assets = [asset(7, "latest.json", 6, "2026-01-02T12:00:00Z")];
    expect(series([before, after])[0]).toMatchObject({ check: 2 + 6, install: 0 });
  });

  it("keeps the last snapshot of each day", () => {
    const a = snap("2026-01-02T08:00:00Z", { checks: 1, dmg: 0, tar: 0 });
    const b = snap("2026-01-02T20:00:00Z", { checks: 2, dmg: 0, tar: 0 });
    const c = snap("2026-01-03T08:00:00Z", { checks: 3, dmg: 0, tar: 0 });
    expect(lastPerDay([a, b, c], (iso) => iso.slice(0, 10))).toEqual([b, c]);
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
    expect(one).toContain("at least three different days");
    expect(one).not.toContain("Update checks a day (");
    const days = ["2026-01-02", "2026-01-03", "2026-01-04"].map((d, i) =>
      snap(`${d}T12:00:00Z`, { checks: 10 * (i + 1), dmg: i, tar: 0 }),
    );
    const three = renderReport(days, "owner/app");
    expect(three).toContain("Update checks a day (");
    expect(three).not.toContain("at least three different days");
  });

  it("holds the page with and without test versions, behind one checkbox", () => {
    const html = renderReport([withTestVersion("2026-01-05T00:00:00Z", 3, 2)], "owner/app");
    expect(html).toContain('<input type="checkbox" id="betas">');
    const [, stableOnly, withBetas] = html.split(/<div class="(?:stable-only|with-betas)">/);
    expect(stableOnly).not.toContain("v1.3.0-beta.1");
    expect(withBetas).toContain("v1.3.0-beta.1");
    // The Beta channel's checks count either way.
    const rate = /<td>beta<\/td>.*?<\/tr>/;
    expect(stableOnly!.match(rate)![0]).toBe(withBetas!.match(rate)![0]);
    expect(html).toMatch(/body:has\(#betas:checked\) \.with-betas\{display:block\}/);
    expect(html).not.toContain("<script");
  });

  it("escapes what comes from GitHub", () => {
    const s = snap("2026-01-02T12:00:00Z", { checks: 1, dmg: 1, tar: 0 });
    s.releases[0]!.tag = "<b>";
    expect(renderReport([s], "owner/app")).not.toContain("<b>");
  });
});
