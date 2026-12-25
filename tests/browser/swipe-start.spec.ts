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

/** Sends the row at `from` gliding to the place of the one at `to`. */
async function glide(page: Page, from: number, to: number) {
  const top = await rows(page)
    .nth(to)
    .evaluate((row) => row.style.top);
  await rows(page)
    .nth(from)
    .evaluate((row, there) => (row.style.top = there), top);
}

test("a swipe beside a row that glides past moves none", async ({ page }) => {
  // Alone at this height: its own place, which it is only now leaving.
  const b = (await rows(page).nth(1).boundingBox())!;
  await glide(page, 1, 0);
  // Two frames: the test's clock starts it on the first.
  await advance(page, 32);
  const now = (await rows(page).nth(1).boundingBox())!;
  expect(now.y).toBeLessThan(b.y);
  const y = now.y + now.height - 2;
  expect(y).toBeGreaterThan(b.y);
  await swipeFrom(page, b.x - 4, y);
  await advance(page, SETTLED_MS);
  await expect(button(page)).toHaveCount(0);
});

test("a swipe beside a row that another glides over moves neither", async ({ page }) => {
  const a = (await rows(page).nth(0).boundingBox())!;
  await glide(page, 1, 0);
  await advance(page, 96);
  const over = (await rows(page).nth(1).boundingBox())!;
  expect(over.y).toBeGreaterThan(a.y);
  expect(over.y).toBeLessThan(a.y + a.height - 4);
  await swipeFrom(page, a.x - 4, a.y + a.height - 2);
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

/** The conversations archived so far, by ID, in order. */
const archived = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
      c.startsWith("threads_set_archived:"),
    ),
  );

/** Swipes the first row away and lets go; it's still sliding out. */
async function swipeFirstAway(page: Page) {
  const a = (await rows(page).nth(0).boundingBox())!;
  await swipeFrom(page, a.x + 150, a.y + 20, 6);
  await expect(button(page)).toHaveCount(1);
  // Let go of (no movement for 110 ms), and part of the way out (140 ms).
  await advance(page, 160);
  await expect(rows(page).nth(0)).toHaveClass(/swipe-out/);
  expect(await archived(page)).toEqual([]);
  return { id: await rows(page).nth(0).getAttribute("data-thread-id") };
}

test("a swipe started while another row slides out leaves both to finish", async ({ page }) => {
  const b = (await rows(page).nth(1).boundingBox())!;
  const second = await rows(page).nth(1).getAttribute("data-thread-id");
  const { id } = await swipeFirstAway(page);
  await swipeFrom(page, b.x + 150, b.y + 20);
  await expect(button(page)).toHaveCount(1);
  await advance(page, SETTLED_MS);
  await expect.poll(() => archived(page)).toEqual([`threads_set_archived:${id}:true`]);
  await expect(button(page)).toHaveCSS("pointer-events", "auto");
  await expect(page.locator(`[role=option][data-thread-id="${second}"]`)).toHaveAttribute(
    "style",
    /translateX\(-/,
  );
});

test("a row that's sliding out can't be swiped again", async ({ page }) => {
  const { id } = await swipeFirstAway(page);
  const leaving = page.locator(`[role=option][data-thread-id="${id}"]`);
  await leaving.evaluate((row) => {
    for (let i = 0; i < 2; i++)
      row.dispatchEvent(new WheelEvent("wheel", { deltaX: 60, bubbles: true, cancelable: true }));
  });
  await advance(page, 16);
  await expect(leaving).toHaveClass(/swipe-out/);
  await advance(page, SETTLED_MS);
  await expect(button(page)).toHaveCount(0);
  await expect.poll(() => archived(page)).toEqual([`threads_set_archived:${id}:true`]);
});
