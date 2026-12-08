import { expect, type Page, test } from "@playwright/test";

/**
 * Changes to mail reach Gmail one after another per account, in the order
 * they were made, while the screen shows each at once; accounts don't wait
 * on each other (`mailChanges` in `mailbox/model/accountQueue.ts`). Without
 * StrictMode (`&strict=0`), so each change is sent once, as in a release
 * build.
 */

type W = {
  __holdChanges(): void;
  __releaseChange(): void;
  __releaseChanges(): void;
  __changesWaiting: string[];
  __holdLists(): void;
  __releaseLists(): void;
  __listsHeld?: unknown[];
  __mailMoved(): Promise<void>;
};

const waiting = (page: Page) => page.evaluate(() => [...(window as unknown as W).__changesWaiting]);
const listsAsked = (page: Page) =>
  page.evaluate(() => (window as unknown as W).__listsHeld?.length ?? 0);
/** Two frames, for a request sent at once to reach the faked Rust side. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
const row = (page: Page, id: string | null) =>
  page.locator(`[role=option][data-thread-id="${id}"]`);

test("u after a mark-read on open reaches Gmail after it, not before", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "open" })),
  );
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&strict=0");
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const at = await rows.evaluateAll((els) =>
    els.findIndex((el) => el.querySelector(".font-semibold")),
  );
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  await rows.nth(at).click();
  await expect.poll(() => waiting(page)).toEqual(["threads_set_read:read=true"]);
  await page.keyboard.press("u");
  // Unread on screen at once; the request waits for the mark-read.
  await expect(rows.nth(at).locator(".font-semibold").first()).toBeVisible();
  await frames(page);
  expect(await waiting(page)).toEqual(["threads_set_read:read=true"]);
  await page.evaluate(() => (window as unknown as W).__releaseChange());
  await expect.poll(() => waiting(page)).toEqual(["threads_set_read:read=false"]);
  await page.evaluate(() => (window as unknown as W).__releaseChanges());
  await expect(rows.nth(at).locator(".font-semibold").first()).toBeVisible();
});

test("archiving unopened conversations of two accounts sends each its own, neither waiting", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&accounts=2&workRows=1&strict=0");
  const first = await page.getByRole("option").nth(0).getAttribute("data-thread-id");
  const second = await page.getByRole("option").nth(1).getAttribute("data-thread-id");
  // Picked, not opened: only the Inbox, which the archive takes them out
  // of, knows their accounts.
  await row(page, first).click({ modifiers: ["Meta"] });
  await row(page, second).click({ modifiers: ["Meta"] });
  await expect(row(page, second)).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  await page.keyboard.press("e");
  await expect(row(page, first)).toHaveCount(0);
  await expect(row(page, second)).toHaveCount(0);
  // One request per account, both on their way at once.
  await expect
    .poll(() => waiting(page))
    .toEqual(["threads_set_archived:archived=true", "threads_set_archived:archived=true"]);
  await page.evaluate(() => (window as unknown as W).__releaseChanges());
});

test("a sync while a second change waits doesn't show it undone", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&strict=0");
  const first = await page.getByRole("option").nth(0).getAttribute("data-thread-id");
  const second = await page.getByRole("option").nth(1).getAttribute("data-thread-id");
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  await row(page, first).click();
  await page.keyboard.press("e");
  await expect(row(page, first)).toHaveCount(0);
  await row(page, second).click();
  await page.keyboard.press("e");
  await expect(row(page, second)).toHaveCount(0);
  await frames(page);
  expect(await waiting(page)).toEqual(["threads_set_archived:archived=true"]);

  // The first goes through; the second is now on its way, and Rust doesn't
  // have it yet. A sync then changes mail: the lists aren't read again.
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__holdLists();
    w.__releaseChange();
  });
  await expect.poll(() => waiting(page)).toEqual(["threads_set_archived:archived=true"]);
  await page.evaluate(() => (window as unknown as W).__mailMoved());
  await frames(page);
  expect(await listsAsked(page)).toBe(0);
  await expect(row(page, second)).toHaveCount(0);

  // Once the second has gone through, they are. (The harness's Inbox lists
  // archived rows too, so the rows aren't checked after that.)
  await page.evaluate(() => (window as unknown as W).__releaseChanges());
  await expect.poll(() => listsAsked(page)).toBeGreaterThan(0);
  await page.evaluate(() => (window as unknown as W).__releaseLists());
});
