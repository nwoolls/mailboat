// Download stats from GitHub, kept and charted on this computer only.
//
//   bun run downloads snapshot     add today's totals to the history
//   bun run downloads report       take a snapshot, write the report and open it
//   bun run downloads report --offline   the report from the history alone
//   bun run downloads schedule     take a snapshot every day (macOS launchd)
//   bun run downloads unschedule   stop the daily snapshot
//
// The history and the report live in ~/.config/<short name>/download-stats/
// (or $DOWNLOAD_STATS_DIR), never in the repository. GITHUB_TOKEN or GH_TOKEN
// is used if set; without one GitHub allows 60 requests an hour, plenty here.
// What the numbers mean: scripts/downloadStats.ts.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import brand from "../brand.json";
import { renderReport } from "./downloadReport";
import { fromGitHub, parseSnapshots, type Snapshot } from "./downloadStats";

const repo = new URL(brand.repository).pathname.replace(/^\/|\/$/g, "");
const dir =
  process.env.DOWNLOAD_STATS_DIR ?? join(homedir(), ".config", brand.shortName, "download-stats");
const historyFile = join(dir, "snapshots.jsonl");
const reportFile = join(dir, "report.html");
const label = `${brand.id}.download-stats`;
const plist = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);

async function fetchReleases(): Promise<unknown[]> {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "download-stats",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Each page's address comes from the one before, so the pages are read in turn.
  async function from(url: string): Promise<unknown[]> {
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url}: ${await res.text()}`);
    const page = (await res.json()) as unknown[];
    const next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
    return next ? [...page, ...(await from(next))] : page;
  }
  return from(`https://api.github.com/repos/${repo}/releases?per_page=100`);
}

async function snapshot(): Promise<Snapshot> {
  const s: Snapshot = { at: new Date().toISOString(), releases: fromGitHub(await fetchReleases()) };
  mkdirSync(dir, { recursive: true });
  appendFileSync(historyFile, JSON.stringify(s) + "\n");
  console.log(`download-stats: snapshot of ${s.releases.length} releases added to ${historyFile}`);
  return s;
}

function history(): Snapshot[] {
  return existsSync(historyFile) ? parseSnapshots(readFileSync(historyFile, "utf8")) : [];
}

async function report(offline: boolean) {
  if (!offline) await snapshot();
  const snapshots = history();
  if (!snapshots.length) {
    console.error(
      `download-stats: no snapshots in ${historyFile} yet; run without --offline first`,
    );
    process.exit(1);
  }
  writeFileSync(reportFile, renderReport(snapshots, repo));
  console.log(`download-stats: report written to ${reportFile}`);
  if (process.platform === "darwin") Bun.spawnSync(["open", reportFile]);
}

function schedule() {
  if (process.platform !== "darwin")
    throw new Error("schedule uses launchd, so it works on macOS only");
  const script = resolve(import.meta.dir, "download-stats.ts");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${process.execPath}</string><string>${script}</string><string>snapshot</string></array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>${join(dir, "snapshot.log")}</string>
  <key>StandardErrorPath</key><string>${join(dir, "snapshot.log")}</string>
</dict></plist>
`;
  mkdirSync(dir, { recursive: true });
  unschedule(true);
  writeFileSync(plist, xml);
  const uid = process.getuid?.() ?? 0;
  const res = Bun.spawnSync(["launchctl", "bootstrap", `gui/${uid}`, plist], { stderr: "pipe" });
  if (res.exitCode !== 0) throw new Error(`launchctl bootstrap failed: ${res.stderr.toString()}`);
  console.log(`download-stats: a snapshot every day at 9:00 (or on wake), running ${script}`);
  console.log(
    "  It runs this file where it is now; run schedule again from another checkout to move it.",
  );
}

function unschedule(quiet = false) {
  if (!existsSync(plist)) {
    if (!quiet) console.log("download-stats: no daily snapshot was scheduled");
    return;
  }
  const uid = process.getuid?.() ?? 0;
  Bun.spawnSync(["launchctl", "bootout", `gui/${uid}/${label}`], { stderr: "pipe" });
  rmSync(plist);
  if (!quiet) console.log("download-stats: daily snapshot stopped");
}

const [command, ...flags] = process.argv.slice(2);
switch (command) {
  case "snapshot":
    await snapshot();
    break;
  case "report":
    await report(flags.includes("--offline"));
    break;
  case "schedule":
    schedule();
    break;
  case "unschedule":
    unschedule();
    break;
  default:
    console.error(
      "Usage: bun run downloads <snapshot | report [--offline] | schedule | unschedule>",
    );
    process.exit(2);
}
