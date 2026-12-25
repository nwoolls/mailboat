import { expect, test, type Page } from "@playwright/test";
import { advance, driveTime, holdTime } from "./time";

const rows = (page: Page) => page.getByRole("option");

/** Swipes left from this point: by default enough to leave the row open. */
async function swipeFrom(page: Page, x: number, y: number, times = 2) {
  await page.evaluate(
    ([clientX, clientY, count]) => {
      const at = document.elementFromPoint(clientX!, clientY!)!;
      const wheel = { deltaX: 60, clientX, clientY, bubbles: true, cancelable: true };
      for (let i = 0; i < count!; i++) at.dispatchEvent(new WheelEvent("wheel", wheel));
    },
    [x, y, times],
  );
}

/** Longer than letting go is noticed and the row settles, open or closed. */
const SETTLED_MS = 1500;

const button = (page: Page) => page.locator("[data-swipe-button]");

/** Only the row at `index` rests open, its button ready to click. */
async function expectOpen(page: Page, index: number) {
  await expect(button(page)).toHaveCount(1);
  await advance(page, SETTLED_MS);
  await expect(button(page)).toHaveCSS("pointer-events", "auto");
  await expect(rows(page).nth(index)).toHaveAttribute("style", /translateX\(-/);
}

test.beforeEach(async ({ page }) => {
  await driveTime(page);
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await expect(rows(page).nth(1)).toBeVisible();
  await holdTime(page);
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
  await advance(page, SETTLED_MS);
  await expect(button(page)).toHaveCount(0);
});

// Rows glide into place when one arrives or leaves, and pass over each
// other: the one touched moves, not one hidden under it (review). The
// overlap is held still here.
test("a swipe on a row that covers another moves the one touched", async ({ page }) => {
  const under = (await rows(page).nth(0).boundingBox())!;
  await rows(page)
    .nth(1)
    .evaluate((row, up) => (row.style.marginTop = `${up}px`), -(under.height + 4));
  await expect.poll(async () => (await rows(page).nth(1).boundingBox())!.y).toBe(under.y);
  await swipeFrom(page, under.x + 150, under.y + 20);
  await expectOpen(page, 1);
});

test("a swipe beside two overlapping rows moves neither", async ({ page }) => {
  const under = (await rows(page).nth(0).boundingBox())!;
  await rows(page)
    .nth(1)
    .evaluate((row, up) => (row.style.marginTop = `${up}px`), -(under.height + 4));
  await expect.poll(async () => (await rows(page).nth(1).boundingBox())!.y).toBe(under.y);
  await swipeFrom(page, under.x - 4, under.y + 20);
  await advance(page, SETTLED_MS);
  await expect(button(page)).toHaveCount(0);
});

test("a swipe on an open row's button moves that row", async ({ page }) => {
  const b = (await rows(page).nth(1).boundingBox())!;
  await swipeFrom(page, b.x + 150, b.y + 20);
  await expectOpen(page, 1);
  // Another row passes at the button's height.
  await rows(page)
    .nth(0)
    .evaluate((row, down) => (row.style.marginTop = `${down}px`), b.height + 4);
  await expect.poll(async () => (await rows(page).nth(0).boundingBox())!.y).toBe(b.y);
  const at = (await button(page).boundingBox())!;
  await swipeFrom(page, at.x + at.width / 2, at.y + at.height / 2, 5);
  // Far enough from where it rests to do the action once let go of.
  await advance(page, 200);
  await expect(rows(page).nth(1)).toHaveClass(/swipe-out/);
});

test("a swipe started while another row slides out isn't cut short", async ({ page }) => {
  const a = (await rows(page).nth(0).boundingBox())!;
  const b = (await rows(page).nth(1).boundingBox())!;
  await swipeFrom(page, a.x + 150, a.y + 20, 6);
  await expect(button(page)).toHaveCount(1);
  // Let go of (no movement for 110 ms), and part of the way out (140 ms).
  await advance(page, 160);
  await expect(rows(page).nth(0)).toHaveClass(/swipe-out/);
  await swipeFrom(page, b.x + 150, b.y + 20);
  await expectOpen(page, 1);
});
