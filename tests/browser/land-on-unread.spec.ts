import { expect, test } from "@playwright/test";

/**
 * Opening a conversation lands on its first unread email (owner request,
 * 2026-10-22): read ones collapsed above, the first unread one's card at
 * the top of the reader, even though the expanded emails are measured
 * (and grow) after it opens.
 */
test("a conversation opens scrolled to its first unread email", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator('section[data-message-id="13"]');
  await expect(card).toBeVisible();
  await page.waitForTimeout(1200);
  const offset = await card.evaluate(
    (el) =>
      el.getBoundingClientRect().top - el.closest(".reader-scroll")!.getBoundingClientRect().top,
  );
  expect(Math.abs(offset)).toBeLessThanOrEqual(1);
});

/**
 * The emails' text arriving later than the landing's 1.5 s
 * (`LANDING_SETTLE_MS`), as on a busy runner: before the text, the whole
 * conversation fits, so there's nothing to scroll yet. The landing counted
 * its time from opening and had stopped by then, so the reader stayed at
 * the top (CI, 2026-12-02: docs/ROADMAP.md → Flaky tests). It now counts
 * from the last time the emails grew. 2 s is a timer, so it's never
 * sooner than the landing's time.
 */
test("a conversation whose text arrives late still lands on its first unread", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&openDelay=2000");
  await page.getByRole("option").first().click();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  // An email past the first one at the top of the reader.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
        const cards = [...reader.querySelectorAll<HTMLElement>("section[data-message-id]")];
        const top = reader.getBoundingClientRect().top;
        return cards.findIndex((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1);
      }),
    )
    .toBeGreaterThan(0);
});
