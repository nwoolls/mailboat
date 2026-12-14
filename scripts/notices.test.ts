import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  embeddedNotice,
  installedCopy,
  isLicenseFile,
  isLicensePath,
  licenseFilesIn,
  type NoticePackage,
  NOTICES_FILE,
  noticesTarget,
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

describe("isLicensePath", () => {
  it("finds notices at any depth, not source files or other packages' files", () => {
    expect(isLicensePath("LICENSE")).toBe(true);
    expect(isLicensePath("src/unicode_tables/LICENSE-UNICODE")).toBe(true);
    expect(isLicensePath("aws-lc/third_party/fiat/LICENSE")).toBe(true);
    expect(isLicensePath("src/copying.rs")).toBe(false);
    expect(isLicensePath("lib/license.js")).toBe(false);
    expect(isLicensePath("node_modules/other/LICENSE")).toBe(false);
    expect(isLicensePath("target/debug/LICENSE")).toBe(false);
  });
});

describe("isLicenseFile, other names notices go by", () => {
  it("reads third-party and copyright-notice files too", () => {
    for (const name of [
      "THIRD_PARTY_LICENSES.md",
      "THIRD-PARTY-NOTICES",
      "THIRD_PARTY",
      "CopyrightNotice.txt",
    ]) {
      expect(isLicenseFile(name), name).toBe(true);
    }
    expect(isLicenseFile("third_party_tests.rs")).toBe(false);
  });
});

describe("licenseFilesIn", () => {
  it("walks the package without following links or entering other packages", () => {
    const root = mkdtempSync(join(tmpdir(), "notices-walk-"));
    try {
      const folder = join(root, "pkg");
      mkdirSync(join(folder, "src/tables"), { recursive: true });
      mkdirSync(join(folder, "node_modules/inner"), { recursive: true });
      mkdirSync(join(root, "sibling"));
      writeFileSync(join(folder, "LICENSE"), "top");
      writeFileSync(join(folder, "src/tables/LICENSE-DATA"), "nested");
      writeFileSync(join(folder, "node_modules/inner/LICENSE"), "another package");
      writeFileSync(join(root, "sibling/LICENSE"), "outside");
      // A link out of the package, and a loop.
      symlinkSync(join(root, "sibling"), join(folder, "alias"));
      symlinkSync(folder, join(folder, "src/loop"));
      expect(
        licenseFilesIn(folder)
          .map((f) => f.name)
          .toSorted(),
      ).toEqual(["LICENSE", "src/tables/LICENSE-DATA"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("embeddedNotice", () => {
  it("cuts the comment holding the marker out of C source", () => {
    const source = [
      "int a;",
      "/* not this one */",
      "/*",
      " * Made-up hash implementation",
      " *",
      " * Copyright (C) 2020 Maya Chen",
      " * Redistributions must keep this notice.",
      " */",
      "int b;",
    ].join("\n");
    expect(embeddedNotice(source, "Made-up hash implementation")).toBe(
      "Made-up hash implementation\n\nCopyright (C) 2020 Maya Chen\nRedistributions must keep this notice.",
    );
    expect(embeddedNotice(source, "Not there")).toBeUndefined();
    // Text outside any comment isn't a notice.
    expect(embeddedNotice(source, "int b;")).toBeUndefined();
  });
});

describe("installedCopy", () => {
  const installed = new Set(["b/x", "x"]);
  const isInstalled = (k: string) => installed.has(k);
  it("reads the first installed copy, whichever key it is", () => {
    expect(installedCopy(["a/x", "b/x", "x"], isInstalled, "required")).toEqual({ key: "b/x" });
  });
  it("leaves out an optional package that isn't installed, and stops on a required one", () => {
    expect(installedCopy(["a/x"], isInstalled, "optional")).toBe("skip");
    expect(installedCopy(["a/x"], isInstalled, "required")).toBe("missing");
  });
});

describe("standardTextsFor", () => {
  it("takes the one license, or an OR's choice in the fixed order", () => {
    expect(standardTextsFor("MPL-2.0")).toEqual(["MPL-2.0"]);
    expect(standardTextsFor("Apache-2.0 OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("Zlib OR Apache-2.0 OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("MIT/Apache-2.0")).toEqual(["MIT"]);
    // The fixed order, not the length of the text: ISC's is shorter.
    expect(standardTextsFor("ISC OR MIT")).toEqual(["MIT"]);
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

  it("follows SPDX's grammar: keywords aren't licenses, document references are", () => {
    expect(standardTextsFor("MIT OR Apache-2.0 WITH AND OR ISC")).toBeUndefined();
    expect(standardTextsFor("MIT AND")).toBeUndefined();
    expect(standardTextsFor("OR")).toBeUndefined();
    expect(standardTextsFor("DocumentRef-example:LicenseRef-custom OR MIT")).toEqual(["MIT"]);
    expect(standardTextsFor("LicenseRef-custom")).toBeUndefined();
  });

  it("weighs whole combinations, so a license an AND already needs isn't added twice", () => {
    expect(standardTextsFor("(MIT OR BSD-3-Clause) AND BSD-3-Clause")).toEqual(["BSD-3-Clause"]);
    expect(standardTextsFor("(Apache-2.0 OR MIT) AND (MIT OR ISC)")).toEqual(["MIT"]);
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

  it("says when a fallback has no authors to name, and lists it", () => {
    const { text, unattributed } = make([
      pkg({ name: "alpha", repository: "https://example.com/alpha" }),
      pkg({ name: "beta", authors: ["Maya Chen"] }),
    ]);
    expect(text).toContain(
      "the package names no authors: its copyright holders are those of https://example.com/alpha",
    );
    expect(unattributed).toEqual(["Rust crate alpha 1.0.0"]);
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
    // Just before bundling: the file is still this target's (another build
    // can write the same path meanwhile).
    expect(overlay.build.beforeBundleCommand).toBe(
      `bun scripts/make-notices.ts --verify ${NOTICES_FILE}`,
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
    expect(windows).toMatch(
      /^\s*bun tauri build .*\$\{extra_config\[@\]\+"\$\{extra_config\[@\]\}"\}/m,
    );
    // And the finished builds are checked: the file made for their target.
    expect(read(".github/workflows/release.yml")).toContain(
      'bun scripts/make-notices.ts --verify "${apps[0]}/Contents/Resources/THIRD-PARTY-NOTICES.txt" --target universal-apple-darwin',
    );
    expect(read(".github/workflows/release.yml")).toContain(
      'bun scripts/make-notices.ts --verify "target/$WINDOWS_TARGET/release/THIRD-PARTY-NOTICES.txt" --target "$WINDOWS_TARGET"',
    );
    expect(read(".github/workflows/release.yml")).toContain(
      `bun scripts/make-notices.ts --verify target/release/THIRD-PARTY-NOTICES.txt --target "$(rustc -vV | sed -n 's/^host: //p')"`,
    );
    const build = read(".github/workflows/build.yml");
    expect(build).toContain("file=target/release/THIRD-PARTY-NOTICES.txt");
    expect(build).toContain('file="${apps[0]}/Contents/Resources/THIRD-PARTY-NOTICES.txt"');
    expect(build).toContain('bun scripts/make-notices.ts --verify "$file" --target "$target"');
  });
});

describe("noticesTarget", () => {
  it("reads the target from the first line only", () => {
    expect(noticesTarget("Third-party notices for App 0.1.0 (x86_64-pc-windows-msvc)\n")).toBe(
      "x86_64-pc-windows-msvc",
    );
    expect(noticesTarget("Something else\nThird-party notices for App 0.1.0 (x-test)")).toBe(
      undefined,
    );
  });
});

// The generator itself, on this repository: it runs `cargo tree` and `cargo
// metadata`, which download every crate, so it runs on the Mac in every
// local check and not in CI's unit tests (CI's Rust job runs `--check`).
describe.skipIf(process.env.CI === "true" || process.platform !== "darwin")("make-notices", () => {
  const repo = resolve(__dirname, "..");
  const run = (...args: string[]) =>
    spawnSync("bun", ["scripts/make-notices.ts", ...args], { cwd: repo, encoding: "utf8" });

  it(
    "writes nothing with --check, and carries the C source's own notice",
    { timeout: 120_000 },
    () => {
      const file = join(repo, NOTICES_FILE);
      const before = existsSync(file) ? statSync(file).mtimeMs : undefined;
      const check = run("--check");
      expect(check.status, check.stderr).toBe(0);
      expect(existsSync(file) ? statSync(file).mtimeMs : undefined).toBe(before);

      const dir = mkdtempSync(join(tmpdir(), "notices-"));
      try {
        const out = join(dir, "notices.txt");
        const made = run("--target", "aarch64-apple-darwin", "--out", out);
        expect(made.status, made.stderr).toBe(0);
        const text = readFileSync(out, "utf8");
        expect(noticesTarget(text)).toBe("aarch64-apple-darwin");
        // sqlite3mc-src is listed under three texts: its wrapper's, the
        // compiled SQLite3 Multiple Ciphers' (NESTED_NOTICES) and the SHA-2
        // notice inside its C source (EMBEDDED_NOTICES).
        expect(text.match(/^ {2}sqlite3mc-src /gm)?.length).toBe(3);
        // And the notices other crates keep below their top (NESTED_NOTICES).
        expect(text).toContain("UNICODE LICENSE");
        expect(text).toMatch(/Fiat|fiat-crypto/);
        expect(text.match(/^ {2}regex-syntax /gm)?.length).toBeGreaterThanOrEqual(2);
        expect(text.match(/^ {2}aws-lc-sys /gm)?.length).toBeGreaterThanOrEqual(2);
        // The SHA-2 notice written inside SQLite3 Multiple Ciphers' C source.
        expect(text).toContain("FIPS 180-2 SHA-224/256/384/512 implementation");
        expect(run("--verify", out, "--target", "aarch64-apple-darwin").status).toBe(0);
        const wrong = run("--verify", out, "--target", "x86_64-pc-windows-msvc");
        expect(wrong.status).toBe(1);
        expect(wrong.stderr).toContain(
          "was made for aarch64-apple-darwin, not x86_64-pc-windows-msvc",
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

// The app reads the notices back (`crates/core/src/notices.rs`, for Settings
// → General → Open-source licenses), from the layout `noticesText` writes.
// Its tests read this fixture; this test keeps the fixture equal to what
// `noticesText` writes today, so a change to the layout fails here until
// the fixture is made again (`UPDATE_NOTICES_FIXTURE=1 bunx vitest run
// scripts/notices.test.ts`) and the Rust tests show whether the reader still
// copes.
describe("the notices fixture the app's reader is tested on", () => {
  const fixture = resolve(
    import.meta.dirname,
    "../crates/core/tests/fixtures/notices/THIRD-PARTY-NOTICES.txt",
  );
  const mit = (holder: string) =>
    `MIT License\n\nCopyright (c) 2026 ${holder}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this made-up software.\n`;
  const packages: NoticePackage[] = [
    {
      kind: "Rust crate",
      name: "alpha-crate",
      version: "0.4.1",
      license: "MIT OR Apache-2.0",
      repository: "https://example.com/alpha",
      files: [
        {
          name: "LICENSE-APACHE",
          text: "                              Apache License\n                        Version 2.0, January 2004\n\nA made-up stand-in for the Apache License's text.\n",
        },
        { name: "LICENSE-MIT", text: mit("Example Authors") },
      ],
    },
    {
      kind: "Rust crate",
      name: "beta-crate",
      version: "2.0.0",
      license: "MIT",
      repository: "https://example.com/beta",
      // A text with a line like the one under each list of packages.
      files: [
        { name: "LICENSE", text: `${mit("Beta Authors")}\n${"-".repeat(78)}\n\nA second part.\n` },
      ],
    },
    {
      kind: "JavaScript package",
      name: "@example/icons",
      version: "1.0.0",
      license: "MIT",
      repository: "https://example.com/icons",
      files: [{ name: "LICENSE", text: mit("Example Authors") }],
    },
    {
      kind: "Rust crate",
      name: "gamma-crate",
      version: "0.1.0",
      // Declared blank; and a text holding a shorter line of `=`, which
      // doesn't start a group.
      license: " ",
      repository: "https://example.com/gamma",
      files: [
        {
          name: "LICENSE",
          text: `${mit("Gamma Authors")}\n${"=".repeat(40)}\nThe rest of the text.\n`,
        },
      ],
    },
    {
      kind: "JavaScript package",
      name: "zeta-js",
      version: "3.1.0",
      license: "ISC",
      authors: ["Jordan Park"],
      files: [],
    },
  ];
  const made = noticesText({
    app: "App",
    version: "1.2.3",
    target: "aarch64-apple-darwin",
    packages,
    standard: STANDARD,
  });

  it("is what noticesText writes", () => {
    expect(made.missing).toEqual([]);
    expect(made.clashes).toEqual([]);
    if (process.env.UPDATE_NOTICES_FIXTURE) {
      mkdirSync(resolve(fixture, ".."), { recursive: true });
      writeFileSync(fixture, made.text);
    }
    expect(readFileSync(fixture, "utf8")).toBe(made.text);
  });
});

describe("a license text holding the line that starts a group", () => {
  it("is refused, naming the package, since the app would read it as two", () => {
    const made = noticesText({
      app: "App",
      version: "0.1.0",
      target: "x-test",
      standard: STANDARD,
      packages: [
        {
          kind: "Rust crate",
          name: "clash-crate",
          version: "1.0.0",
          license: "MIT",
          files: [{ name: "LICENSE", text: `Some text.\n\n${"=".repeat(78)}\nMore text.\n` }],
        },
        {
          kind: "Rust crate",
          name: "fine-crate",
          version: "1.0.0",
          license: "MIT",
          files: [{ name: "LICENSE", text: `Some text.\n${"=".repeat(79)}\n${"=".repeat(77)}\n` }],
        },
      ],
    });
    expect(made.clashes).toEqual(["Rust crate clash-crate 1.0.0"]);
    expect(made.text).not.toContain("clash-crate");
    expect(made.text).toContain("fine-crate");
  });
});

describe("fields the file's layout gives a line of their own", () => {
  it("are written on one line, so the app can read them back", () => {
    const made = noticesText({
      app: "App",
      version: "0.1.0",
      target: "x-test",
      standard: STANDARD,
      packages: [
        {
          kind: "Rust crate",
          name: "multi-line",
          version: "1.0.0",
          license: "MIT\nOR Apache-2.0",
          repository: "https://example.com/a\nb",
          files: [{ name: "LICENSE", text: "Some text." }],
        },
        {
          kind: "Rust crate",
          name: "no-file",
          version: "1.0.0",
          license: "MIT",
          authors: ["Maya\nChen"],
          files: [],
        },
      ],
    });
    expect(made.text).toContain(
      "  multi-line 1.0.0 (Rust crate), license: MIT OR Apache-2.0\n    https://example.com/a b\n",
    );
    expect(made.text).toContain("authors: Maya Chen\n");
  });

  it("an empty standard text stops the build like an empty license file", () => {
    const made = noticesText({
      app: "App",
      version: "0.1.0",
      target: "x-test",
      standard: { ...STANDARD, MIT: "  \n " },
      packages: [{ kind: "Rust crate", name: "bare", version: "1.0.0", license: "MIT", files: [] }],
    });
    expect(made.missing).toEqual(["Rust crate bare 1.0.0 (its standard text is empty)"]);
  });
});
