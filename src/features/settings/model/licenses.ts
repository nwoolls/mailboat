import type { NoticePackage, Notices, PackageKind } from "../../../platform/tauri/bindings";

/**
 * Settings → General → Open-source licenses: the sheet's logic. The notices
 * come from Rust (`mail_core::notices`) as packages and the license texts
 * they point to; this names the texts, searches, and lists the packages
 * under each text.
 */

/** A sentence as a pattern that allows any line breaks and spacing between its words. */
const sentence = (words: string) =>
  new RegExp(
    words
      .split(" ")
      .map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
      .join("\\s+"),
    "i",
  );

/**
 * A license text's name, from how the license itself starts: its title at
 * the very top, or (for the short licenses, which open with a copyright
 * line) its first sentence near the top. Each pattern only looks at the
 * start, so a note that merely mentions a license ("licensed under the
 * Apache License or MIT") isn't named after it.
 */
const NAMES: { pattern: RegExp; within: number; name: string }[] = [
  { pattern: /^\s*Apache License\s+Version 2\.0/i, within: 200, name: "Apache License 2.0" },
  {
    pattern: /^\s*Mozilla Public License,? Version 2\.0/i,
    within: 100,
    name: "Mozilla Public License 2.0",
  },
  {
    pattern: sentence(
      "This Source Code Form is subject to the terms of the Mozilla Public License",
    ),
    within: 300,
    name: "Mozilla Public License 2.0",
  },
  {
    pattern: /UNICODE LICENSE V3|UNICODE, INC\. LICENSE AGREEMENT/i,
    within: 300,
    name: "Unicode License",
  },
  { pattern: /^\s*This is free and unencumbered software/i, within: 100, name: "The Unlicense" },
  { pattern: /^\s*Boost Software License/i, within: 100, name: "Boost Software License" },
  {
    pattern: /^\s*Creative Commons Legal Code\s+CC0 1\.0 Universal/i,
    within: 100,
    name: "CC0 1.0",
  },
  { pattern: /^\s*(?:The )?MIT License/i, within: 100, name: "MIT License" },
  {
    pattern: sentence(
      "Permission is hereby granted, free of charge, to any person obtaining a copy",
    ),
    within: 1200,
    name: "MIT License",
  },
  { pattern: /^\s*ISC License/i, within: 100, name: "ISC License" },
  // ISC grants on condition that the notice is kept; the Zero-Clause BSD
  // License opens with the same grant and no condition.
  {
    // Older copies say "and distribute", without "/or".
    pattern:
      /Permission\s+to\s+use,\s+copy,\s+modify,\s+and(?:\/or)?\s+distribute\s+this\s+software\s+for\s+any\s+purpose\s+with\s+or\s+without\s+fee\s+is\s+hereby\s+granted,\s+provided\s+that\s+the\s+above\s+copyright\s+notice/i,
    within: 1200,
    name: "ISC License",
  },
  {
    pattern: sentence("Permission to use, copy, modify, and/or distribute this software"),
    within: 1200,
    name: "Zero-Clause BSD License",
  },
  {
    pattern: /provided\s+['‘’]as-is['‘’],\s+without\s+any\s+express\s+or\s+implied\s+warranty/i,
    within: 1200,
    name: "zlib License",
  },
  {
    pattern: sentence("Redistribution and use in source and binary forms"),
    within: 1200,
    name: "BSD License",
  },
];

/** A text that starts as none of the licenses above: a notice, a copyright note, a summary. */
export const OTHER_TEXT = "Notice";

/**
 * The name to show for a license text: the license it starts as, or
 * "Notice". Only a label: the text below it is what counts.
 */
export function licenseName(text: string): string {
  // A license copied from a source file keeps its comment markers at the
  // start of each line (`// `, `# `, ` * `); without them the sentences read whole.
  const plain = text.replace(/^[ \t]*(?:\/\/+|#+|\*+)[ \t]?/gm, "");
  for (const { pattern, within, name } of NAMES) {
    if (pattern.test(plain.slice(0, within))) return name;
  }
  return OTHER_TEXT;
}

export const kindName = (kind: PackageKind): string =>
  kind === "rust" ? "Rust crate" : "JavaScript package";

export const kindShort = (kind: PackageKind): string => (kind === "rust" ? "Rust" : "JavaScript");

const fold = (s: string) => s.trim().toLowerCase();

/** The packages whose name or declared license holds the search, as listed. */
export function searchPackages(notices: Notices, query: string): number[] {
  const q = fold(query);
  return notices.packages.flatMap((p, i) =>
    q === "" || p.name.toLowerCase().includes(q) || p.license.toLowerCase().includes(q) ? [i] : [],
  );
}

/** One license text, with its name and the packages that come with it (indexes into `packages`). */
export type LicenseText = { index: number; name: string; packages: number[] };

/** Every license text, in the file's order, with its name and packages. */
export function licenseTexts(notices: Notices): LicenseText[] {
  const texts: LicenseText[] = notices.texts.map((text, index) => ({
    index,
    name: licenseName(text),
    packages: [],
  }));
  notices.packages.forEach((p, i) => {
    for (const t of p.texts) texts[t]?.packages.push(i);
  });
  return texts;
}

/** The texts whose name, or one of whose packages' names, holds the search. */
export function searchTexts(notices: Notices, texts: LicenseText[], query: string): LicenseText[] {
  const q = fold(query);
  if (q === "") return texts;
  return texts.filter(
    (t) =>
      t.name.toLowerCase().includes(q) ||
      t.packages.some((i) => notices.packages[i]?.name.toLowerCase().includes(q)),
  );
}

/** The other packages that come with the same text as `pkg`. */
export function sharing(texts: LicenseText[], text: number, pkg: number): number[] {
  return (texts[text]?.packages ?? []).filter((i) => i !== pkg);
}

/** How many packages of each kind, and how many distinct texts. */
export function counts(notices: Notices): { rust: number; javascript: number; texts: number } {
  const rust = notices.packages.filter((p: NoticePackage) => p.kind === "rust").length;
  return { rust, javascript: notices.packages.length - rust, texts: notices.texts.length };
}

/**
 * The tab names for one package's texts: each text's name, numbered where
 * two of its texts share one ("MIT License 1", "MIT License 2"), so the
 * tabs can be told apart.
 */
export function tabLabels(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    if (names.filter((n) => n === name).length === 1) return name;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return `${name} ${n}`;
  });
}

/** "1 package", "12 packages". */
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
