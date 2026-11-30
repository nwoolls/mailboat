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

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import brand from "../brand.json";
import pkg from "../package.json";
import { cargoMetadata, cargoTree } from "./cargo";
import {
  type NoticePackage,
  isLicenseFile,
  NOTICES_FILE,
  noticesText,
  STANDARD_TEXTS,
} from "./notices";
import { sbomDownloadsBuiltOn } from "./releaseFiles";
import { type BunLock, cargoChecksums, cargoComponents, installPath, npmComponents } from "./sbom";

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

function fail(message: string): never {
  console.error(`make-notices: ${message}`);
  process.exit(1);
}

/** The license and notice files at the top of a package's folder. */
function licenseFiles(folder: string): NoticePackage["files"] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => isLicenseFile(name) && statSync(join(folder, name)).isFile())
    .map((name) => ({ name, text: readFileSync(join(folder, name), "utf8") }));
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

/** The JavaScript packages bundled into the app (the same for every target). */
function javascriptPackages(): NoticePackage[] {
  const lock = Bun.JSONC.parse(readFileSync("bun.lock", "utf8")) as BunLock;
  const keys = new Map<string, string>();
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (!keys.has(entry[0])) keys.set(entry[0], key);
  }
  return npmComponents(lock, license)
    .filter((c) => c.scope !== "excluded")
    .map((c) => {
      const key = keys.get(`${c.name}@${c.version}`);
      if (key === undefined) fail(`${c.name} ${c.version} isn't in bun.lock`);
      const m = manifest(key);
      if (m === undefined) fail(`${c.name} ${c.version} isn't installed: run bun install first`);
      return {
        kind: "JavaScript package",
        name: c.name,
        version: c.version,
        license: license(key),
        repository: text(m.repository),
        authors: [person(m.author)].filter((a): a is string => a !== undefined),
        files: licenseFiles(installPath(key)),
      };
    });
}

/** The Rust crates linked into the app for `target`, as the bill of materials picks them. */
function rustPackages(target: string): NoticePackage[] {
  const shipped = cargoComponents(
    [cargoTree(target, "normal,no-proc-macro")],
    [cargoTree(target, "normal,build")],
    cargoChecksums(readFileSync("Cargo.lock", "utf8")),
  ).filter((c) => c.scope === "required");
  const byKey = new Map(cargoMetadata(target).map((p) => [`${p.name} ${p.version}`, p]));
  return shipped.map((c) => {
    const p = byKey.get(`${c.name} ${c.version}`);
    if (p === undefined) fail(`${c.name} ${c.version} isn't in cargo metadata for ${target}`);
    const folder = dirname(p.manifest_path);
    const files = licenseFiles(folder);
    // A license file the manifest names elsewhere in the package.
    if (p.license_file && !files.some((f) => f.name === p.license_file)) {
      const path = join(folder, p.license_file);
      if (existsSync(path)) files.push({ name: p.license_file, text: readFileSync(path, "utf8") });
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
  const { text: notices, missing } = noticesText({
    app: brand.name,
    version: pkg.version,
    target,
    packages: [...rustPackages(target), ...javascriptPackages()],
    standard,
  });
  if (missing.length > 0) {
    fail(
      `no license text for ${target}:\n  ${missing.join("\n  ")}\nAdd the license's standard text to scripts/licenses/ (and STANDARD_TEXTS), or find the package's own.`,
    );
  }
  return notices;
}

try {
  if (process.argv.includes("--check")) {
    const downloads = sbomDownloadsBuiltOn(process.platform, process.arch);
    if (downloads.length === 0) fail(`no download is built on ${process.platform}`);
    for (const d of downloads) {
      const notices = make(d.target);
      console.log(`make-notices: ${d.target}: ${notices.length} characters, every package covered`);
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
