import { describe, expect, it } from "vitest";
import {
  bom,
  type BunLock,
  cargoChecksums,
  cargoComponents,
  downloadBom,
  installPath,
  licenses,
  npmComponents,
  parseTree,
  slices,
} from "./sbom";

describe("licenses", () => {
  it("keeps SPDX expressions, and reads Cargo's old slash as OR", () => {
    expect(licenses("MIT")).toEqual([{ expression: "MIT" }]);
    expect(licenses("MIT/Apache-2.0")).toEqual([{ expression: "MIT OR Apache-2.0" }]);
    expect(licenses("(MIT OR Apache-2.0) AND Unicode-3.0")).toEqual([
      { expression: "(MIT OR Apache-2.0) AND Unicode-3.0" },
    ]);
    expect(licenses("Apache-2.0 WITH LLVM-exception")).toEqual([
      { expression: "Apache-2.0 WITH LLVM-exception" },
    ]);
  });

  it("names anything else, and has nothing to say for nothing", () => {
    expect(licenses("SEE LICENSE IN LICENSE.md")).toEqual([
      { license: { name: "SEE LICENSE IN LICENSE.md" } },
    ]);
    // Review: not valid expressions, though made of the right words.
    for (const text of [
      "(MIT OR Apache-2.0",
      "MIT OR Apache-2.0)",
      "UNLICENSED",
      "MIT WITH",
      "WITH MIT",
      "MIT AND OR Apache-2.0",
      "MIT WITH A WITH B",
    ]) {
      expect(licenses(text), text).toEqual([{ license: { name: text } }]);
    }
    expect(licenses(undefined)).toBeUndefined();
    expect(licenses("  ")).toBeUndefined();
  });
});

describe("Rust crates", () => {
  const lock = `
version = 4

[[package]]
name = "alpha"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "aaaa"

[[package]]
name = "desktop"
version = "0.0.0"
`;
  // `cargo tree --prefix none --format "{p}\t{l}"` per platform: what is
  // linked (normal edges, no proc macros), then what is used to build.
  const macLinked = [
    "desktop v0.0.0 (/src/app/src-tauri)\tGPL-3.0-only",
    "mail-core v0.0.0 (/src/app/crates/core)\tGPL-3.0-only",
    "alpha v1.0.0\tMIT",
    "alpha v1.0.0\tMIT (*)",
    "toml v1.1.8+spec-1.1.0\tMIT OR Apache-2.0",
  ].join("\n");
  const macUsed = [
    macLinked,
    "derive v1.0.0 (proc-macro)\tMIT/Apache-2.0",
    "cc v1.2.0\tMIT OR Apache-2.0",
  ].join("\n");
  // Windows links a crate only it uses (and its folders look different).
  const winLinked = [
    "desktop v0.0.0 (C:\\src\\app\\src-tauri)\tGPL-3.0-only",
    "alpha v1.0.0\tMIT",
    "winonly v0.5.0\tMIT",
  ].join("\n");

  it("makes each download's bill of materials from its own target only", () => {
    const asked: string[] = [];
    const tree = (target: string, edges: string) => {
      asked.push(`${target} ${edges}`);
      if (target === "aarch64-apple-darwin") return edges === "normal,build" ? macUsed : macLinked;
      return winLinked;
    };
    const make = (target: string) =>
      downloadBom({
        name: "App",
        version: "1.2.3",
        target,
        tree,
        checksums: new Map(),
        js: [],
        timestamp: "2026-11-17T00:00:00.000Z",
        serial: "00000000-0000-4000-8000-000000000000",
      });
    const mac = make("aarch64-apple-darwin");
    expect(asked).toEqual([
      "aarch64-apple-darwin normal,no-proc-macro",
      "aarch64-apple-darwin normal,build",
    ]);
    const win = make("x86_64-pc-windows-msvc");
    const names = (d: typeof mac) => d.document.components.map((c) => c.name).toSorted();
    // Each file has only its platform's crates: no Windows crate in the Mac's.
    expect(names(mac)).toEqual(["alpha", "cc", "derive", "toml"]);
    expect(names(win)).toEqual(["alpha", "winonly"]);
    expect(win.document.metadata.component.properties).toEqual([
      { name: "build:target", value: "x86_64-pc-windows-msvc" },
    ]);
  });

  it("covers both architectures' crates in a universal Mac build's bill", () => {
    const asked: string[] = [];
    // Intel links one crate Apple silicon doesn't (a CPU feature check).
    const intelLinked = `${macLinked}\nintelonly v1.0.0\tMIT`;
    const tree = (target: string, edges: string) => {
      asked.push(`${target} ${edges}`);
      if (target === "aarch64-apple-darwin") return edges === "normal,build" ? macUsed : macLinked;
      if (target === "x86_64-apple-darwin") {
        return edges === "normal,build" ? `${macUsed}\nintelonly v1.0.0\tMIT` : intelLinked;
      }
      throw new Error(`asked for ${target}`);
    };
    const universal = downloadBom({
      name: "App",
      version: "1.2.3",
      target: "universal-apple-darwin",
      tree,
      checksums: new Map(),
      js: [],
      timestamp: "2026-11-17T00:00:00.000Z",
      serial: "00000000-0000-4000-8000-000000000000",
    });
    expect(asked.toSorted()).toEqual([
      "aarch64-apple-darwin normal,build",
      "aarch64-apple-darwin normal,no-proc-macro",
      "x86_64-apple-darwin normal,build",
      "x86_64-apple-darwin normal,no-proc-macro",
    ]);
    const shipped = universal.rust.filter((c) => c.scope === "required").map((c) => c.name);
    // Each crate once, shipped if either architecture links it.
    expect(shipped.toSorted()).toEqual(["alpha", "intelonly", "toml"]);
    expect(universal.document.metadata.component.properties).toEqual([
      { name: "build:target", value: "universal-apple-darwin" },
    ]);
    expect(slices("universal-apple-darwin")).toEqual([
      "aarch64-apple-darwin",
      "x86_64-apple-darwin",
    ]);
    expect(slices("x86_64-pc-windows-msvc")).toEqual(["x86_64-pc-windows-msvc"]);
  });

  it("reads each crate's checksum from Cargo.lock", () => {
    expect(cargoChecksums(lock)).toEqual(new Map([["alpha 1.0.0", "aaaa"]]));
  });

  it("reads cargo tree's lines once each, knowing the app's own crates by their folder", () => {
    expect(parseTree(macUsed)).toEqual([
      { name: "desktop", version: "0.0.0", local: true, license: "GPL-3.0-only" },
      { name: "mail-core", version: "0.0.0", local: true, license: "GPL-3.0-only" },
      { name: "alpha", version: "1.0.0", local: false, license: "MIT" },
      { name: "toml", version: "1.1.8+spec-1.1.0", local: false, license: "MIT OR Apache-2.0" },
      { name: "derive", version: "1.0.0", local: false, license: "MIT/Apache-2.0" },
      { name: "cc", version: "1.2.0", local: false, license: "MIT OR Apache-2.0" },
    ]);
    expect(parseTree(winLinked)[0]!.local).toBe(true);
  });

  it("stops at a crate from a source other than crates.io", () => {
    // Review: a git crate with a registry crate's name and version would
    // share its identifier and its checksum.
    const git = "alpha v1.0.0 (https://github.com/example/alpha#0123abcd)\tMIT";
    expect(parseTree(git)[0]).toMatchObject({
      local: false,
      source: expect.stringContaining("github"),
    });
    expect(() => cargoComponents([git], [git], new Map())).toThrow(/isn't crates.io/);
  });

  it("lists every platform's crates, linked ones as shipped and the rest as build-only", () => {
    const sums = new Map([["alpha 1.0.0", "aaaa"]]);
    const found = cargoComponents([macLinked, winLinked], [macUsed, winLinked], sums);
    const byName = Object.fromEntries(found.map((c) => [c.name, c]));
    // The app's own crates are the application, not components.
    expect(Object.keys(byName).toSorted()).toEqual(["alpha", "cc", "derive", "toml", "winonly"]);
    expect(byName.alpha).toMatchObject({
      purl: "pkg:cargo/alpha@1.0.0",
      scope: "required",
      licenses: [{ expression: "MIT" }],
      hashes: [{ alg: "SHA-256", content: "aaaa" }],
    });
    // Review: proc macros and build scripts' crates don't ship.
    expect(byName.derive!.scope).toBe("excluded");
    expect(byName.cc!.scope).toBe("excluded");
    expect(byName.winonly!.scope).toBe("required");
    // Review: a version's "+" is percent-encoded in the package URL.
    expect(byName.toml!.purl).toBe("pkg:cargo/toml@1.1.8%2Bspec-1.1.0");
    expect(byName.toml!.version).toBe("1.1.8+spec-1.1.0");
  });
});

describe("Rust crates the app compiles from copies or sources", () => {
  // Review: the patched libsqlite3-sys in vendor/ was dropped as the app's
  // own, and sqlite3mc-src, whose C source is compiled in, was build-only.
  const linked = [
    "desktop v0.0.0 (/repo/src-tauri)\tGPL-3.0-only",
    "libsqlite3-sys v0.40.0 (/repo/vendor/libsqlite3-sys)\tMIT",
  ].join("\n");
  const used = [
    linked,
    "sqlite3mc-src v207.1.0+sqlite3mc-2.7.1-sqlite-3.54.1\tMIT AND CC0-1.0 AND Unlicense AND (CC0-1.0 OR Apache-2.0)",
    "cc v1.2.0\tMIT OR Apache-2.0",
  ].join("\n");
  const sums = new Map([
    ["libsqlite3-sys 0.40.0", "published"],
    ["sqlite3mc-src 207.1.0+sqlite3mc-2.7.1-sqlite-3.54.1", "bbbb"],
  ]);

  it("lists a vendored copy as a changed crates.io crate, shipped, without the published checksum", () => {
    for (const tree of [
      linked,
      linked.replace("/repo/vendor/libsqlite3-sys", "C:\\repo\\vendor\\libsqlite3-sys"),
    ]) {
      const found = cargoComponents([tree], [tree], sums);
      const copy = found.find((c) => c.name === "libsqlite3-sys");
      expect(copy).toMatchObject({
        purl: "pkg:cargo/libsqlite3-sys@0.40.0",
        scope: "required",
        licenses: [{ expression: "MIT" }],
        pedigree: { notes: expect.stringContaining("vendor/") },
      });
      expect(copy!.hashes).toBeUndefined();
      // The app's own crates are still not components.
      expect(found.some((c) => c.name === "desktop")).toBe(false);
    }
  });

  it("counts a crate compiled into the app as shipped, other build-only crates as excluded", () => {
    const found = cargoComponents([linked], [used], sums);
    const byName = Object.fromEntries(found.map((c) => [c.name, c]));
    expect(byName["sqlite3mc-src"]).toMatchObject({
      scope: "required",
      purl: "pkg:cargo/sqlite3mc-src@207.1.0%2Bsqlite3mc-2.7.1-sqlite-3.54.1",
      hashes: [{ alg: "SHA-256", content: "bbbb" }],
    });
    expect(byName.cc!.scope).toBe("excluded");
    expect(byName["sqlite3mc-src"]!.pedigree).toBeUndefined();
  });
});

describe("JavaScript packages", () => {
  const sha = Buffer.from("hash").toString("base64");
  const lock: BunLock = {
    workspaces: {
      "": {
        dependencies: { react: "^19", "@scope/ui": "^1" },
        devDependencies: { vite: "^8", "@types/ui": "^1" },
      },
    },
    packages: {
      react: ["react@19.0.0", "", {}, `sha512-${sha}`],
      "@scope/ui": [
        "@scope/ui@1.0.0",
        "",
        {
          dependencies: { tslib: "^1" },
          optionalDependencies: { menu: "^1" },
          peerDependencies: { "@types/ui": "^1" },
        },
        `sha512-${sha}`,
      ],
      menu: ["menu@1.0.0", "", {}, `sha512-${sha}`],
      "@types/ui": ["@types/ui@1.0.0", "", {}, `sha512-${sha}`],
      // The UI library has its own copy of tslib, nested under it.
      "@scope/ui/tslib": ["tslib@1.0.0", "", {}, `sha512-${sha}`],
      tslib: ["tslib@2.0.0", "", {}, `sha512-${sha}`],
      vite: ["vite@8.0.0", "", { dependencies: { tslib: "^2" } }, `sha512-${sha}`],
      desktop: ["desktop@workspace:."],
    },
  };

  it("finds a nested package's install folder", () => {
    expect(installPath("react")).toBe("node_modules/react");
    expect(installPath("@scope/ui/tslib")).toBe("node_modules/@scope/ui/node_modules/tslib");
    expect(installPath("a/@s/b")).toBe("node_modules/a/node_modules/@s/b");
  });

  it("marks what the app's own dependencies reach as shipped, the rest as build-only", () => {
    const found = npmComponents(lock, (key) => (key === "vite" ? undefined : "MIT"));
    const byPurl = Object.fromEntries(found.map((c) => [c.purl, c]));
    expect(Object.keys(byPurl).toSorted()).toEqual([
      "pkg:npm/%40scope/ui@1.0.0",
      "pkg:npm/%40types/ui@1.0.0",
      "pkg:npm/menu@1.0.0",
      "pkg:npm/react@19.0.0",
      "pkg:npm/tslib@1.0.0",
      "pkg:npm/tslib@2.0.0",
      "pkg:npm/vite@8.0.0",
    ]);
    expect(byPurl["pkg:npm/react@19.0.0"]!.scope).toBe("required");
    // The nested copy is the UI library's; the top-level one only vite's.
    expect(byPurl["pkg:npm/tslib@1.0.0"]!.scope).toBe("required");
    expect(byPurl["pkg:npm/tslib@2.0.0"]!.scope).toBe("excluded");
    expect(byPurl["pkg:npm/vite@8.0.0"]).toMatchObject({ scope: "excluded", licenses: undefined });
    // Review: reached only through an optional dependency, it's optional;
    // a peer the app supplies from its dev dependencies doesn't ship.
    expect(byPurl["pkg:npm/menu@1.0.0"]!.scope).toBe("optional");
    expect(byPurl["pkg:npm/%40types/ui@1.0.0"]!.scope).toBe("excluded");
    expect(byPurl["pkg:npm/react@19.0.0"]!.hashes).toEqual([
      { alg: "SHA-512", content: Buffer.from("hash").toString("hex") },
    ]);
  });
});

describe("the document", () => {
  it("is CycloneDX 1.5 for the app, with its components in order", () => {
    const doc = bom({
      name: "App",
      version: "1.2.3",
      target: "aarch64-apple-darwin",
      timestamp: "2026-11-15T00:00:00.000Z",
      serial: "00000000-0000-4000-8000-000000000000",
      components: [
        {
          type: "library",
          "bom-ref": "b",
          name: "b",
          version: "1",
          purl: "pkg:npm/b@1",
          scope: "required",
        },
        {
          type: "library",
          "bom-ref": "a",
          name: "a",
          version: "1",
          purl: "pkg:cargo/a@1",
          scope: "required",
        },
      ],
    });
    expect(doc).toMatchObject({
      bomFormat: "CycloneDX",
      specVersion: "1.5",
      serialNumber: "urn:uuid:00000000-0000-4000-8000-000000000000",
      metadata: {
        component: {
          type: "application",
          "bom-ref": "pkg:generic/app@1.2.3?target=aarch64-apple-darwin",
          name: "App",
          version: "1.2.3",
          properties: [{ name: "build:target", value: "aarch64-apple-darwin" }],
        },
      },
    });
    expect(doc.components.map((c) => c.name)).toEqual(["a", "b"]);
  });
});
