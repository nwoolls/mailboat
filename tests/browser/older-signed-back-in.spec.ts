import { expect, type Page, test } from "@playwright/test";

/**
 * After Google signs an account out (a token it ended, or a change of OAuth
 * client), an empty Inbox couldn't load older mail and showed "Try again".
 * Signing back in worked, but the footer stayed until it was clicked. Now
 * it asks again by itself once the account syncs again; other failures
 * still wait for the click.
 */

type W = {
  __olderFailsIn: string[];
  __asked?: string[];
  __syncStatus: (s: string) => Promise<void>;
};

const askedOlder = (page: Page) =>
  page.evaluate(
    () => ((window as unknown as W).__asked ?? []).filter((c) => c === "threads_load_older").length,
  );

/** Lets the page's effects run after an event: two frames. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as W).__olderFailsIn = ["inbox"];
  });
  await page.goto("/tests/browser/harness.html?mode=shell&synced=1&syncEvents");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("signing back in asks for older mail again, without a click", async ({ page }) => {
  await page.evaluate(() => (window as unknown as W).__syncStatus("authError"));
  // Gmail works again once the account is signed back in.
  await page.evaluate(() => {
    (window as unknown as W).__olderFailsIn = [];
  });
  const before = await askedOlder(page);
  // The sign-in itself, and the sync it starts, aren't enough: only a pass
  // that worked says the new token does.
  await page.evaluate(() => (window as unknown as W).__syncStatus("syncing"));
  await frames(page);
  expect(await askedOlder(page)).toBe(before);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

  await page.evaluate(() => (window as unknown as W).__syncStatus("idle"));
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden();
  await expect(page.getByText("All caught up")).toBeVisible();
  expect(await askedOlder(page)).toBe(before + 1);
});

test("a sync that works without a sign-out before it leaves Try again", async ({ page }) => {
  const before = await askedOlder(page);
  await page.evaluate(() => (window as unknown as W).__syncStatus("syncing"));
  await page.evaluate(() => (window as unknown as W).__syncStatus("idle"));
  await frames(page);
  expect(await askedOlder(page)).toBe(before);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});
