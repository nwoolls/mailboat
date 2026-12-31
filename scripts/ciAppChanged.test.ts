import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep, win32 } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = resolve(__dirname, "ci-app-changed.sh");
let dir = "";

const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
const write = (path: string, text = "x\n") => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/** A pull request: `change` runs on a branch from the base commit. Answers what the script says. */
function answer(change: () => void): string {
  const base = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", `pr-${Math.random().toString(36).slice(2)}`);
  change();
  git("add", "-A");
  git("commit", "-qm", "change");
  const head = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  return execFileSync(script, [base, head], { cwd: dir, encoding: "utf8" }).trim();
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ci-changed-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@x.example");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  for (const f of [
    "src/lib.rs",
    "src-tauri/tauri.conf.json",
    "website/a.html",
    "docs/a.md",
    "README.md",
  ])
    write(f);
  git("add", "-A");
  git("commit", "-qm", "base");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Each check runs the script, which runs git, several times: on a busy
 * machine one test took longer than 5 s, and on one loaded far past its
 * cores longer than `vitest.config.ts`'s 30 s, so these have two minutes
 * (docs/ROADMAP.md → Flaky tests).
 */
describe("ci-app-changed.sh", { timeout: 120_000 }, () => {
  it("says docs when only docs, changesets and top-level Markdown change", () => {
    expect(
      answer(() => {
        write("docs/b.md");
        write("docs/images/new.png");
        write(".changeset/x.md");
        write("CHANGELOG.md");
        write("README.md", "changed\n");
      }),
    ).toBe("docs");
    expect(answer(() => write("docs/a.md", "changed\n"))).toBe("docs");
  });

  it("reads a non-ASCII file name as it is, so a docs change with one is still docs", () => {
    expect(answer(() => write("docs/café.md"))).toBe("docs");
    expect(answer(() => write("website/café.html"))).toBe("site");
    expect(answer(() => write("src/café.ts"))).toBe("web");
    expect(answer(() => write("src/café.rs"))).toBe("app");
  });

  it("says site when the website, its image script or its own checks change, with or without docs", () => {
    expect(answer(() => write("website/a.html", "changed\n"))).toBe("site");
    expect(answer(() => write("website/images/new.webp"))).toBe("site");
    expect(answer(() => write("scripts/build-website-images.sh"))).toBe("site");
    expect(answer(() => write("scripts/website.ts"))).toBe("site");
    expect(answer(() => write("scripts/check-website.ts"))).toBe("site");
    expect(answer(() => write("scripts/policy.ts"))).toBe("site");
    expect(answer(() => write("scripts/website.test.ts"))).toBe("site");
    expect(answer(() => write("scripts/policy.test.ts"))).toBe("site");
    expect(
      answer(() => {
        write("website/a.html", "changed\n");
        write("docs/b.md");
        write(".changeset/x.md");
      }),
    ).toBe("site");
  });

  it("says web when only the web view's code and tests change, with or without docs and site files", () => {
    expect(answer(() => write("src/features/a/model/x.ts"))).toBe("web");
    expect(answer(() => write("src/app/App.tsx"))).toBe("web");
    expect(answer(() => write("tests/browser/a.spec.ts"))).toBe("web");
    expect(answer(() => write("tests/browser/harness.tsx"))).toBe("web");
    expect(
      answer(() => {
        write("src/styles/index.css");
        write("website/a.html", "changed\n");
        write("docs/b.md");
        write(".changeset/x.md");
      }),
    ).toBe("web");
  });

  it("says app for the files under src/ and tests/ that the Rust checks read, and for any Rust file there", () => {
    expect(answer(() => write("src/platform/tauri/bindings.ts"))).toBe("app");
    expect(answer(() => write("tests/browser/fixtures/trackers.json"))).toBe("app");
    expect(answer(() => write("tests/browser/settingsDefaults.json"))).toBe("app");
    expect(answer(() => write("tests/x.rs"))).toBe("app");
    expect(
      answer(() => {
        write("src/app/App.tsx");
        write("src/platform/tauri/bindings.ts");
      }),
    ).toBe("app");
  });

  // A Rust test that reads a file under src/ or tests/ (a fixture it writes,
  // the bindings) must make a change to that file an app change, or a web
  // run would skip the test that checks it. Each path the Rust code names as
  // a "../…" string literal is found here and tried (a path built from pieces
  // is not seen).
  it("says app for every path under src/ or tests/ that the Rust code names as a literal", () => {
    const root = resolve(__dirname, "..");
    const rustFiles = (d: string): string[] =>
      readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => {
        const path = join(d, e.name);
        if (e.isDirectory()) return e.name === "target" ? [] : rustFiles(path);
        return e.name.endsWith(".rs") ? [path] : [];
      });
    const crateOf = (file: string) => {
      let d = dirname(file);
      while (d !== "." && !existsSync(join(root, d, "Cargo.toml"))) d = dirname(d);
      return d;
    };
    const named = new Set<string>();
    for (const file of [...rustFiles("crates"), ...rustFiles("src-tauri")])
      for (const path of namedWebPaths(file, crateOf(file), readFileSync(join(root, file), "utf8")))
        named.add(path);
    // The three the classifier lists today, so a regex that finds nothing fails too.
    expect([...named].toSorted()).toEqual(
      expect.arrayContaining([
        "src/platform/tauri/bindings.ts",
        "tests/browser/fixtures",
        "tests/browser/settingsDefaults.json",
      ]),
    );
    for (const path of named) {
      // A folder (no extension): a file inside it.
      const file = /\.[a-z]+$/.test(path) ? path : `${path}/new.json`;
      expect(
        answer(() => write(file)),
        path,
      ).toBe("app");
    }
  });

  it("resolves the paths the Rust code names the way Rust does", () => {
    // include_str! and include_bytes! read from the file's folder; any other
    // literal is joined to the crate's folder (CARGO_MANIFEST_DIR, and the
    // folder tests run in).
    expect(
      namedWebPaths(
        "crates/core/src/mail/x.rs",
        "crates/core",
        'include_str!("../../tests/fixtures/a.txt"); include_bytes!(\n  "../../../../src/b.png")',
      ),
    ).toEqual(["src/b.png"]);
    expect(
      namedWebPaths("crates/core/src/x.rs", "crates/core", 'join("../../tests/c.json")'),
    ).toEqual(["tests/c.json"]);
    // The root folders themselves, so a test that reads all of tests/ is caught.
    expect(
      namedWebPaths(
        "crates/core/src/x.rs",
        "crates/core",
        'join("../../tests/") join("../../src")',
      ),
    ).toEqual(["tests", "src"]);
    // A Windows path comes back with forward slashes, as Git names files.
    expect(
      namedWebPaths(
        "src-tauri\\src\\x.rs",
        "src-tauri",
        'join("../src/platform/tauri/bindings.ts")',
        win32,
      ),
    ).toEqual(["src/platform/tauri/bindings.ts"]);
  });

  it("says app when an app file changes, alone or with site and docs files", () => {
    expect(answer(() => write("src/lib.rs", "changed\n"))).toBe("app");
    expect(
      answer(() => {
        write("website/a.html", "changed\n");
        write("docs/b.md");
        write("crates/core/src/x.rs");
        write("package.json");
      }),
    ).toBe("app");
  });

  it("says core when only Rust code and scripts change, with or without docs and site files", () => {
    expect(answer(() => write("crates/core/src/x.rs"))).toBe("core");
    expect(answer(() => write("crates/core/README.md"))).toBe("core");
    expect(answer(() => write("src-tauri/src/lib.rs"))).toBe("core");
    expect(answer(() => write("Cargo.lock"))).toBe("core");
    expect(answer(() => write("scripts/check-brand.ts"))).toBe("core");
    expect(answer(() => write("scripts/websites.ts"))).toBe("core");
    expect(answer(() => write("scripts/policy-extra.ts"))).toBe("core");
    // A test file the site run's Vitest step doesn't list must run in the full suite.
    expect(answer(() => write("scripts/check-website.test.ts"))).toBe("core");
    expect(
      answer(() => {
        write("crates/core/src/x.rs");
        write("scripts/a.sh");
        write("website/a.html", "changed\n");
        write("docs/b.md");
      }),
    ).toBe("core");
  });

  it("says app when Rust code changes together with the web view's", () => {
    expect(
      answer(() => {
        write("crates/core/src/x.rs");
        write("src/app/App.tsx");
      }),
    ).toBe("app");
    expect(
      answer(() => {
        write("crates/core/src/x.rs");
        write("src/platform/tauri/bindings.ts");
      }),
    ).toBe("app");
  });

  // A file outside src/ and tests/ that the web view or its tests import must
  // make a change to it an app change, or a core run would skip the browser
  // tests that show it. Each one named as a "../..." string is tried.
  it("says app for every file outside src/ and tests/ that the web view imports", () => {
    const root = resolve(__dirname, "..");
    const named = new Set<string>();
    for (const folder of ["src", "tests"])
      for (const e of readdirSync(join(root, folder), { withFileTypes: true, recursive: true })) {
        if (!e.isFile() || !/\.(tsx?|css)$/.test(e.name)) continue;
        const text = readFileSync(join(e.parentPath, e.name), "utf8");
        for (const m of text.matchAll(/["'](\.\.\/[^"'\s]+)["']/g)) {
          const path = posix.normalize(
            relative(root, resolve(e.parentPath, m[1]!)).split(sep).join("/"),
          );
          if (!/^(\.\.?|src|tests)(\/|$)/.test(path)) named.add(path);
        }
      }
    expect([...named]).toEqual(
      expect.arrayContaining(["brand.json", "demo/mail.json", "src-tauri/tauri.conf.json"]),
    );
    for (const path of named)
      expect(
        answer(() => write(path.replaceAll("*", "new"), "changed\n")),
        path,
      ).toBe("app");
  });

  it("says app for the workflows, the website's deploy config and the tooling", () => {
    expect(answer(() => write(".github/workflows/ci.yml"))).toBe("app");
    expect(answer(() => write(".github/website/wrangler.jsonc"))).toBe("app");
    expect(answer(() => write("package.json"))).toBe("app");
  });

  it("says app when an app file is deleted", () => {
    expect(answer(() => rmSync(join(dir, "src-tauri/tauri.conf.json")))).toBe("app");
  });

  it("says app when an app file is moved into website/ or docs/ (a rename lists only the new path)", () => {
    expect(answer(() => git("mv", "src/lib.rs", "website/lib.rs"))).toBe("app");
    expect(answer(() => git("mv", "src-tauri/tauri.conf.json", "docs/tauri.conf.json"))).toBe(
      "app",
    );
  });

  it("fails safe: says app when the changed files can't be listed", () => {
    const out = spawnSync(script, ["nope", "nope"], { cwd: dir, encoding: "utf8" });
    expect(out.stdout.trim()).toBe("app");
    expect(out.status).toBe(0);
  });
});

// The paths into the root's src/ or tests/ (the folders themselves included)
// that a Rust file names as "../…" string literals, relative to the root and
// with forward slashes. `file` and `crate` are relative to the root.
function namedWebPaths(
  file: string,
  crate: string,
  text: string,
  path: typeof posix = process.platform === "win32" ? win32 : posix,
): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/(include_(?:str|bytes)!\(\s*)?"((?:\.\.\/)+[^"]+)"/g)) {
    const base = m[1] ? path.dirname(file) : crate;
    const named = path
      .normalize(path.join(base, m[2]!))
      .split(path.sep)
      .join("/")
      .replace(/\/$/, "");
    if (/^(src|tests)(\/|$)/.test(named)) found.push(named);
  }
  return found;
}
