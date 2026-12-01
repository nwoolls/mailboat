// Cargo's view of the app's crates for one target, shared by the bill of
// materials (`make-sbom.ts`) and the third-party notices (`make-notices.ts`).

import { spawnSync } from "node:child_process";

const MANIFEST = "src-tauri/Cargo.toml";

function cargo(args: string[]): string {
  const run = spawnSync("cargo", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`cargo ${args.join(" ")} failed:\n${run.stderr}`);
  return run.stdout;
}

/** `cargo tree` for `target` through `edges`, a line per crate with its license. */
export function cargoTree(target: string, edges: string): string {
  return cargo([
    "tree",
    "--locked",
    "--manifest-path",
    MANIFEST,
    "--target",
    target,
    "-e",
    edges,
    "--prefix",
    "none",
    "--format",
    "{p}\t{l}",
  ]);
}

/** A package as `cargo metadata` describes it (the fields the notices use). */
export type CargoPackage = {
  name: string;
  version: string;
  manifest_path: string;
  license: string | null;
  license_file: string | null;
  repository: string | null;
  authors: string[];
};

/** Every package `cargo metadata` resolves for `target`, with where its source is. */
export function cargoMetadata(target: string): CargoPackage[] {
  const out = cargo([
    "metadata",
    "--locked",
    "--format-version",
    "1",
    "--manifest-path",
    MANIFEST,
    "--filter-platform",
    target,
  ]);
  return (JSON.parse(out) as { packages: CargoPackage[] }).packages;
}
