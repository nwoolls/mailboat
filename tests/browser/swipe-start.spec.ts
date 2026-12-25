import { expect, test, type Page } from "@playwright/test";

const rows = (page: Page) => page.getByRole("option");

/** A short swipe left from this point: enough to leave the row open. */
async function swipeFrom(page: Page, x: number, y: number) {
  await page.evaluate(
    ([clientX, clientY]) => {
      const at = document.elementFromPoint(clientX!, clientY!)!;
      const wheel = { deltaX: 60, clientX, clientY, bubbles: true, cancelable: true };
      for (let i = 0; i < 2; i++) at.dispatchEvent(new WheelEvent("wheel", wheel));
    },
    [x, y],
  );
}

/** Only the row at `index` is open, its button showing. */
async function expectOpen(page: Page, index: number) {
  await expect(page.locator("[data-swipe-button]")).toHaveCount(1);
  await expect(rows(page).nth(index)).toHaveAttribute("style", /translateX\(-/);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await expect(rows(page).nth(1)).toBeVisible();
});

// A swipe that started off a row did nothing at all (owner report, 2026-12-25).
test("a swipe that starts in the gap between two rows moves the nearest", async ({ page }) => {
  const a = (await rows(page).nth(0).boundingBox())!;
  const b = (await rows(page).nth(1).boundingBox())!;
  expect(b.y - (a.y + a.height)).toBeCloseTo(4, 0);
  await swipeFrom(page, b.x + 150, b.y - 1);
  await expectOpen(page, 1);
});

test("a swipe that starts beside a row moves it", async ({ page }) => {
  const b = (await rows(page).nth(1).boundingBox())!;
  await swipeFrom(page, b.x - 4, b.y + b.height / 2);
  await expectOpen(page, 1);
});

test("a swipe that starts below the last row moves none", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1400 });
  const last = (await rows(page).last().boundingBox())!;
  await swipeFrom(page, last.x + 150, last.y + last.height + 40);
  // Long enough for a swipe to have moved its row.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(page.locator("[data-swipe-button]")).toHaveCount(0);
});
