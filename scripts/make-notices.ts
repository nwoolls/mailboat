// Writes the third-party notices that ship inside the app (`notices.ts`) for
// one build target:
//
//   bun scripts/make-notices.ts [--target <triple>] [--out <file>]
//   bun scripts/make-notices.ts --check
//
// A build runs it through `src-tauri/tauri.notices.conf.json`, whose
// `beforeBuildCommand` calls it with Tauri's TAURI_ENV_TARGET_TRIPLE and
// bundles the file it writes (target/notices/THIRD-PARTY-NOTICES.txt). With
// `--check` it makes the notices for every download built on this kind of
// computer (`SBOM_DOWNLOADS`) and writes nothing: CI runs that, so a
// dependency the notices can't cover fails its pull request, not the release.
//
// Run after `bun install --frozen-lockfile` (it reads installed packages'
// license files) with Rust installed (`cargo tree` and `cargo metadata`).

import { bundledNotices } from "./tauriBundled";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import brand from "../brand.json";
import pkg from "../package.json";
import { cargoMetadata, cargoTree } from "./cargo";
import {
  type NoticePackage,
  EMBEDDED_NOTICES,
  embeddedNotice,
  installedCopy,
  licenseFilesIn,
  NESTED_NOTICES,
  NOTICES_FILE,
  noticesTarget,
  noticesText,
  STANDARD_TEXTS,
} from "./notices";
import { sbomDownloadsBuiltOn } from "./releaseFiles";
import {
  type BunLock,
  cargoChecksums,
  cargoComponents,
  installPath,
  npmComponents,
  slices,
} from "./sbom";

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

function fail(message: string): never {
  console.error(`make-notices: ${message}`);
  process.exit(1);
}

/** A package.json's repository or author, which may be a string or an object. */
const text = (v: unknown): string | undefined =>
  typeof v === "string"
    ? v
    : typeof v === "object" && v !== null && "url" in v
      ? String(v.url)
      : undefined;
const person = (v: unknown): string | undefined =>
  typeof v === "string"
    ? v
    : typeof v === "object" && v !== null && "name" in v
      ? String(v.name)
      : undefined;

/** An installed package's package.json, if it is installed. */
function manifest(key: string) {
  const path = join(installPath(key), "package.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
}

/** The license an installed package declares. */
function license(key: string): string | undefined {
  const m = manifest(key);
  if (typeof m?.license === "string") return m.license;
  if (typeof m?.license?.type === "string") return m.license.type;
  return undefined;
}

/** Bundled optional JavaScript packages not installed here, so not in this build. */
const skipped: string[] = [];

/**
 * The JavaScript packages bundled into the app (the same for every target).
 * A name and version can be installed in several places (nested under
 * different packages); any installed copy will do. An optional one that
 * isn't installed on this computer isn't in this build either, so it is
 * left out and listed; a required one that isn't installed stops the run.
 */
function javascriptPackages(): NoticePackage[] {
  const lock = Bun.JSONC.parse(readFileSync("bun.lock", "utf8")) as BunLock;
  const keys = new Map<string, string[]>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    keys.set(entry[0], [...(keys.get(entry[0]) ?? []), key]);
  }
  return npmComponents(lock, (key) => license(key)).flatMap((c): NoticePackage[] => {
    if (c.scope === "excluded") return [];
    const all = keys.get(`${c.name}@${c.version}`);
    if (all === undefined) fail(`${c.name} ${c.version} isn't in bun.lock`);
    const copy = installedCopy(all, (k) => manifest(k) !== undefined, c.scope);
    if (copy === "skip") {
      skipped.push(`${c.name} ${c.version}`);
      return [];
    }
    if (copy === "missing") fail(`${c.name} ${c.version} isn't installed: run bun install first`);
    const key = copy.key;
    const m = manifest(key);
    return [
      {
        kind: "JavaScript package",
        name: c.name,
        version: c.version,
        license: license(key),
        repository: text(m.repository),
        authors: [person(m.author)].filter((a): a is string => a !== undefined),
        files: licenseFilesIn(installPath(key)),
      },
    ];
  });
}

/**
 * The Rust crates linked into the app for `target`, as the bill of materials
 * picks them (both architectures' for a universal Mac build).
 */
function rustPackages(target: string): NoticePackage[] {
  const shipped = cargoComponents(
    slices(target).map((t) => cargoTree(t, "normal,no-proc-macro")),
    slices(target).map((t) => cargoTree(t, "normal,build")),
    cargoChecksums(readFileSync("Cargo.lock", "utf8")),
  ).filter((c) => c.scope === "required");
  const byKey = new Map(
    slices(target)
      .flatMap(cargoMetadata)
      .map((p) => [`${p.name} ${p.version}`, p]),
  );
  return shipped.map((c) => {
    const p = byKey.get(`${c.name} ${c.version}`);
    if (p === undefined) fail(`${c.name} ${c.version} isn't in cargo metadata for ${target}`);
    const folder = dirname(p.manifest_path);
    const files = licenseFilesIn(folder);
    // A license file the manifest names elsewhere in the package.
    if (p.license_file && !files.some((f) => f.name === p.license_file)) {
      const path = join(folder, p.license_file);
      if (existsSync(path)) files.push({ name: p.license_file, text: readFileSync(path, "utf8") });
    }
    // Notices written inside a source file (EMBEDDED_NOTICES).
    for (const e of EMBEDDED_NOTICES.filter((n) => n.crate === c.name)) {
      const path = join(folder, e.file);
      const notice = existsSync(path)
        ? embeddedNotice(readFileSync(path, "utf8"), e.marker)
        : undefined;
      if (notice === undefined) {
        fail(
          `${c.name} ${c.version}: can't find the notice "${e.marker}" in ${e.file}: find it, then update EMBEDDED_NOTICES in scripts/notices.ts`,
        );
      }
      files.push({ name: `${e.file} (${e.marker})`, text: notice });
    }
    // Notices the scan must have found (code compiled in under its own license).
    for (const nested of NESTED_NOTICES[c.name] ?? []) {
      if (!files.some((f) => f.name === nested)) {
        fail(
          `${c.name} ${c.version} no longer has ${nested}: find its notice, then update NESTED_NOTICES in scripts/notices.ts`,
        );
      }
    }
    return {
      kind: "Rust crate",
      name: c.name,
      version: c.version,
      license: p.license ?? undefined,
      repository: p.repository ?? undefined,
      authors: p.authors,
      files,
    };
  });
}

const standard = Object.fromEntries(
  STANDARD_TEXTS.map((id) => [
    id,
    readFileSync(fileURLToPath(new URL(`licenses/${id}.txt`, import.meta.url)), "utf8"),
  ]),
);

function make(target: string): string {
  const {
    text: notices,
    missing,
    clashes,
    unattributed,
  } = noticesText({
    app: brand.name,
    version: pkg.version,
    target,
    packages: [...rustPackages(target), ...javascriptPackages(), ...bundledNotices(target)],
    standard,
  });
  if (missing.length > 0) {
    fail(
      `no license text for ${target}:\n  ${missing.join("\n  ")}\nAdd the license's standard text to scripts/licenses/ (and STANDARD_TEXTS), or find the package's own.`,
    );
  }
  if (clashes.length > 0) {
    fail(
      `a license text for ${target} holds a line of 78 "=", which starts a group in the notices file, so the app would misread it:\n  ${clashes.join("\n  ")}\nChange the group line in scripts/notices.ts (RULE) and the app's reader (crates/core/src/notices.rs) together.`,
    );
  }
  if (unattributed.length > 0) {
    console.log(
      `make-notices: ${target}: ${unattributed.length} package(s) ship no license file and name no authors, so the notices point to their source for the copyright holders:\n  ${unattributed.join("\n  ")}`,
    );
  }
  return notices;
}

/** Stops the run unless the notices file at `path` was made for `target`. */
function verify(path: string, target: string) {
  if (!existsSync(path)) fail(`${path} is missing`);
  const made = noticesTarget(readFileSync(path, "utf8"));
  if (made !== target) {
    fail(`${path} was made for ${made ?? "no target it names"}, not ${target}: make it again`);
  }
  console.log(`make-notices: ${path} is for ${target}`);
}

try {
  const verifying = option("verify");
  if (verifying !== undefined) {
    // Before bundling (tauri.notices.conf.json's beforeBundleCommand), and on
    // a finished build in CI: the file is the one made for this target, not
    // another build's that wrote the same path meanwhile.
    const target = option("target") ?? process.env.TAURI_ENV_TARGET_TRIPLE;
    if (!target) fail("missing --target (or TAURI_ENV_TARGET_TRIPLE, which Tauri sets)");
    verify(verifying, target);
  } else if (process.argv.includes("--check")) {
    const downloads = sbomDownloadsBuiltOn(process.platform, process.arch);
    if (downloads.length === 0) fail(`no download is built on ${process.platform}`);
    for (const d of downloads) {
      const notices = make(d.target);
      console.log(`make-notices: ${d.target}: ${notices.length} characters, every package covered`);
    }
    if (skipped.length > 0) {
      console.log(
        `make-notices: optional packages not installed here, so not in a build made here:\n  ${[...new Set(skipped)].join("\n  ")}`,
      );
    }
  } else {
    const target = option("target") ?? process.env.TAURI_ENV_TARGET_TRIPLE;
    if (!target) fail("missing --target (or TAURI_ENV_TARGET_TRIPLE, which Tauri sets)");
    const out = option("out") ?? NOTICES_FILE;
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, make(target));
    console.log(`make-notices: wrote ${out} for ${target}`);
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
