import { expect, type Locator, type Page, test } from "@playwright/test";
import { pointAt, stillPointerTold } from "./pointer";

/**
 * A menu with a very long item (owner report, 2026-10-21: "Block <long
 * address>" stretched the list's menu across most of the window) stays
 * capped, and the item is cut off with "…" with its full text on hover.
 */
test("a long item doesn't widen the menu", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=menu");
  const menu = page.getByRole("menu", { name: "Conversation" });
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(320);
  const label = menu.getByRole("menuitem", { name: /^Block / }).locator("span");
  const full = await label.getAttribute("title");
  expect(full).toMatch(/^Block .*@example\.com$/);
  // Cut off: its text is wider than the room it has.
  const cut = await label.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(cut).toBe(true);
  // The short item keeps its key hint in view.
  await expect(menu.getByRole("menuitem", { name: /^Archive/ }).locator("kbd")).toBeInViewport();
});

/** Checks that all of `target` is inside the window, clear of its edges. */
async function insideWindow(page: Page, target: Locator) {
  // The menu's own size: its opening animation scales what's painted.
  await expect
    .poll(() => target.evaluate((el) => el.getAnimations().every((a) => a.playState !== "running")))
    .toBe(true);
  const box = (await target.boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
  expect(box.y).toBeGreaterThanOrEqual(8);
  expect(box.y + box.height).toBeLessThanOrEqual(height - 8);
  return box;
}

/** Whether `item` shows whole inside its (scrolling) menu. */
const shownWhole = (menu: Locator, name: string) =>
  menu.getByRole("menuitem", { name, exact: true }).evaluate((el) => {
    const item = el.getBoundingClientRect();
    const box = el.closest("[role=menu]")!.getBoundingClientRect();
    return item.top >= box.top && item.bottom <= box.bottom;
  });

const scrollTop = (menu: Locator) => menu.evaluate((el) => el.scrollTop);

/**
 * The conversation menu ran off the top of the window (owner, seen in demo
 * mode, 2026-12-27) when it fit on neither side of the pointer.
 */
test("a conversation's menu that fits on neither side of the pointer stays in the window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&labels=1");
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const menu = page.getByRole("menu", { name: "Conversation", exact: true });
  await rows.first().click({ button: "right" });
  const full = await insideWindow(page, menu);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // A window it fits in with 40 to spare, opened from the row nearest its middle.
  const height = Math.ceil(full.height) + 56;
  await page.setViewportSize({ width: 1200, height });
  const boxes = await rows.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return r.y + r.height / 2;
    }),
  );
  const y = boxes.reduce((a, b) => (Math.abs(b - height / 2) < Math.abs(a - height / 2) ? b : a));
  // Too low for it to go below, and too high for it to go above.
  expect(y + full.height).toBeGreaterThan(height - 8);
  expect(y - full.height).toBeLessThan(8);
  const x = (await rows.first().boundingBox())!.x + 60;
  await page.mouse.click(x, y, { button: "right" });
  await expect(menu).toBeVisible();
  const box = await insideWindow(page, menu);
  // Whole, with nothing to scroll, and moved up no more than it had to.
  expect(box.height).toBeCloseTo(full.height, 0);
  expect(await menu.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(box.y + box.height).toBeCloseTo(height - 8, 0);
  // Opening over the pointer highlights nothing.
  await stillPointerTold(page);
  await expect(menu).toBeFocused();
});

test("a menu taller than the window scrolls with the arrow keys", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20");
  const menu = page.getByRole("menu", { name: "Long" });
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  await expect(menu).toBeVisible();
  await insideWindow(page, menu);

  // The pointer rests on an item, which the scrolling moves away under it.
  await pointAt(page, item("Item 3"));
  await expect(item("Item 3")).toBeFocused();
  for (let n = 4; n <= 15; n++) await page.keyboard.press("ArrowDown");
  await expect(item("Item 15")).toBeFocused();
  expect(await shownWhole(menu, "Item 15")).toBe(true);
  expect(await scrollTop(menu)).toBeGreaterThan(0);
  await stillPointerTold(page);
  await expect(item("Item 15")).toBeFocused();

  // Around to the first, from the last: all the way up, heading included.
  for (let n = 16; n <= 21; n++) await page.keyboard.press("ArrowDown");
  await expect(item("More")).toBeFocused();
  expect(await shownWhole(menu, "More")).toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect(item("Item 1")).toBeFocused();
  expect(await scrollTop(menu)).toBe(0);
});

test("a menu taller than the window scrolls by wheel, and the highlight follows the pointer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20");
  const menu = page.getByRole("menu", { name: "Long" });
  const third = menu.getByRole("menuitem", { name: "Item 3", exact: true });
  await expect(menu).toBeVisible();
  await insideWindow(page, menu);
  await pointAt(page, third);
  await expect(third).toBeFocused();
  await page.mouse.wheel(0, 140);
  await expect.poll(() => scrollTop(menu)).toBe(140);
  await expect(menu.getByRole("menuitem", { name: "Item 8", exact: true })).toBeFocused();
});

test("a submenu taller than the window stays in it and scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20");
  const menu = page.getByRole("menu", { name: "Long" });
  await expect(menu).toBeVisible();
  // Up from nothing highlighted is the last item, the submenu's.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  const sub = page.getByRole("menu", { name: "More" });
  await expect(sub.getByRole("menuitem", { name: "Sub 1", exact: true })).toBeFocused();
  await insideWindow(page, sub);
  await page.keyboard.press("ArrowUp");
  await expect(sub.getByRole("menuitem", { name: "Sub 20", exact: true })).toBeFocused();
  expect(await shownWhole(sub, "Sub 20")).toBe(true);
});

test("an open menu and its submenu stay inside a window made smaller", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=8&x=900");
  const menu = page.getByRole("menu", { name: "Long" });
  const sub = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowRight");
  await expect(sub).toBeVisible();
  const before = await insideWindow(page, menu);
  expect([before.x, before.y]).toEqual([900, 450]);
  // Shorter only, then narrower only.
  await page.setViewportSize({ width: 1200, height: 500 });
  await expect.poll(async () => (await menu.boundingBox())!.y).toBeLessThan(450);
  await insideWindow(page, menu);
  await insideWindow(page, sub);
  await page.setViewportSize({ width: 600, height: 500 });
  await expect.poll(async () => (await menu.boundingBox())!.x).toBeLessThan(600);
  await insideWindow(page, menu);
  await insideWindow(page, sub);
});

test("a window made too short for a menu keeps its highlighted item in view", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=8");
  const menu = page.getByRole("menu", { name: "Long" });
  const sub = page.getByRole("menu", { name: "More" });
  const scrolls = (l: Locator) => l.evaluate((el) => el.scrollHeight > el.clientHeight);
  await expect(menu).toBeVisible();
  await page.keyboard.press("ArrowUp");
  await expect(menu.getByRole("menuitem", { name: "More", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 800, height: 200 });
  await expect.poll(() => scrolls(menu)).toBe(true);
  await expect.poll(() => shownWhole(menu, "More")).toBe(true);

  // The same for a submenu, opened with room for all of it.
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(() => scrolls(menu)).toBe(false);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  await expect(sub.getByRole("menuitem", { name: "Sub 8", exact: true })).toBeFocused();
  await page.setViewportSize({ width: 800, height: 200 });
  await expect.poll(() => scrolls(sub)).toBe(true);
  await expect.poll(() => shownWhole(sub, "Sub 8")).toBe(true);
});

test("an open submenu follows its item when the menu scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20&sub=2&more=first");
  const menu = page.getByRole("menu", { name: "Long" });
  const sub = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  // Opened, and its opening animation over: the submenu is placed by where
  // the item is painted.
  await insideWindow(page, menu);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  await expect(sub).toBeVisible();
  const before = await insideWindow(page, sub);
  await menu.evaluate((el) => el.scrollBy(0, 20));
  await expect.poll(async () => (await sub.boundingBox())!.y).toBe(before.y - 20);
});

test("highlighting a cut-off item with the pointer doesn't scroll the menu", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20");
  const menu = page.getByRole("menu", { name: "Long" });
  await expect(menu).toBeVisible();
  const { x, y, height } = await insideWindow(page, menu);
  // Half a row down, so the last row in view is cut off.
  const cutOff = () =>
    menu.evaluate((el) => {
      const bottom = el.getBoundingClientRect().bottom;
      return [...el.querySelectorAll<HTMLElement>(":scope > button")]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.top < bottom - 4 && r.bottom > bottom + 4;
        })
        .map((b) => b.textContent);
    });
  let names = await cutOff();
  if (names.length === 0) {
    await menu.evaluate((el) => el.scrollBy(0, 14));
    names = await cutOff();
  }
  expect(names).toHaveLength(1);
  const before = await scrollTop(menu);
  await page.mouse.move(x + 60, y + height - 20);
  await page.mouse.move(x + 60, y + height - 2, { steps: 3 });
  await expect(menu.getByRole("menuitem", { name: names[0]!, exact: true })).toBeFocused();
  await stillPointerTold(page);
  expect(await scrollTop(menu)).toBe(before);
});

test("a wheel that leaves a heading under the pointer highlights nothing", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 360 });
  await page.goto("/tests/browser/harness.html?mode=menu&items=20");
  const menu = page.getByRole("menu", { name: "Long" });
  await expect(menu).toBeVisible();
  const { x, y } = await insideWindow(page, menu);
  await menu.evaluate((el) => el.scrollTo(0, 140));
  await page.mouse.move(x + 60, y + 60);
  await page.mouse.move(x + 60, y + 14, { steps: 3 });
  await expect(menu.locator(":focus")).toHaveCount(1);
  await page.mouse.wheel(0, -140);
  await expect.poll(() => scrollTop(menu)).toBe(0);
  await expect(menu).toBeFocused();
});
