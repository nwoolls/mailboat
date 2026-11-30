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

/** Where a build writes the notices, from the repository's root (bundled by `src-tauri/tauri.notices.conf.json`). */
export const NOTICES_FILE = "target/notices/THIRD-PARTY-NOTICES.txt";

/** One package built into the app, as found on disk. */
export type NoticePackage = {
  kind: "Rust crate" | "JavaScript package";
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
 * The licenses `scripts/licenses/` has a standard text for, in the order a
 * choice between them is made ("MIT OR Apache-2.0" takes MIT): the shortest
 * first, since any of the alternatives may be chosen.
 */
export const STANDARD_TEXTS = [
  "MIT",
  "ISC",
  "Zlib",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "MPL-2.0",
] as const;

/** Whether a file name at the top of a package is a license or notice file. */
export function isLicenseFile(name: string): boolean {
  return /^(?:un)?(?:licen[cs]e|copying|copyright|notice)(?:$|[-_.])/i.test(name);
}

type Expr =
  | { id: string }
  | { op: "AND" | "OR"; parts: Expr[] }
  | { with: string; license: string };

/** An SPDX expression as a tree, or undefined when it isn't one. */
function parse(expression: string): Expr | undefined {
  // Cargo's old form, "MIT/Apache-2.0", means either.
  const tokens = expression.replace(/\s*\/\s*/g, " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const id = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;
  const license = (): Expr | undefined => {
    if (tokens[at] === "(") {
      at++;
      const inner = orExpr();
      if (inner === undefined || tokens[at] !== ")") return undefined;
      at++;
      return inner;
    }
    const t = tokens[at];
    if (t === undefined || !id.test(t) || ["AND", "OR", "WITH"].includes(t)) return undefined;
    at++;
    if (tokens[at] === "WITH") {
      const exception = tokens[at + 1];
      if (exception === undefined || !id.test(exception)) return undefined;
      at += 2;
      return { with: exception, license: t };
    }
    return { id: t };
  };
  // AND binds tighter than OR, as SPDX says.
  const andExpr = (): Expr | undefined => {
    const parts = [license()];
    while (tokens[at] === "AND") {
      at++;
      parts.push(license());
    }
    if (parts.some((p) => p === undefined)) return undefined;
    return parts.length === 1 ? parts[0] : { op: "AND", parts: parts as Expr[] };
  };
  const orExpr = (): Expr | undefined => {
    const parts = [andExpr()];
    while (tokens[at] === "OR") {
      at++;
      parts.push(andExpr());
    }
    if (parts.some((p) => p === undefined)) return undefined;
    return parts.length === 1 ? parts[0] : { op: "OR", parts: parts as Expr[] };
  };
  const tree = orExpr();
  return tree !== undefined && at === tokens.length ? tree : undefined;
}

/** How much text a choice of standard texts prints: fewer first, then shorter ones. */
const rank = (ids: string[]) =>
  ids.length * 100 + Math.max(...ids.map((i) => (STANDARD_TEXTS as readonly string[]).indexOf(i)));

/**
 * The standard texts that cover a package without license files: every
 * license an AND needs, and for an OR the alternative that needs the
 * fewest, earliest in `STANDARD_TEXTS`. Undefined when no choice is covered
 * (an exception such as "WITH LLVM-exception", a license with no text here,
 * or a declared license that isn't an SPDX expression).
 */
export function standardTextsFor(expression: string | undefined): string[] | undefined {
  const tree = expression === undefined ? undefined : parse(expression);
  const cover = (e: Expr): string[] | undefined => {
    if ("with" in e) return undefined;
    if ("id" in e) return (STANDARD_TEXTS as readonly string[]).includes(e.id) ? [e.id] : undefined;
    const parts = e.parts.map(cover);
    if (e.op === "AND") {
      return parts.every((p) => p !== undefined)
        ? [...new Set(parts.flat() as string[])]
        : undefined;
    }
    const options = parts.filter((p): p is string[] => p !== undefined);
    return options.length === 0 ? undefined : options.toSorted((a, b) => rank(a) - rank(b))[0];
  };
  return tree === undefined ? undefined : cover(tree);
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
const THIN = "-".repeat(78);

/** Two copies of a text count as the same when only their spacing differs. */
const sameKey = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * The notices file, or the packages it can't cover. Each distinct license
 * text is printed once, under the list of packages that come with it, so the
 * many crates sharing, say, the Apache License's text don't repeat it; a text
 * with its own copyright line stays with its own package. A package with
 * several files (one per license it offers) is listed under each.
 */
export function noticesText(o: {
  app: string;
  version: string;
  target: string;
  packages: NoticePackage[];
  standard: Record<string, string>;
}): { text: string; missing: string[] } {
  const groups = new Map<string, { text: string; packages: string[] }>();
  const missing: string[] = [];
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
      texts = ids.map((id) => clean(o.standard[id]!));
      const by = p.authors?.length ? `; authors: ${p.authors.join(", ")}` : "";
      note = `\n    No license file in the package: the standard text of ${ids.join(" and ")}${by}`;
    }
    if (texts.length === 0) {
      missing.push(`${p.kind} ${p.name} ${p.version} (its license files are empty)`);
      continue;
    }
    const where = p.repository ? `\n    ${p.repository}` : "";
    const line = `  ${p.name} ${p.version} (${p.kind}), license: ${p.license ?? "see below"}${where}${note}`;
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
  return { text: `${[head, ...body].join("\n\n")}\n`, missing };
}
