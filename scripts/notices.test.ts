import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isLicenseFile,
  type NoticePackage,
  NOTICES_FILE,
  noticesText,
  STANDARD_TEXTS,
  standardTextsFor,
} from "./notices";

// Made-up packages and texts throughout.
const STANDARD = Object.fromEntries(STANDARD_TEXTS.map((id) => [id, `The ${id} standard text.`]));

const pkg = (over: Partial<NoticePackage>): NoticePackage => ({
  kind: "Rust crate",
  name: "alpha",
  version: "1.0.0",
  license: "MIT",
  files: [],
  ...over,
});

const make = (packages: NoticePackage[]) =>
  noticesText({ app: "App", version: "0.1.0", target: "x-test", packages, standard: STANDARD });

describe("isLicenseFile", () => {
  it("knows the usual names, and not files that only start the same", () => {
    for (const name of [
      "LICENSE",
      "LICENSE.md",
      "LICENSE-MIT",
      "LICENSE_APACHE",
      "license.txt",
      "LICENCE",
      "COPYING",
      "COPYRIGHT",
      "NOTICE",
      "UNLICENSE",
    ]) {
      expect(isLicenseFile(name), name).toBe(true);
    }
    for (const name of ["README.md", "licensed.rs", "noticeboard.txt", "Cargo.toml"]) {
      expect(isLicenseFile(name), name).toBe(false);
    }
  });
});

describe("standardTextsFor", () => {
  it("takes the one license, or the shortest choice of an OR", () => {
    expect(standardTextsFor("MPL-2.0")).toEqual(["MPL-2.0"]);
    expect(standardTextsFor("Apache-2.0 OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("Zlib OR Apache-2.0 OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("MIT/Apache-2.0")).toEqual(["MIT"]);
  });

  it("needs every license of an AND, and AND binds tighter than OR", () => {
    expect(standardTextsFor("(Apache-2.0 OR MIT) AND BSD-3-Clause")).toEqual([
      "MIT",
      "BSD-3-Clause",
    ]);
    expect(standardTextsFor("MPL-2.0 AND MIT OR ISC")).toEqual(["ISC"]);
  });

  it("covers nothing it has no text for: an exception, an unknown license, not SPDX at all", () => {
    expect(standardTextsFor("Apache-2.0 WITH LLVM-exception")).toBeUndefined();
    expect(standardTextsFor("Apache-2.0 WITH LLVM-exception OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("Unicode-3.0")).toBeUndefined();
    expect(standardTextsFor("MIT AND Unicode-3.0")).toBeUndefined();
    expect(standardTextsFor("SEE LICENSE IN LICENSE.md")).toBeUndefined();
    expect(standardTextsFor("(MIT")).toBeUndefined();
    expect(standardTextsFor(undefined)).toBeUndefined();
  });

  it("has a standard text in scripts/licenses/ for each license it names", () => {
    for (const id of STANDARD_TEXTS) {
      const text = readFileSync(resolve(__dirname, "licenses", `${id}.txt`), "utf8");
      expect(text.length, id).toBeGreaterThan(200);
    }
  });
});

describe("noticesText", () => {
  it("prints a package's own license files, sorted by file name", () => {
    const { text, missing } = make([
      pkg({
        files: [
          { name: "LICENSE-MIT", text: "Copyright (c) Maya Chen\r\nMIT terms.\r\n" },
          { name: "LICENSE-APACHE", text: "Apache terms." },
        ],
        license: "MIT OR Apache-2.0",
        repository: "https://example.com/alpha",
      }),
    ]);
    expect(missing).toEqual([]);
    expect(text).toContain("Third-party notices for App 0.1.0 (x-test)");
    expect(text).toContain("alpha 1.0.0 (Rust crate), license: MIT OR Apache-2.0");
    expect(text).toContain("https://example.com/alpha");
    expect(text.indexOf("Apache terms.")).toBeLessThan(text.indexOf("MIT terms."));
    // Windows line endings made plain.
    expect(text).toContain("Copyright (c) Maya Chen\nMIT terms.");
    expect(text).not.toContain("\r");
    // The standard text isn't used when the package has its own.
    expect(text).not.toContain("standard text.");
  });

  it("prints a shared text once, under every package that comes with it", () => {
    const apache = "Apache terms,\nwith its own   spacing.";
    const { text } = make([
      pkg({ name: "beta", files: [{ name: "LICENSE", text: apache }] }),
      pkg({
        name: "alpha",
        files: [{ name: "LICENSE", text: "Apache terms, with its own spacing." }],
      }),
      pkg({
        name: "gamma",
        kind: "JavaScript package",
        files: [
          { name: "LICENSE-APACHE", text: apache },
          { name: "LICENSE-MIT", text: "Copyright (c) Priya Raman. MIT terms." },
        ],
      }),
    ]);
    expect(text.match(/Apache terms/g)).toHaveLength(1);
    const group = text.slice(0, text.indexOf("Apache terms"));
    for (const name of ["alpha", "beta", "gamma"]) expect(group).toContain(`  ${name} 1.0.0`);
    // gamma's own copyright line keeps its own group.
    expect(text).toContain("Copyright (c) Priya Raman. MIT terms.");
    // Sorted by name, so the file is the same from one build to the next.
    expect(group.indexOf("alpha")).toBeLessThan(group.indexOf("beta"));
  });

  it("falls back to the standard text, saying so and naming the authors", () => {
    const { text, missing } = make([
      pkg({ license: "Zlib OR Apache-2.0 OR MIT", authors: ["Jordan Park <jordan@x.example>"] }),
    ]);
    expect(missing).toEqual([]);
    expect(text).toContain("The MIT standard text.");
    expect(text).toContain(
      "No license file in the package: the standard text of MIT; authors: Jordan Park <jordan@x.example>",
    );
  });

  it("lists the packages it can't cover instead of leaving them out quietly", () => {
    const { missing } = make([
      pkg({ name: "alpha", license: "Unicode-3.0" }),
      pkg({ name: "beta", license: undefined }),
      pkg({ name: "gamma", files: [{ name: "LICENSE", text: "  \n" }] }),
      pkg({ name: "delta", license: "MIT" }),
    ]);
    expect(missing).toEqual([
      "Rust crate alpha 1.0.0 (Unicode-3.0)",
      "Rust crate beta 1.0.0 (no license declared)",
      "Rust crate gamma 1.0.0 (its license files are empty)",
    ]);
  });

  it("is the same whatever order the packages come in", () => {
    const packages = [
      pkg({ name: "beta", files: [{ name: "LICENSE", text: "B." }] }),
      pkg({ name: "alpha", files: [{ name: "LICENSE", text: "A." }] }),
    ];
    expect(make(packages).text).toBe(make(packages.toReversed()).text);
  });
});

describe("the builds", () => {
  const read = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

  it("bundle the file the script writes, after the usual frontend build", () => {
    const base = JSON.parse(read("src-tauri/tauri.conf.json"));
    const overlay = JSON.parse(read("src-tauri/tauri.notices.conf.json"));
    expect(overlay.build.beforeBuildCommand).toBe(
      `${base.build.beforeBuildCommand} && bun scripts/make-notices.ts`,
    );
    expect(overlay.bundle.resources).toEqual({
      [`../${NOTICES_FILE}`]: "THIRD-PARTY-NOTICES.txt",
    });
  });

  it("every release and test build makes and bundles the notices", () => {
    for (const path of [".github/workflows/release.yml", ".github/workflows/build.yml"]) {
      const builds = read(path)
        .split("\n")
        .filter((line) => line.includes("bun tauri build"));
      expect(builds.length, path).toBeGreaterThan(0);
      for (const line of builds) {
        expect(line, path).toContain("--config src-tauri/tauri.notices.conf.json");
      }
    }
    // The Windows installers are built by scripts/windows.sh, which starts
    // its extra config with the notices.
    const windows = read("scripts/windows.sh");
    expect(windows).toContain("extra_config=(--config src-tauri/tauri.notices.conf.json)");
    expect(windows).not.toMatch(/^\s*extra_config=\(\)/m);
  });
});
