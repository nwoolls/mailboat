import { expect, test } from "@playwright/test";

/**
 * The open conversation gone from the cache (Settings → Advanced → Clear
 * the cache, or a sync that removed it): the reader closes rather than
 * saying it wasn't found. The whole window with the demo's Inbox listed.
 */
test("an open conversation that's gone from the cache closes", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const first = page.getByRole("option").first();
  const id = Number(await first.getAttribute("data-thread-id"));
  await first.click();
  await expect(page.locator(".reader-scroll")).toBeVisible();
  await expect(page.locator(".panel-slide-content.from-right")).toHaveAttribute(
    "data-open",
    "true",
  );
  await page.evaluate(async (gone) => {
    const w = window as unknown as {
      __goneThreads: number[];
      __invalidateAll: () => Promise<void>;
    };
    w.__goneThreads = [gone];
    await w.__invalidateAll();
  }, id);
  // Nothing previewed or selected any more: the reader slides closed, its
  // last conversation still drawn as it goes, and no error shows.
  const reader = page.locator(".panel-slide-content.from-right");
  await expect(reader).toHaveAttribute("data-open", "false");
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
  await expect(page.getByText(/not found/)).toHaveCount(0);
});
