import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * `scripts/paid-client.sh pick` (the release workflow): the channel, and the
 * channel's Polar store passed on to the build through GITHUB_ENV.
 */
const script = resolve(__dirname, "paid-client.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ORG = "00000000-0000-4000-8000-000000000000";
const BETA_ORG = "11111111-1111-4111-8111-111111111111";

function pick(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "paid-client-"));
  dirs.push(dir);
  const output = join(dir, "output");
  const githubEnv = join(dir, "env");
  writeFileSync(output, "");
  writeFileSync(githubEnv, "");
  const run = spawnSync("bash", [script, "pick"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: output, GITHUB_ENV: githubEnv, ...env },
  });
  return {
    status: run.status,
    output: readFileSync(output, "utf8"),
    env: readFileSync(githubEnv, "utf8"),
    log: run.stdout + run.stderr,
  };
}

const stableTag = { GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.0.0" };
const store = {
  PAID_POLAR_ORGANIZATION: ORG,
  PAID_POLAR_CHECKOUT: "https://buy.polar.example/polar_cl_stable",
  PAID_POLAR_PORTAL: "https://polar.example/store/portal",
  BETA_PAID_POLAR_ORGANIZATION: BETA_ORG,
  BETA_PAID_POLAR_API: "https://sandbox-api.polar.example",
};

describe("paid-client.sh pick", () => {
  it("passes the stable channel's store to a stable tag's build", () => {
    const r = pick({ ...stableTag, ...store });
    expect(r.status).toBe(0);
    expect(r.output).toBe("channel=stable\n");
    expect(r.env).toBe(
      `PAID_POLAR_ORGANIZATION=${ORG}\n` +
        "PAID_POLAR_CHECKOUT=https://buy.polar.example/polar_cl_stable\n" +
        "PAID_POLAR_PORTAL=https://polar.example/store/portal\n",
    );
  });

  it("passes the beta channel's store, under the build's names, to any other run", () => {
    const r = pick({ ...stableTag, GITHUB_EVENT_NAME: "workflow_dispatch", ...store });
    expect(r.output).toBe("channel=beta\n");
    expect(r.env).toBe(
      `PAID_POLAR_ORGANIZATION=${BETA_ORG}\n` +
        "PAID_POLAR_API=https://sandbox-api.polar.example\n",
    );
    // Never the other channel's.
    expect(r.env).not.toContain(ORG);
  });

  it("passes nothing when the channel has no store", () => {
    const r = pick({ ...stableTag });
    expect(r.status).toBe(0);
    expect(r.env).toBe("");
  });

  it("refuses a value that could add a line to the build's environment", () => {
    const r = pick({ ...stableTag, PAID_POLAR_ORGANIZATION: `${ORG}\nOTHER=1` });
    expect(r.status).not.toBe(0);
    expect(r.env).not.toContain("OTHER");
  });
});
