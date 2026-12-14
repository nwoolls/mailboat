// The third-party notices that ship inside the app: every open-source
// package built into it, with the license text it comes with. MIT-style
// licenses ask for their notice to travel with copies, and the release's
// software bill of materials (`sbom.ts`) names each license but carries no
// text. `make-notices.ts` gathers the packages for one build target (the
// same ones the bill of materials marks as shipped) and writes the file;
// this file is the logic, tested in `notices.test.ts`.
//
// A package that ships no license file gets the standard text of its
// license, from `scripts/licenses/` (SPDX's license list, see the README
// there), with the authors its manifest names. One whose license has no
// standard text there stops the build, naming the package.

import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Where a build writes the notices, from the repository's root (bundled by `src-tauri/tauri.notices.conf.json`). */
export const NOTICES_FILE = "target/notices/THIRD-PARTY-NOTICES.txt";

/**
 * Notices below the top of a package that the scan (`isLicensePath`) must
 * find, so a crate update that moves one stops the build instead of
 * dropping it: each carries code or data compiled into the app under its
 * own license. SQLite3 Multiple Ciphers' C source in `sqlite3mc-src`
 * (`COMPILED_IN` in `sbom.ts`; the file at its top is the Rust wrapper's),
 * the Unicode data tables in `regex-syntax`, and the Fiat code `aws-lc-sys`
 * compiles into libcrypto.
 */
export const NESTED_NOTICES: Record<string, string[]> = {
  "sqlite3mc-src": ["sqlite3mc/LICENSE"],
  "regex-syntax": ["src/unicode_tables/LICENSE-UNICODE"],
  "aws-lc-sys": ["aws-lc/third_party/fiat/LICENSE"],
};

/**
 * Notices written inside a source file rather than in a file of their own,
 * which no scan of file names finds: each is the comment that opens with
 * `marker`, cut from `file` in the package as it ships. SQLite3 Multiple
 * Ciphers' amalgamation compiles in a SHA-2 implementation whose BSD-style
 * license asks for its notice in binary distributions. (Its other notices,
 * for an MD5 and an Argon2 implementation, are public-domain dedications
 * that ask for nothing.) A marker that can't be found stops the build.
 */
export const EMBEDDED_NOTICES: { crate: string; file: string; marker: string }[] = [
  {
    crate: "sqlite3mc-src",
    file: "sqlite3mc/sqlite3mc_amalgamation.c",
    marker: "FIPS 180-2 SHA-224/256/384/512 implementation",
  },
];

/**
 * The comment holding `marker` in C source, as plain text (its `/*`, `*\/`
 * and leading ` * ` gone), or undefined if there is none.
 */
export function embeddedNotice(source: string, marker: string): string | undefined {
  const at = source.indexOf(marker);
  if (at === -1) return undefined;
  const start = source.lastIndexOf("/*", at);
  const end = source.indexOf("*/", at);
  if (start === -1 || end === -1 || source.slice(start, at).includes("*/")) return undefined;
  return source
    .slice(start + 2, end)
    .split("\n")
    .map((line) => line.replace(/^\s*\* ?/, "").trimEnd())
    .join("\n")
    .trim();
}

/**
 * The license and notice files in a package's folder, at any depth
 * (`isLicensePath`), by path from the folder with `/`. The walk skips
 * symbolic links, so it never leaves the package or loops, and never
 * enters `node_modules`, `target` or `.git`.
 */
export function licenseFilesIn(folder: string): { name: string; text: string }[] {
  if (!existsSync(folder)) return [];
  const found: { name: string; text: string }[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isSymbolicLink() || lstatSync(join(dir, entry.name)).isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!["node_modules", "target", ".git"].includes(entry.name)) {
          walk(join(dir, entry.name), `${path}/`);
        }
      } else if (entry.isFile() && isLicensePath(path)) {
        found.push({ name: path, text: readFileSync(join(dir, entry.name), "utf8") });
      }
    }
  };
  walk(folder, "");
  return found;
}

/** The target a notices file was made for, from its first line, or undefined. */
export function noticesTarget(text: string): string | undefined {
  return /^Third-party notices for .* \(([^()\s]+)\)$/m.exec(text.split("\n", 1)[0] ?? "")?.[1];
}

/** One package built into the app, as found on disk. */
/**
 * The kinds a package line can name. The app's reader
 * (`crates/core/src/notices.rs`, `package_line`) accepts these and no
 * other, and rejects the whole list on any other (a test checks it knows
 * each).
 */
export const PACKAGE_KINDS = ["Rust crate", "JavaScript package", "Prebuilt library"] as const;

export type NoticePackage = {
  kind: (typeof PACKAGE_KINDS)[number];
  name: string;
  version: string;
  /** The license its manifest declares (an SPDX expression, as a rule). */
  license?: string;
  repository?: string;
  authors?: string[];
  /** The license files at the top of the package, by file name. */
  files: { name: string; text: string }[];
};

/**
 * The licenses `scripts/licenses/` has a standard text for, in the fixed
 * order a choice between them is made ("MIT OR Apache-2.0" and "ISC OR
 * MIT" both take MIT), since any of the alternatives may be chosen.
 */
export const STANDARD_TEXTS = [
  "MIT",
  "ISC",
  "Zlib",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "MPL-2.0",
  "BSL-1.0",
] as const;

/** Whether a file name at the top of a package is a license or notice file. */
export function isLicenseFile(name: string): boolean {
  return (
    (/^(?:un)?(?:licen[cs]e|copying|copyright|notice)(?:$|[-_.])/i.test(name) ||
      // THIRD_PARTY_LICENSES.md, THIRD-PARTY-NOTICES, CopyrightNotice.txt.
      /^third[-_ ]?party(?:$|[-_. ])/i.test(name) ||
      /^copyright[-_ ]?notice(?:$|[-_.])/i.test(name)) &&
    // Source files named after the topic (`copying.rs`), not notices.
    !/\.(?:rs|c|h|cc|cpp|hpp|go|py|js|mjs|cjs|ts|tsx|jsx|json|toml|ya?ml|sh|html?|css)$/i.test(name)
  );
}

/**
 * Whether a path inside a package (with `/`) is a license or notice file to
 * carry: one at any depth, since bundled code keeps its notice beside it
 * (`regex-syntax`'s Unicode tables, `aws-lc`'s third-party code), but not
 * inside another package (`node_modules`) or a build's output (`target`).
 */
export function isLicensePath(path: string): boolean {
  const parts = path.split("/");
  return (
    isLicenseFile(parts.at(-1) ?? "") &&
    !parts.slice(0, -1).some((p) => p === "node_modules" || p === "target" || p === ".git")
  );
}

/**
 * Which installed copy of a JavaScript package to read: the first of its
 * lock keys that is installed. An optional package with none isn't in a
 * build made on this computer ("skip"); a required one with none is an
 * error ("missing").
 */
export function installedCopy(
  keys: string[],
  isInstalled: (key: string) => boolean,
  scope: "required" | "optional",
): { key: string } | "skip" | "missing" {
  const key = keys.find(isInstalled);
  if (key !== undefined) return { key };
  return scope === "optional" ? "skip" : "missing";
}

type Expr =
  | { id: string }
  | { op: "AND" | "OR"; parts: Expr[] }
  | { with: string; license: string };

/** The words SPDX's grammar keeps for itself, which can't stand for a license. */
const KEYWORDS = new Set(["AND", "OR", "WITH"]);
/** A license or exception ID: `MIT`, `LicenseRef-x`, `DocumentRef-y:LicenseRef-x`. */
const ID = /^(?:DocumentRef-[A-Za-z0-9.-]+:)?[A-Za-z0-9][A-Za-z0-9.+-]*$/;
const isId = (t: string | undefined): t is string =>
  t !== undefined && !KEYWORDS.has(t) && ID.test(t);

/**
 * An SPDX expression as a tree, or undefined when it doesn't follow SPDX's
 * grammar (`https://spdx.github.io/spdx-spec/v2.3/SPDX-license-expressions/`):
 * IDs, `WITH` an exception, `AND` binding tighter than `OR`, parentheses.
 */
function parse(expression: string): Expr | undefined {
  // Cargo's old form, "MIT/Apache-2.0", means either.
  const tokens = expression.replace(/\s*\/\s*/g, " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const license = (): Expr | undefined => {
    if (tokens[at] === "(") {
      at++;
      const inner = orExpr();
      if (inner === undefined || tokens[at] !== ")") return undefined;
      at++;
      return inner;
    }
    const t = tokens[at];
    if (!isId(t)) return undefined;
    at++;
    if (tokens[at] === "WITH") {
      const exception = tokens[at + 1];
      if (!isId(exception)) return undefined;
      at += 2;
      return { with: exception, license: t };
    }
    return { id: t };
  };
  const joined = (op: "AND" | "OR", next: () => Expr | undefined) => (): Expr | undefined => {
    const parts = [next()];
    while (tokens[at] === op) {
      at++;
      parts.push(next());
    }
    if (parts.some((p) => p === undefined)) return undefined;
    return parts.length === 1 ? parts[0] : { op, parts: parts as Expr[] };
  };
  const andExpr = joined("AND", license);
  const orExpr = joined("OR", andExpr);
  const tree = orExpr();
  return tree !== undefined && at === tokens.length ? tree : undefined;
}

/**
 * How a choice of standard texts ranks: fewer texts first, then by the
 * latest text it needs in `STANDARD_TEXTS`'s fixed order (MIT before ISC,
 * though ISC's text is shorter). Ties keep the expression's order.
 */
const rank = (ids: string[]) =>
  ids.length * 100 + Math.max(...ids.map((i) => (STANDARD_TEXTS as readonly string[]).indexOf(i)));

/**
 * The standard texts that cover a package without license files: every
 * license an AND needs, any one alternative of an OR, and of all the
 * combinations that satisfy the whole expression, the one that prints the
 * fewest texts, earliest in `STANDARD_TEXTS` ("(MIT OR BSD-3-Clause) AND
 * BSD-3-Clause" is BSD-3-Clause alone). Undefined when no combination is
 * covered (an exception such as "WITH LLVM-exception", a license with no
 * text here), or when the declared license isn't an SPDX expression at all.
 */
export function standardTextsFor(expression: string | undefined): string[] | undefined {
  const tree = expression === undefined ? undefined : parse(expression);
  if (tree === undefined) return undefined;
  // Every combination of covered licenses that satisfies `e`, each once.
  const choices = (e: Expr): string[][] => {
    if ("with" in e) return [];
    if ("id" in e) return (STANDARD_TEXTS as readonly string[]).includes(e.id) ? [[e.id]] : [];
    const parts = e.parts.map(choices);
    if (e.op === "OR") return parts.flat();
    return parts.reduce<string[][]>(
      (sofar, options) => sofar.flatMap((a) => options.map((b) => [...new Set([...a, ...b])])),
      [[]],
    );
  };
  const all = choices(tree).map((ids) =>
    ids.toSorted(
      (a, b) =>
        (STANDARD_TEXTS as readonly string[]).indexOf(a) -
        (STANDARD_TEXTS as readonly string[]).indexOf(b),
    ),
  );
  return all.length === 0 ? undefined : all.toSorted((a, b) => rank(a) - rank(b))[0];
}

/** A text as it is printed: line endings made plain, blank edges gone. */
function clean(text: string): string {
  return text
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

const RULE = "=".repeat(78);
/** A manifest's field on one line: the file's layout gives each a line of its own. */
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const THIN = "-".repeat(78);

/** Two copies of a text count as the same when only their spacing differs. */
const sameKey = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The notices file, or the packages it can't cover (`missing`) or can't
 * print (`clashes`). Each distinct license
 * text is printed once, under the list of packages that come with it, so the
 * many crates sharing, say, the Apache License's text don't repeat it; a text
 * with its own copyright line stays with its own package. A package with
 * several files (one per license it offers) is listed under each.
 *
 * A line of exactly 78 `=` starts a group, and the app reads the file back
 * by those lines (`mail_core::notices`, Settings → General → Open-source
 * licenses). A license text holding one would be read as two, so it is
 * refused (`clashes`) and the build stops, naming the package.
 */
export function noticesText(o: {
  app: string;
  version: string;
  target: string;
  packages: NoticePackage[];
  standard: Record<string, string>;
}): { text: string; missing: string[]; clashes: string[]; unattributed: string[] } {
  const groups = new Map<string, { text: string; packages: string[] }>();
  const missing: string[] = [];
  const clashes: string[] = [];
  const unattributed: string[] = [];
  const sorted = o.packages.toSorted(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version) ||
      a.kind.localeCompare(b.kind),
  );
  for (const p of sorted) {
    let texts: string[];
    let note = "";
    if (p.files.length > 0) {
      texts = p.files
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map((f) => clean(f.text))
        .filter((t) => t !== "");
    } else {
      const ids = standardTextsFor(p.license);
      if (ids === undefined || ids.some((id) => o.standard[id] === undefined)) {
        missing.push(`${p.kind} ${p.name} ${p.version} (${p.license ?? "no license declared"})`);
        continue;
      }
      texts = ids.map((id) => clean(o.standard[id]!)).filter((t) => t !== "");
      let by = `; authors: ${p.authors?.map(oneLine).join(", ")}`;
      if (!p.authors?.length) {
        // Nothing in the package says who holds the copyright: say so,
        // and where its source (and so its holders) can be found.
        by = `; the package names no authors: its copyright holders are those of ${p.repository ? oneLine(p.repository) : "its published source"}`;
        unattributed.push(`${p.kind} ${p.name} ${p.version}`);
      }
      note = `\n    No license file in the package: the standard text of ${ids.join(" and ")}${by}`;
    }
    if (texts.length === 0) {
      const empty =
        p.files.length > 0 ? "its license files are empty" : "its standard text is empty";
      missing.push(`${p.kind} ${p.name} ${p.version} (${empty})`);
      continue;
    }
    if (texts.some((t) => t.split("\n").includes(RULE))) {
      clashes.push(`${p.kind} ${p.name} ${p.version}`);
      continue;
    }
    const repository = p.repository ? oneLine(p.repository) : "";
    const where = repository ? `\n    ${repository}` : "";
    // A blank declared license reads as none (the app's reader needs one).
    const license = p.license?.trim() ? oneLine(p.license) : "see below";
    const line = `  ${oneLine(p.name)} ${oneLine(p.version)} (${p.kind}), license: ${license}${where}${note}`;
    for (const text of texts) {
      const key = sameKey(text);
      const group = groups.get(key) ?? { text, packages: [] };
      if (!group.packages.includes(line)) group.packages.push(line);
      groups.set(key, group);
    }
  }
  const head = [
    `Third-party notices for ${o.app} ${o.version} (${o.target})`,
    "",
    `${o.app} is free software, under the GNU General Public License, version 3 only.`,
    "It is built with the open-source packages listed below. Each list of packages",
    "is followed by a license text they come with; a package that offers several",
    "licenses, or ships several license files, is listed under each of them.",
  ].join("\n");
  const body = [...groups.values()].map((g) => [RULE, ...g.packages, THIN, g.text].join("\n"));
  return { text: `${[head, ...body].join("\n\n")}\n`, missing, clashes, unattributed };
}
