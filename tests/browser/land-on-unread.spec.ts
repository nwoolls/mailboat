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
  // The first unread email (13), and its text not there yet.
  const card = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(card).toBeVisible();
  const loading = page.getByRole("status", { name: "Loading message" });
  await expect(loading.first()).toBeVisible();
  await expect(loading).toHaveCount(0);
  await expect.poll(() => readerOffset(card)).toBeLessThanOrEqual(1);
  expect(await readerOffset(card)).toBeGreaterThanOrEqual(-1);
});

/**
 * The wheel over an email's text goes to its frame, which runs no scripts,
 * so the app sees only the reader scrolling (review, 2026-12-02). A scroll
 * it didn't make, with nothing resized, ends the landing: the emails
 * growing after it no longer pull the reader back. The test scrolls the
 * reader itself, as such a wheel does, while the landing still holds (the
 * card grown just before restarts its time), then grows the emails again.
 */
test("a scroll the app didn't make ends the landing", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator('section[data-message-id="13"]');
  await expect(card).toBeVisible();
  const offset = await card.evaluate(async (el) => {
    const reader = el.closest<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const grow = () => {
      const tall = document.createElement("div");
      tall.style.height = "40px";
      reader.querySelector("section[data-message-id]")!.append(tall);
    };
    grow();
    await frame();
    await frame();
    reader.scrollTop -= 100;
    await frame();
    await frame();
    grow();
    await frame();
    await frame();
    return el.getBoundingClientRect().top - reader.getBoundingClientRect().top;
  });
  expect(offset).toBeGreaterThan(50);
});

const readerOffset = (card: import("@playwright/test").Locator) =>
  card.evaluate(
    (el) =>
      el.getBoundingClientRect().top - el.closest(".reader-scroll")!.getBoundingClientRect().top,
  );
