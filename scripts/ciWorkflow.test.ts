import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// CI skips work for a pull request that only changes docs or the website
// (.github/workflows/ci.yml, "What changed"). This test reads that workflow
// and evaluates every job and step condition for each answer the classifier can
// give (and for no answer at all, as when that job fails), then compares
// what would run with what should. A condition written the wrong way round, or
// one that quietly never runs (`&& false`), fails here. A step nobody listed
// below fails too, so a new step has to be classified on purpose.
const ci = readFileSync(resolve(__dirname, "../.github/workflows/ci.yml"), "utf8");
// The browser tests' parts, which ci.yml calls four times.
const part = readFileSync(resolve(__dirname, "../.github/workflows/browser-tests.yml"), "utf8");

type Step = { key: string; cond: string | undefined };
type Job = { name: string; cond: string | undefined; steps: Step[] };

/** The jobs and steps of ci.yml, read by indentation (the file's shape is fixed and linted). */
function parse(text: string): Job[] {
  // Only what follows "jobs:" (the "on:" block has two-space keys too).
  const lines = text.slice(text.indexOf("\njobs:")).split("\n");
  const jobs: Job[] = [];
  let job: Job | null = null;
  let step: { fields: Record<string, string> } | null = null;
  let folded: string | null = null;
  const closeStep = () => {
    if (job && step) {
      const f = step.fields;
      const raw = f.run ?? f.uses ?? "";
      job.steps.push({
        key: f.uses ? raw.split("@")[0]! : raw.replace(/\s*#.*$/, ""),
        cond: f.if,
      });
    }
    step = null;
  };
  for (const line of lines) {
    const jobStart = /^ {2}([a-z0-9-]+):\s*$/.exec(line);
    if (jobStart) {
      closeStep();
      const started: Job = { name: jobStart[1]!, cond: undefined, steps: [] };
      job = started;
      jobs.push(started);
      continue;
    }
    if (!job) continue;
    const jobIf = /^ {4}if:\s*(.*)$/.exec(line);
    if (jobIf) job.cond = jobIf[1];
    if (/^ {6}- /.test(line)) {
      closeStep();
      step = { fields: {} };
      folded = null;
    }
    if (!step) continue;
    const field = /^ {6}(?:- | {2})([a-z]+):\s*(.*)$/.exec(line);
    if (field) {
      folded = field[2] === ">-" || field[2] === ">" ? field[1]! : null;
      step.fields[field[1]!] = folded ? "" : field[2]!;
      continue;
    }
    if (folded && /^ {10}\S/.test(line)) {
      step.fields[folded] = `${step.fields[folded]} ${line.trim()}`.trim();
    }
  }
  closeStep();
  return jobs;
}

/** What GitHub would decide for one condition, for a given answer and runner, with the workflow not cancelled. */
function runs(cond: string | undefined, kind: string, os: string): boolean {
  if (cond === undefined) return true;
  // A condition that never reads the classifier's answer (the changeset check's
  // "is this a pull request" one) is not what this test is about.
  if (
    !cond.includes("needs.changes.outputs.kind") &&
    !cond.includes("!cancelled()") &&
    !cond.includes("always()")
  )
    return true;
  const expression = cond
    .replace(/\$\{\{|\}\}/g, "")
    .replace(/needs\.changes\.outputs\.kind/g, "KIND")
    .replace(/runner\.os/g, "OS")
    .replace(/!cancelled\(\)/g, "true")
    .replace(/\balways\(\)/g, "true")
    .replace(/\bfailure\(\)/g, "true")
    .trim();
  if (!/^[\w\s'!=&|().]+$/.test(expression)) {
    throw new Error(`a condition this test can't evaluate: ${cond}`);
  }
  return Boolean(new Function("KIND", "OS", `return (${expression});`)(kind, os));
}

const KINDS = ["docs", "site", "web", "core", "app", ""] as const; // "" is the answer when "What changed" fails
type Rule = (kind: string, os: string) => boolean;
const always: Rule = () => true;
const unlessDocs: Rule = (kind) => kind !== "docs";
const appOnly: Rule = (kind) => kind !== "docs" && kind !== "site";
// The browser tests fake the Rust side, so they also skip a change to it alone.
const browserOnly: Rule = (kind) => kind !== "docs" && kind !== "site" && kind !== "core";
// The Rust checks also skip a change to the web view's code and tests alone.
const rustOnly: Rule = (kind) => kind !== "docs" && kind !== "site" && kind !== "web";
const rustOnOs =
  (only: string): Rule =>
  (kind, os) =>
    rustOnly(kind, os) && os === only;
const rustUnlessOs =
  (not: string): Rule =>
  (kind, os) =>
    rustOnly(kind, os) && os !== not;

const EXPECTED: Record<string, { job: Rule; steps: Record<string, Rule> }> = {
  web: {
    job: always,
    steps: {
      "actions/checkout": always,
      "oven-sh/setup-bun": always,
      "bun install --frozen-lockfile": always,
      "bun run fmt:check": always,
      "bun run lint": unlessDocs,
      "bun run typecheck": appOnly,
      "bun run typecheck:scripts": (kind) => kind === "site",
      "bun run check:brand": always,
      "bun run check:readme": always,
      "bun run check:website": unlessDocs,
      "bun run check:privacy": always,
      "bun run check:security": always,
      "bun run test": appOnly,
      "bunx vitest run scripts/website.test.ts scripts/policy.test.ts": (kind) => kind === "site",
      'bun run changeset status --since="origin/$BASE_REF"': always,
    },
  },
  rust: {
    job: always,
    steps: {
      "actions/checkout": rustOnly,
      "sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libdbus-1-dev bubblewrap dbus":
        rustOnOs("Linux"),
      "oven-sh/setup-bun": rustUnlessOs("Windows"),
      "bun install --frozen-lockfile": rustUnlessOs("Windows"),
      "dtolnay/rust-toolchain": rustOnly,
      "Swatinem/rust-cache": rustOnly,
      "scripts/ci-cargo-cache.sh restore": rustOnly,
      "cargo fmt --all --check": rustOnly,
      "cargo clippy --workspace --all-targets -- -D warnings": rustOnly,
      "cargo test --workspace": rustUnlessOs("Windows"),
      "scripts/check-paid-build.sh": rustOnOs("Linux"),
      'bun scripts/make-sbom.ts --version 0.0.0 --out "$RUNNER_TEMP/sbom"': rustUnlessOs("Windows"),
      "bun scripts/make-notices.ts --check": rustUnlessOs("Windows"),
      "cargo test --workspace --exclude desktop --no-fail-fast": rustOnOs("Windows"),
      "scripts/ci-cargo-cache.sh save": rustOnly,
    },
  },
  // The required check's name, after the browser tests' parts: it runs
  // whatever they did, so it reports on every pull request.
  browsers: {
    job: always,
    steps: {
      'test "$PARTS" = "success success success success" || { test "$PARTS" = "skipped skipped skipped skipped" && { test "$KIND" = docs || test "$KIND" = site || test "$KIND" = core; }; }':
        always,
    },
  },
};

// The four jobs that run the browser tests' parts, and the steps of
// browser-tests.yml, which each of them runs when it runs at all.
const PARTS = ["browser-1", "browser-2", "browser-3", "browser-4"];
const PART_STEPS: Record<string, Rule> = {
  "actions/checkout": always,
  "oven-sh/setup-bun": always,
  "bun install --frozen-lockfile": always,
  "bunx playwright install --with-deps webkit chromium": always,
  // The same again, when the first try hung or failed.
  "|": always,
  'bun run test:browser --shard="$SHARD/4" --workers=2': always,
  "actions/upload-artifact": always,
};

// Two minutes, not the suite's 30 s: a test here runs over a thousand cases in
// a shell, and on a machine loaded far past its cores an earlier version of it
// took longer than 30 s (docs/ROADMAP.md → Flaky tests).
describe("the CI's skips, evaluated", { timeout: 120_000 }, () => {
  const jobs = parse(ci);
  const byName = Object.fromEntries(jobs.map((j) => [j.name, j]));
  // A job by name, or a failure that names the one missing (renamed or gone).
  const job = (name: string) => {
    const found = byName[name];
    if (!found) throw new Error(`ci.yml has no job named "${name}"`);
    return found;
  };

  it("finds the jobs and steps it expects", () => {
    expect(Object.keys(byName)).toEqual(["changes", "web", "rust", ...PARTS, "browsers"]);
    for (const name of Object.keys(EXPECTED).filter((n) => n !== "browsers"))
      expect(job(name).steps.length, name).toBeGreaterThan(5);
    expect(job("browsers").steps.length).toBe(1);
  });

  it("has no step nobody classified, and no classified step that is gone", () => {
    for (const [name, rules] of Object.entries(EXPECTED)) {
      expect(
        job(name)
          .steps.map((s) => s.key)
          .toSorted(),
        name,
      ).toEqual(Object.keys(rules.steps).toSorted());
    }
  });

  for (const [name, rules] of Object.entries(EXPECTED)) {
    for (const kind of KINDS) {
      for (const os of name === "rust" ? ["macOS", "Windows", "Linux"] : ["macOS"]) {
        const label = `${name} (${os}) when "What changed" says ${kind === "" ? "nothing" : kind}`;
        it(`${label}: the job and each step run exactly when they should`, () => {
          const found = job(name);
          // the job itself, and its steps if the job runs
          expect(runs(found.cond, kind, os), `${name} job`).toBe(rules.job(kind, os));
          for (const step of found.steps) {
            const should = rules.steps[step.key]?.(kind, os);
            expect(runs(step.cond, kind, os), `${name}: ${step.key}`).toBe(should);
          }
        });
      }
    }
  }

  it("lets the Web and Rust jobs run even if the classifier job failed (so every required check still reports)", () => {
    for (const name of ["web", "rust"]) {
      expect(job(name).cond, name).toContain("!cancelled()");
    }
    for (const name of PARTS) expect(job(name).cond, name).toContain("!cancelled()");
    // and the required browser check even when the run is cancelled, so a
    // cancelled part fails it rather than leaving it skipped
    expect(job("browsers").cond).toBe("${{ always() }}");
  });

  it("runs the browser tests' parts for every change but docs, the site and the Rust side (web, app, or no answer), each with its own part number and report", () => {
    for (const kind of KINDS)
      for (const name of PARTS)
        expect(runs(job(name).cond, kind, "Linux"), `${name}, ${kind}`).toBe(
          browserOnly(kind, "Linux"),
        );
    PARTS.forEach((name, i) => {
      // The whole job, so its part number and the workflow it calls are pinned.
      expect(ci, name).toContain(
        [
          `  ${name}:`,
          `    name: Browser tests (part ${i + 1} of 4)`,
          "    needs: changes",
          `    if: ${job(name).cond}`,
          "    uses: ./.github/workflows/browser-tests.yml",
          "    with:",
          `      shard: ${i + 1}`,
          "",
          "",
        ].join("\n"),
      );
    });
    // The part's number goes to Playwright and to the report's name, so
    // each part runs its own quarter and keeps its own report.
    const steps = parse(part);
    expect(steps.map((j) => j.name)).toEqual(["test"]);
    expect(steps[0]!.steps.map((s) => s.key).toSorted()).toEqual(
      Object.keys(PART_STEPS).toSorted(),
    );
    expect(part).toContain("SHARD: ${{ inputs.shard }}\n");
    expect(part).toContain("name: playwright-report-${{ inputs.shard }}\n");
    for (const kind of KINDS)
      for (const step of steps[0]!.steps)
        expect(runs(step.cond, kind, "Linux"), step.key).toBe(PART_STEPS[step.key]!(kind, "Linux"));
    // `runs` passes conditions it doesn't read (as `${{ false }}`), so the
    // conditions themselves are pinned: the second try at the browsers waits
    // for the first to fail, and the report for any failure.
    expect(Object.fromEntries(steps[0]!.steps.map((s) => [s.key, s.cond]))).toEqual({
      ...Object.fromEntries(Object.keys(PART_STEPS).map((k) => [k, undefined])),
      "|": "steps.browsers.outcome != 'success'",
      "actions/upload-artifact": "failure()",
    });
  });

  it("keeps the required browser check's name on the job that sums up the parts, which fails unless all four passed, or all were skipped for docs, the site or the Rust side", () => {
    expect(ci).toMatch(
      /^ {2}browsers:\n {4}name: Browser tests \(WebKit, Chromium\)\n {4}needs: \[changes, browser-1, browser-2, browser-3, browser-4\]\n/m,
    );
    expect(ci).toContain("KIND: ${{ needs.changes.outputs.kind }}");
    expect(ci).toContain(
      "PARTS: ${{ needs.browser-1.result }} ${{ needs.browser-2.result }} ${{ needs.browser-3.result }} ${{ needs.browser-4.result }}",
    );
    // The step's own command, run as the runner would, for every result
    // GitHub can give each part and every answer from "What changed".
    // A condition on the step could skip the verdict, and a skipped step passes.
    expect(job("browsers").steps[0]!.cond).toBeUndefined();
    const command = job("browsers").steps[0]!.key;
    const results = ["success", "failure", "cancelled", "skipped"];
    let combinations = [""];
    for (let i = 0; i < PARTS.length; i++)
      combinations = combinations.flatMap((c) => results.map((r) => `${c} ${r}`.trim()));
    const cases = combinations.flatMap((parts) => KINDS.map((kind) => ({ parts, kind })));
    // One shell for all of them (over a thousand), which says what each came to.
    const script = cases
      .map(({ parts, kind }) => `PARTS="${parts}"; KIND="${kind}"; ${command} && echo 1 || echo 0`)
      .join("\n");
    const run = spawnSync("sh", ["-s"], { input: script, encoding: "utf8" });
    const passed = run.stdout.trim().split("\n");
    expect(passed.length).toBe(cases.length);
    expect(cases.filter((_, i) => passed[i] === "1")).toEqual([
      ...KINDS.map((kind) => ({ parts: "success success success success", kind })),
      ...["docs", "site", "core"].map((kind) => ({
        parts: "skipped skipped skipped skipped",
        kind,
      })),
    ]);
  });

  it("keeps the path filters on the test builds and CodeQL where they belong", () => {
    const quoted = (text: string) => [...text.matchAll(/^\s+- "([^"]+)"$/gm)].map((m) => m[1]!);
    const codeql = quoted(
      readFileSync(resolve(__dirname, "../.github/workflows/codeql.yml"), "utf8"),
    );
    // (only what a pull request ignores: the list for main says what fills
    // the cache)
    const workflow = readFileSync(resolve(__dirname, "../.github/workflows/build.yml"), "utf8");
    const build = quoted(workflow.slice(0, workflow.indexOf("\n  push:")));
    expect(quoted(workflow.slice(workflow.indexOf("\n  push:")))).toEqual([
      "Cargo.lock",
      "**/Cargo.toml",
      ".cargo/**",
      "vendor/**",
      ".github/workflows/build.yml",
      "scripts/ci-cargo-cache.sh",
    ]);
    // CodeQL scans the website's and the scripts' JavaScript, so only docs-like paths are ignored
    expect(new Set(codeql)).toEqual(new Set(["docs/**", ".changeset/**", "*.md"]));
    // the test builds also skip the website, but never the app's scripts or the workflows
    expect(build).toEqual(
      expect.arrayContaining(["docs/**", ".changeset/**", "website/**", "*.md"]),
    );
    // (under scripts/, only the website's image script and its own checks,
    // which a site run tests)
    const siteScripts = new Set([
      "scripts/build-website-images.sh",
      "scripts/website.ts",
      "scripts/website.test.ts",
      "scripts/check-website.ts",
      "scripts/policy.ts",
      "scripts/policy.test.ts",
    ]);
    for (const pattern of [...codeql, ...build].filter((p) => !siteScripts.has(p))) {
      expect(pattern).not.toMatch(/^(scripts|\.github|src|src-tauri|crates)\b/);
    }
  });

  it("checks and builds on every system the app ships for", () => {
    const workflow = (file: string) =>
      readFileSync(resolve(__dirname, `../.github/workflows/${file}`), "utf8");
    const matrix = (text: string) => {
      const m = text.match(/^\s+os: \[([^\]]+)\]$/m);
      return m?.[1] ? m[1].split(",").map((os) => os.trim()) : [];
    };
    // The Rust checks: the Mac, Windows, and Linux on the oldest Ubuntu Tauri
    // supports (where the packages are built).
    expect(matrix(ci)).toEqual(["macos-latest", "windows-latest", "ubuntu-22.04"]);
    // The test builds: both Linux processors, and the packages are uploaded.
    const build = workflow("build.yml");
    expect(matrix(build)).toEqual([
      "macos-latest",
      "windows-latest",
      "ubuntu-22.04",
      "ubuntu-22.04-arm",
    ]);
    for (const bundle of [
      "target/release/bundle/deb/*.deb",
      "target/release/bundle/rpm/*.rpm",
      "target/release/bundle/appimage/*.AppImage",
    ])
      expect(build).toContain(bundle);
  });

  it("runs the Rust scan on a pull request that changes Rust, and on every push to main but docs", () => {
    const text = readFileSync(resolve(__dirname, "../.github/workflows/codeql-rust.yml"), "utf8");
    // Each trigger's list: the quoted lines under it, up to the next trigger.
    const list = (from: string, to: string) =>
      [...text.slice(text.indexOf(from), text.indexOf(to)).matchAll(/^\s+- "([^"]+)"$/gm)].map(
        (m) => m[1]!,
      );
    expect(list("  pull_request:", "  push:")).toEqual([
      "**/*.rs",
      "**/Cargo.toml",
      "Cargo.lock",
      ".cargo/**",
      "vendor/**",
      ".github/workflows/codeql-rust.yml",
    ]);
    expect(list("  push:", "  schedule:")).toEqual(["docs/**", ".changeset/**", "*.md"]);
    expect(text).toContain("  schedule:\n");
    // Read as macOS code on its Linux runner, as it was on a Mac.
    expect(text).toContain("CODEQL_EXTRACTOR_RUST_OPTION_CARGO_TARGET: aarch64-apple-darwin\n");
    // The JavaScript scan no longer scans Rust, so nothing is scanned twice.
    const js = readFileSync(resolve(__dirname, "../.github/workflows/codeql.yml"), "utf8");
    expect(js).toContain("languages: javascript-typescript\n");
    expect(js).not.toMatch(/languages:.*rust/);
  });
});
