import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * `scripts/paid-client.sh pick` (the release workflow): the channel, and the
 * channel's store passed on to the build through GITHUB_ENV.
 */
const script = resolve(__dirname, "paid-client.sh");
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const PRODUCT = "1000";
const BETA_PRODUCT = "1001";

/** What the stand-in for the checkout page answers (null: it can't be reached). */
interface Page {
  answer?: string | null;
}

/** The checkout page, with what the script reads as Freemius writes it. */
const checkoutPage = (pricing: unknown, currency = "usd") => {
  const attribute = (name: string, value: string) =>
    `<b ng-init="context.${name} = ${value.replaceAll('"', "&quot;")}"></b>\n`;
  return (
    "<html>\n" +
    attribute("currency", `'${currency}'`) +
    attribute("currencySymbol", "'$'") +
    // Near misses, which the page has too.
    attribute("pricingItemsByCurrencyAndLicenses", '{"usd":{"3":{"monthly_price":99}}}') +
    attribute("pricing", JSON.stringify(pricing)) +
    "</html>"
  );
};
const prices = (monthly: unknown, yearly: unknown, plan: unknown = "1") => ({
  plan_id: plan,
  licenses: 3,
  monthly_price: monthly,
  annual_price: yearly,
  lifetime_price: null,
});

function pick(env: Record<string, string>, checkout: Page = {}, githubEnvPath?: string) {
  const dir = mkdtempSync(join(tmpdir(), "paid-client-"));
  dirs.push(dir);
  const output = join(dir, "output");
  const githubEnv = githubEnvPath ?? join(dir, "env");
  writeFileSync(output, "");
  if (!githubEnvPath) writeFileSync(githubEnv, "");
  // `curl` is a stand-in: it records the address (its last argument) and
  // copies a reply to the file it's given with -o.
  const asked = join(dir, "asked");
  const reply = join(dir, "reply");
  writeFileSync(asked, "");
  // The page of whichever plan the build's channel links to.
  const plan = env.GITHUB_REF_NAME === "v1.0.0" && env.GITHUB_EVENT_NAME === "push" ? "1" : "2";
  const usual = checkoutPage(prices(3, 30.5, plan));
  if (checkout.answer !== null) writeFileSync(reply, checkout.answer ?? usual);
  writeFileSync(
    join(dir, "curl"),
    `#!/bin/sh\nfor a; do [ "$last" = -o ] && out=$a; last=$a; done\nprintf '%s' "$a" >"${asked}"\nexec cp "${reply}" "$out"\n`,
    { mode: 0o755 },
  );
  const run = spawnSync("bash", [script, "pick"], {
    encoding: "utf8",
    env: {
      PATH: `${dir}:${process.env.PATH ?? ""}`,
      GITHUB_OUTPUT: output,
      GITHUB_ENV: githubEnv,
      ...env,
    },
  });
  return {
    status: run.status,
    output: readFileSync(output, "utf8"),
    env: githubEnvPath ? "" : readFileSync(githubEnv, "utf8"),
    asked: readFileSync(asked, "utf8"),
    log: run.stdout + run.stderr,
  };
}

const stableTag = { GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.0.0" };
const CHECKOUT = "https://checkout.freemius.com/app/1000/plan/1/?trial=free";
const BETA_CHECKOUT = "https://checkout.freemius.com/app/1001/plan/2/?trial=free";
const store = {
  PAID_STORE_PRODUCT: PRODUCT,
  PAID_STORE_CHECKOUT: CHECKOUT,
  PAID_STORE_PORTAL: "https://customers.example/store/1",
  BETA_PAID_STORE_PRODUCT: BETA_PRODUCT,
  BETA_PAID_STORE_CHECKOUT: BETA_CHECKOUT,
  BETA_PAID_STORE_PORTAL: "https://customers.example/store/2",
};
const betaEnv =
  `PAID_STORE_PRODUCT=${BETA_PRODUCT}\n` +
  `PAID_STORE_CHECKOUT=${BETA_CHECKOUT}\n` +
  "PAID_STORE_PORTAL=https://customers.example/store/2\n" +
  "PAID_STORE_MONTHLY_PRICE=3\n" +
  "PAID_STORE_YEARLY_PRICE=30.50\n";

describe("paid-client.sh pick", () => {
  it("passes the stable channel's store to a stable tag's build", () => {
    const r = pick({ ...stableTag, ...store });
    expect(r.status).toBe(0);
    expect(r.output).toBe("channel=stable\n");
    expect(r.env).toBe(
      `PAID_STORE_PRODUCT=${PRODUCT}\n` +
        `PAID_STORE_CHECKOUT=${CHECKOUT}\n` +
        "PAID_STORE_PORTAL=https://customers.example/store/1\n" +
        "PAID_STORE_MONTHLY_PRICE=3\n" +
        "PAID_STORE_YEARLY_PRICE=30.50\n",
    );
    expect(r.asked).toBe(CHECKOUT);
  });

  it("passes the beta channel's store, under the build's names, to a beta tag's build", () => {
    const r = pick({ ...stableTag, GITHUB_REF_NAME: "v1.0.0-beta.1", ...store });
    expect(r.status).toBe(0);
    expect(r.output).toBe("channel=beta\n");
    expect(r.env).toBe(betaEnv);
    expect(r.asked).toBe(BETA_CHECKOUT);
  });

  it("passes the beta channel's store to a run started by hand, even on a stable tag", () => {
    const r = pick({ ...stableTag, GITHUB_EVENT_NAME: "workflow_dispatch", ...store });
    expect(r.status).toBe(0);
    expect(r.output).toBe("channel=beta\n");
    expect(r.env).toBe(betaEnv);
    // Never the other channel's.
    expect(r.env).not.toContain(CHECKOUT);
  });

  it("passes nothing when the channel has no store", () => {
    const r = pick({ ...stableTag });
    expect(r.status).toBe(0);
    expect(r.env).toBe("");
  });

  it("refuses a value that could add a line to the build's environment, writing nothing", () => {
    // The bad value comes after a good one: neither is written.
    const r = pick({
      ...stableTag,
      ...store,
      PAID_STORE_PORTAL: "https://customers.example/p\nOTHER=1",
    });
    expect(r.status).toBe(1);
    expect(r.env).toBe("");
  });

  it("reads the price only with the product and the checkout", () => {
    for (const missing of ["PRODUCT", "CHECKOUT"]) {
      const r = pick({ ...stableTag, ...store, [`PAID_STORE_${missing}`]: "" });
      expect(r.status, missing).toBe(0);
      expect(r.asked, missing).toBe("");
      expect(r.env, missing).not.toContain("PRICE");
    }
  });

  it("writes a price in dollars, with cents only when there are some", () => {
    for (const [monthly, yearly, says] of [
      [3, 30, "PAID_STORE_MONTHLY_PRICE=3\nPAID_STORE_YEARLY_PRICE=30\n"],
      [3.05, 30.1, "PAID_STORE_MONTHLY_PRICE=3.05\nPAID_STORE_YEARLY_PRICE=30.10\n"],
      // Amounts that aren't exact in binary.
      [8.29, 1.15, "PAID_STORE_MONTHLY_PRICE=8.29\nPAID_STORE_YEARLY_PRICE=1.15\n"],
    ] as const) {
      const r = pick({ ...stableTag, ...store }, { answer: checkoutPage(prices(monthly, yearly)) });
      expect(r.log).not.toContain("couldn't");
      expect(r.env).toContain(says);
    }
  });

  it("stops, writing nothing, when the page doesn't give one price of each kind", () => {
    const usual = checkoutPage(prices(3, 30));
    const cases: [string, Page][] = [
      ["unreachable", { answer: null }],
      ["another page", { answer: "<html>Sign in</html>" }],
      ["two plans", { answer: usual + usual }],
      ["not US dollars", { answer: checkoutPage(prices(3, 30), "eur") }],
      ["another plan's price", { answer: checkoutPage(prices(3, 30, "2")) }],
      ["no plan with the price", { answer: checkoutPage(prices(3, 30, null)) }],
      ["no yearly price", { answer: checkoutPage(prices(3, null)) }],
      ...[-3, 3.005, 0, 0.000000001, "3", null].map((price): [string, Page] => [
        `a price of ${JSON.stringify(price)}`,
        { answer: checkoutPage(prices(price, 30)) },
      ]),
    ];
    for (const [name, page] of cases) {
      const r = pick({ ...stableTag, ...store }, page);
      expect(r.status, name).toBe(1);
      expect(r.env, name).toBe("");
    }
  });

  it("refuses a checkout that isn't this product's own, live page", () => {
    for (const checkout of [
      BETA_CHECKOUT,
      `${CHECKOUT}&sandbox=true`,
      `${CHECKOUT}&s_ctx_ts=1&s_ctx_secure=made-up`,
      "https://checkout.freemius.com.example/app/1000/plan/1/",
      "https://checkout.freemius.com/app/1000/",
      "https://checkout.freemius.com/app/1000/plan/1/other",
    ]) {
      const r = pick({ ...stableTag, ...store, PAID_STORE_CHECKOUT: checkout });
      expect(r.status, checkout).toBe(1);
      expect(r.asked, checkout).toBe("");
      expect(r.env, checkout).toBe("");
    }
  });

  it("fails when it can't pass the store to the build", () => {
    const r = pick({ ...stableTag, ...store }, {}, "/nonexistent-dir/env");
    expect(r.status).toBe(1);
    expect(r.log).toContain("couldn't pass the store to the build");
    expect(r.log).not.toContain("PAID_STORE_PRODUCT set");
  });
});

describe("release.yml", () => {
  it("gives every build job's pick step both channels' store settings", () => {
    const workflow = readFileSync(resolve(__dirname, "../.github/workflows/release.yml"), "utf8");
    const steps = workflow.split("- name: ").filter((s) => s.startsWith("Pick the paid client"));
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      expect(step).toContain("run: scripts/paid-client.sh pick");
      for (const name of ["PRODUCT", "CHECKOUT", "PORTAL"]) {
        for (const prefix of ["", "BETA_"]) {
          const v = `${prefix}PAID_STORE_${name}`;
          expect(step).toContain(`${v}: \${{ vars.${v} }}`);
        }
      }
    }
  });
});
