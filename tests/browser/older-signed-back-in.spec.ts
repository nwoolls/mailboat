import { expect, type Page, test } from "@playwright/test";

/**
 * After Google signs an account out (a token it ended, or a change of OAuth
 * client), an empty Inbox couldn't load older mail and showed "Try again".
 * Signing back in worked, but the footer stayed until it was clicked. Now
 * it asks again by itself once the account syncs again; other failures
 * still wait for the click.
 */

type W = {
  __olderHeld?: (() => void)[];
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

test("an account back while the request is on its way asks again once it fails", async ({
  page,
}) => {
  const tryAgain = page.getByRole("button", { name: "Try again" });
  // Try again's request waits until the test answers it.
  await page.evaluate(() => {
    (window as unknown as W).__olderHeld = [];
  });
  await tryAgain.click();
  await expect(page.getByText("Loading older mail…")).toBeVisible();
  // Signed out and back in while it's on its way.
  for (const status of ["authError", "syncing", "idle"])
    await page.evaluate((s) => (window as unknown as W).__syncStatus(s), status);
  await frames(page);
  // It fails (it was sent while the account was signed out), then the list
  // asks again by itself, and that one works.
  await page.evaluate(() => (window as unknown as W).__olderHeld!.shift()!());
  await expect
    .poll(() => page.evaluate(() => (window as unknown as W).__olderHeld!.length))
    .toBe(1);
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__olderFailsIn = [];
    w.__olderHeld!.shift()!();
  });
  await expect(tryAgain).toBeHidden();
  await expect(page.getByText("All caught up")).toBeVisible();
});

test("an account back while another view is open asks again on coming back", async ({ page }) => {
  const nav = page.getByRole("navigation");
  const tryAgain = page.getByRole("button", { name: "Try again" });
  // Drafts has nothing older (its request works), so opening it again
  // later asks nothing, and Inbox's failed request stays the last one.
  await nav.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(page.getByText("No drafts")).toBeVisible();
  await nav.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(tryAgain).toBeVisible();
  await nav.getByRole("button", { name: "Drafts", exact: true }).click();
  await expect(page.getByText("No drafts")).toBeVisible();

  await page.evaluate(() => {
    (window as unknown as W).__olderFailsIn = [];
  });
  const before = await askedOlder(page);
  for (const status of ["authError", "syncing", "idle"])
    await page.evaluate((s) => (window as unknown as W).__syncStatus(s), status);
  await frames(page);
  // Nothing asked from Drafts: its list shows no "Try again".
  expect(await askedOlder(page)).toBe(before);

  await nav.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(page.getByText("All caught up")).toBeVisible();
  await expect(tryAgain).toBeHidden();
  expect(await askedOlder(page)).toBe(before + 1);
});

test("a return counts even when the next sync starts before the screen is drawn", async ({
  page,
}) => {
  await page.evaluate(() => (window as unknown as W).__syncStatus("authError"));
  await frames(page);
  await page.evaluate(() => {
    (window as unknown as W).__olderFailsIn = [];
  });
  // The pass that worked, and the next one starting, in the same moment.
  await page.evaluate(async () => {
    const w = window as unknown as W;
    await Promise.all([w.__syncStatus("idle"), w.__syncStatus("syncing")]);
  });
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden();
  await expect(page.getByText("All caught up")).toBeVisible();
});
