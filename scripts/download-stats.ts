// Download stats from GitHub, kept and charted on this computer only.
//
//   bun run downloads snapshot     add today's totals to the history and rewrite the report
//   bun run downloads report       take a snapshot, write the report and open it
//   bun run downloads report --offline   the report from the history alone
//   bun run downloads packages     which version Homebrew and winget offer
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
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import brand from "../brand.json";
import { renderReport } from "./downloadReport";
import {
  bunForJob,
  fromGitHub,
  type Packages,
  parseSnapshots,
  plistXml,
  type Snapshot,
} from "./downloadStats";
import { caskVersion, newestVersion, openPull, packageSummary } from "./packageStatus";

const repo = new URL(brand.repository).pathname.replace(/^\/|\/$/g, "");
const dir = resolve(
  process.env.DOWNLOAD_STATS_DIR ?? join(homedir(), ".config", brand.shortName, "download-stats"),
);
const historyFile = join(dir, "snapshots.jsonl");
const reportFile = join(dir, "report.html");
const label = `${brand.id}.download-stats`;
const plist = join(homedir(), "Library", "LaunchAgents", `${label}.plist`);

const API = "https://api.github.com";

/** GET from GitHub's API; the token is sent only there, and any redirect fails. */
async function github(url: string): Promise<Response> {
  if (new URL(url).origin !== API) throw new Error(`refusing to send a request to ${url}`);
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "download-stats",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers, redirect: "error" });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${url}: ${await res.text()}`);
  return res;
}

// Each page's address comes from the one before, so the pages are read in turn.
async function pagesFrom(url: string): Promise<unknown[]> {
  const res = await github(url);
  const page = (await res.json()) as unknown[];
  const next = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  return next ? [...page, ...(await pagesFrom(next))] : page;
}

const fetchReleases = () => pagesFrom(`${API}/repos/${repo}/releases?per_page=100`);

/** The release GitHub calls latest, which the website's update address points at. */
async function fetchLatestTag(): Promise<string | undefined> {
  const latest = (await (await github(`${API}/repos/${repo}/releases/latest`)).json()) as {
    tag_name?: string;
  };
  return latest.tag_name;
}

const owner = repo.split("/")[0]!;
const wingetId = `${owner}.${brand.name}`;

const json = async (path: string): Promise<unknown> => (await github(`${API}${path}`)).json();

/** What `get` reads, or nothing, with a warning, when it can't. */
async function read<T>(what: string, get: () => Promise<T>): Promise<T | undefined> {
  try {
    return await get();
  } catch (e) {
    console.warn(`download-stats: couldn't read ${what}: ${String(e)}`);
    return undefined;
  }
}

/**
 * The versions Homebrew and winget offer, and winget's open pull request.
 * One that can't be read is left out with a warning, so the counts are kept.
 */
async function fetchPackages(): Promise<Packages> {
  const winget = `manifests/${owner[0]!.toLowerCase()}/${owner}/${brand.name}`;
  const query = encodeURIComponent(`repo:microsoft/winget-pkgs is:pr is:open in:title ${wingetId}`);
  const [homebrew, versions, wingetPull] = await Promise.all([
    read("the Homebrew tap", async () =>
      caskVersion(await json(`/repos/${owner}/homebrew-tap/contents/Casks/${brand.shortName}.rb`)),
    ),
    read("winget's versions", async () =>
      newestVersion(await json(`/repos/microsoft/winget-pkgs/contents/${winget}`)),
    ),
    read("winget's pull requests", async () =>
      openPull(await json(`/search/issues?q=${query}`), wingetId),
    ),
  ]);
  return { homebrew, winget: versions, wingetPull };
}

async function snapshot(): Promise<Snapshot> {
  const releases = fromGitHub(await fetchReleases());
  const [latest, packages] = await Promise.all([fetchLatestTag(), fetchPackages()]);
  // Stamped once the counts are in, so a run that read later sorts later.
  const s: Snapshot = { at: new Date().toISOString(), latest, packages, releases };
  mkdirSync(dir, { recursive: true });
  // A run cut short can leave a line without its newline; start on a new line then.
  const text = existsSync(historyFile) ? readFileSync(historyFile, "utf8") : "";
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  appendFileSync(historyFile, sep + JSON.stringify(s) + "\n");
  console.log(`download-stats: snapshot of ${s.releases.length} releases added to ${historyFile}`);
  return s;
}

function history(): Snapshot[] {
  return existsSync(historyFile) ? parseSnapshots(readFileSync(historyFile, "utf8")) : [];
}

function writeReport() {
  const snapshots = history();
  if (!snapshots.length) {
    console.error(
      `download-stats: no snapshots in ${historyFile} yet; run without --offline first`,
    );
    process.exit(1);
  }
  // Written beside it and moved into place, so a report being written is never opened half done.
  writeFileSync(`${reportFile}.tmp`, renderReport(snapshots, repo));
  renameSync(`${reportFile}.tmp`, reportFile);
  console.log(`download-stats: report written to ${reportFile}`);
}

async function report(offline: boolean) {
  if (!offline) await snapshot();
  writeReport();
  if (process.platform === "darwin") Bun.spawnSync(["open", reportFile]);
}

function schedule() {
  if (process.platform !== "darwin")
    throw new Error("schedule uses launchd, so it works on macOS only");
  const script = resolve(import.meta.dir, "download-stats.ts");
  const xml = plistXml({
    label,
    program: [bunForJob(process.execPath, Bun.which("bun")), script, "snapshot"],
    // The job keeps the folder this run uses, so its snapshots land where the reports read them.
    env: { DOWNLOAD_STATS_DIR: dir },
    log: join(dir, "snapshot.log"),
  });
  mkdirSync(dir, { recursive: true });
  mkdirSync(dirname(plist), { recursive: true });
  unschedule(true);
  writeFileSync(plist, xml);
  const res = Bun.spawnSync(["launchctl", "bootstrap", `gui/${process.getuid?.() ?? 0}`, plist], {
    stderr: "pipe",
  });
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
  const service = `gui/${process.getuid?.() ?? 0}/${label}`;
  const out = Bun.spawnSync(["launchctl", "bootout", service], { stderr: "pipe" });
  // Keep the file if the job is still loaded, so stopping it can be tried again.
  if (out.exitCode !== 0 && Bun.spawnSync(["launchctl", "print", service]).exitCode === 0)
    throw new Error(`launchctl bootout failed: ${out.stderr.toString()}`);
  rmSync(plist);
  if (!quiet) console.log("download-stats: daily snapshot stopped");
}

const [command, ...flags] = process.argv.slice(2);
switch (command) {
  case "snapshot":
    // The page is rewritten too, so a report left open shows the new day on reload.
    await snapshot();
    writeReport();
    break;
  case "report":
    await report(flags.includes("--offline"));
    break;
  case "packages": {
    const [latest, packages] = await Promise.all([fetchLatestTag(), fetchPackages()]);
    console.log(packageSummary(packages, latest));
    break;
  }
  case "schedule":
    schedule();
    break;
  case "unschedule":
    unschedule();
    break;
  default:
    console.error(
      "Usage: bun run downloads <snapshot | report [--offline] | packages | schedule | unschedule>",
    );
    process.exit(2);
}
