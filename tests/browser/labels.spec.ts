import { expect, type Locator, type Page, test } from "@playwright/test";
import { pointAt, stillPointerTold } from "./pointer";
import { foldsMoving } from "./sidebar";
import { advance, driveTime, holdTime } from "./time";

/**
 * Label color and visibility (0.3.0, from the owner's mockup): a label's
 * menu opens from a ⋮ button on its sidebar row (and right-click) and sets
 * its color, where it shows in the sidebar, and whether it shows on
 * conversations; hidden labels sit in a closed Hidden fold; conversations'
 * rows show up to two label chips after the subject, then "+N".
 */
/**
 * The sidebar with its Labels fold open and still. `toBeVisible` and a
 * click's own checks pass for a row still clipped by a fold that's opening,
 * and a click there missed the row (CI, 2026-12-06).
 */
async function open(page: Page) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&labels=1");
  await expect(page.getByRole("option").first()).toBeVisible();
  const nav = page.locator("nav").first();
  const labels = nav.getByRole("button", { name: "Labels", exact: true });
  await labels.click();
  await expect(labels).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => foldsMoving(page)).toBe(0);
  return nav;
}

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("hidden labels sit in a closed Hidden fold, with their menu", async ({ page }) => {
  const nav = await open(page);
  for (const name of ["Clients", "Receipts", "Travel", "Quiet"])
    await expect(nav.getByRole("button", { name, exact: true })).toBeVisible();
  // In the closed fold: clipped to nothing and inert until it opens.
  const folded = (name: string) =>
    nav.getByRole("button", { name, exact: true }).evaluate((el) => el.closest("[inert]") !== null);
  expect(await folded("Archive box")).toBe(true);
  expect(await folded("Receipts")).toBe(false);
  // `open` waited for the Labels fold to finish (flaky once, 2026-11-28:
  // the Hidden fold read as closed after its click; see docs/ROADMAP.md →
  // Flaky tests).
  const hidden = nav.getByRole("button", { name: "Hidden", exact: true });
  await hidden.click();
  // Each step on its own, so a failure says which: the click took, the
  // Labels fold is still open, and the Hidden fold opened.
  await expect(hidden).toHaveAttribute("aria-expanded", "true");
  await expect(nav.getByRole("button", { name: "Labels", exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect.poll(() => folded("Archive box")).toBe(false);
  // Its menu can show it again.
  await nav.getByRole("button", { name: "Archive box", exact: true }).hover();
  await nav.getByRole("button", { name: "Archive box: label options" }).click();
  await page.getByRole("menuitem", { name: "Show in sidebar" }).click();
  await page
    .getByRole("menu", { name: "Where Archive box shows" })
    .getByRole("menuitemradio", { name: "Always" })
    .click();
  await expect.poll(() => order(page)).toContain('label_set_sidebar 104 "show"');
});

test("a selected label keeps its count; the ⋮ shows only under the pointer", async ({ page }) => {
  // Owner, 2026-11-29: as Gmail does. Showing it on the selected row hid
  // the row's count for as long as it was selected.
  const nav = await open(page);
  const row = nav.getByRole("button", { name: "Receipts", exact: true });
  const dots = nav.getByRole("button", { name: "Receipts: label options" });
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "page");
  await page.mouse.move(900, 500);
  await expect(dots).toHaveCSS("opacity", "0");
  await row.hover();
  await expect(dots).toHaveCSS("opacity", "1");
});

test("a label's ⋮ button shows on hover and opens its menu", async ({ page }) => {
  const nav = await open(page);
  const dots = nav.getByRole("button", { name: "Receipts: label options" });
  await expect(dots).toHaveCSS("opacity", "0");
  await nav.getByRole("button", { name: "Receipts", exact: true }).hover();
  await expect(dots).toHaveCSS("opacity", "1");
  await dots.click();
  const menu = page.getByRole("menu", { name: "Receipts menu" });
  for (const name of ["Rename…", "Color", "Show in sidebar", "Delete…"])
    await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
  // A switch, heard as on or off, not only shown with a ✓.
  await expect(
    menu.getByRole("menuitemcheckbox", { name: "Show on conversations" }),
  ).toHaveAttribute("aria-checked", "true");

  // Color is a submenu beside the label's menu, which stays open (owner).
  await menu.getByRole("menuitem", { name: "Color", exact: true }).click();
  const colors = page.getByRole("menu", { name: "Color for Receipts" });
  await expect(colors).toBeVisible();
  await expect(menu).toBeVisible();
  const [parentBox, subBox] = await Promise.all([menu.boundingBox(), colors.boundingBox()]);
  expect(subBox!.x).toBeGreaterThan(parentBox!.x + parentBox!.width / 2);
  await expect(colors.getByRole("menuitem", { name: /^Color #/ })).toHaveCount(4);
  await colors.getByRole("menuitem", { name: "Color #4a86e8" }).click();
  await expect.poll(() => order(page)).toContain('label_set_color 102 "#4a86e8"');

  // Show on conversations toggles off.
  await nav.getByRole("button", { name: "Receipts", exact: true }).click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Show on conversations" }).click();
  await expect.poll(() => order(page)).toContain("label_set_on_conversations 102 false");
});

test("rows show up to two label chips after the subject, then +N", async ({ page }) => {
  await open(page);
  const rows = page.getByRole("option");
  const first = rows.nth(0);
  await expect(first.getByText("Clients", { exact: true })).toBeVisible();
  await expect(first.getByText("Receipts", { exact: true })).toBeVisible();
  await expect(first.getByText("+1", { exact: true })).toBeVisible();
  await expect(first.getByText("Travel", { exact: true })).toHaveCount(0);
  // Its text is black or white by contrast, not the hard-to-read white
  // kept with this green in Gmail (owner).
  await expect(first.getByText("Clients", { exact: true })).toHaveCSS("color", "rgb(0, 0, 0)");
  // The chip comes after the subject on the same line.
  const [subject, chip] = await Promise.all([
    first.locator("span.truncate").nth(1).boundingBox(),
    first.getByText("Clients", { exact: true }).boundingBox(),
  ]);
  expect(chip!.x).toBeGreaterThan(subject!.x);
  // A label set not to show on conversations isn't on the row.
  const second = rows.nth(1);
  await expect(second.getByText("Travel", { exact: true })).toBeVisible();
  await expect(second.getByText("Quiet", { exact: true })).toHaveCount(0);
});

test("submenus open on hover and with →, and ← or another item closes them", async ({ page }) => {
  const nav = await open(page);
  await nav.getByRole("button", { name: "Travel", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Travel menu" });
  const where = page.getByRole("menu", { name: "Where Travel shows" });
  const colors = page.getByRole("menu", { name: "Color for Travel" });
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  // Hover opens it after a moment, the label's menu stays, and the choices
  // say which is checked.
  await item("Show in sidebar").hover();
  await expect(where).toBeVisible();
  await expect(where.getByRole("menuitemradio", { name: "Always" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(where.getByRole("menuitemradio", { name: "Hidden" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  // Escape, with focus still on the item, closes only the submenu.
  await page.keyboard.press("Escape");
  await expect(where).toHaveCount(0);
  await expect(menu).toBeVisible();
  // Opened by hover, → goes into it.
  await item("Rename…").hover();
  await item("Show in sidebar").hover();
  await expect(where).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(where.getByRole("menuitemradio", { name: "Always" })).toBeFocused();
  // From inside it, highlighting another item of the label's menu closes it.
  await item("Rename…").hover();
  await expect(where).toHaveCount(0);
  // Only one submenu at a time.
  await item("Color").click();
  await expect(colors).toBeVisible();
  await item("Show in sidebar").hover();
  await expect(where).toBeVisible();
  await expect(colors).toHaveCount(0);
  // Straight from one submenu's choices into the other's by clicking it:
  // the first still closes.
  await item("Color").click();
  await expect(colors).toBeVisible();
  await item("Show in sidebar").click();
  await page.waitForTimeout(400);
  await expect(where).toBeVisible();
  await expect(colors).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  // ← closes just it, back on its item; Esc then closes the label's menu.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowLeft");
  await expect(where).toHaveCount(0);
  await expect(item("Show in sidebar")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("the pointer can cross other items on its way into a submenu", async ({ page }) => {
  // The crossing has 250 ms before the submenu closes. On the page's clock,
  // which the test drives (./time.ts): on a busy runner the pointer's steps
  // took longer than that in real time, as if moved slowly, and it closed.
  await driveTime(page);
  const nav = await open(page);
  await nav.getByRole("button", { name: "Travel", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Travel menu" });
  const colors = page.getByRole("menu", { name: "Color for Travel" });
  await expect(menu).toBeVisible();
  await holdTime(page);
  await menu.getByRole("menuitem", { name: "Color", exact: true }).hover();
  await advance(page, 200);
  await expect(colors).toBeVisible();
  // Down and across, over the items below Color, to the grid's last swatch.
  const swatch = colors.getByRole("menuitem", { name: /^Color #/ }).last();
  const target = (await swatch.boundingBox())!;
  const from = (await menu.getByRole("menuitem", { name: "Color", exact: true }).boundingBox())!;
  const below = (await menu
    .getByRole("menuitemcheckbox", { name: "Show on conversations" })
    .boundingBox())!;
  await page.mouse.move(from.x + from.width - 20, below.y + below.height / 2, { steps: 4 });
  // A moment over the other item, inside the 250 ms it has before the
  // submenu closes.
  await advance(page, 150);
  await expect(colors).toBeVisible();
  await page.mouse.move(target.x + 5, target.y + 5, { steps: 4 });
  await advance(page, 400);
  await expect(colors).toBeVisible();
  await expect(swatch).toBeFocused();
  // Staying on another item past that moment closes it.
  await page.mouse.move(from.x + from.width - 20, below.y + below.height / 2, { steps: 4 });
  await advance(page, 400);
  await expect(colors).toHaveCount(0);
});

/**
 * The label picker is open and its entrance (a slight scale) has ended:
 * read during it, its box is off by a pixel or more (CI, 2026-12-27).
 */
async function entered(picker: Locator) {
  await expect(picker).toBeVisible();
  await picker.evaluate(async (el) => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    for (let n = 0; el.getAnimations().some((a) => a.playState === "running"); n++) {
      if (n >= 120) throw new Error("the label picker was still animating after 120 frames");
      await frame();
    }
  });
}

/** The picker's right edge against an element's, in whole pixels. */
async function rightEdgesApart(page: Page, of: Locator) {
  const [p, b] = await Promise.all([
    page.getByRole("dialog", { name: "Labels" }).boundingBox(),
    of.boundingBox(),
  ]);
  return Math.abs(Math.round(p!.x + p!.width - (b!.x + b!.width)));
}

test("the label picker moves with its button when the window is resized", async ({ page }) => {
  await open(page);
  await page.getByRole("option").first().click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  const labels = page.locator("#toolbar-label");
  const more = page.locator("#toolbar-more");
  await page.keyboard.press("l");
  await entered(picker);
  expect(await rightEdgesApart(page, labels)).toBe(0);
  const before = (await labels.boundingBox())!.x;

  // Narrower: the toolbar's button moves left, and the picker with it.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(async () => (await labels.boundingBox())!.x).toBeLessThan(before);
  await expect.poll(() => rightEdgesApart(page, labels)).toBe(0);

  // One step narrow enough that Labels moves into More: the toolbar does
  // that after the resize, and the picker goes under More then.
  await page.setViewportSize({ width: 480, height: 800 });
  await expect(labels).toHaveCount(0);
  await expect.poll(() => rightEdgesApart(page, more)).toBe(0);
  await expect(picker).toBeVisible();
});

test("the label picker follows its button when it moves well after a resize", async ({ page }) => {
  await open(page);
  await page.getByRole("option").first().click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  const labels = page.locator("#toolbar-label");
  await page.keyboard.press("l");
  await entered(picker);
  expect(await rightEdgesApart(page, labels)).toBe(0);
  // A resize, then Labels moves 20 frames later, as the toolbar settling
  // did on a busy machine (Flaky tests, 2026-12-08): the picker still
  // follows.
  await page.setViewportSize({ width: 1100, height: 800 });
  await expect.poll(() => rightEdgesApart(page, labels)).toBe(0);
  await labels.evaluate(async (button) => {
    for (let i = 0; i < 20; i++) await new Promise((done) => requestAnimationFrame(done));
    button.style.marginRight = "3px";
  });
  await expect.poll(() => rightEdgesApart(page, labels)).toBe(0);
});

test("the label picker stays inside the window when it grows with its button still", async ({
  page,
}) => {
  await open(page);
  const row = page.getByRole("option").nth(10);
  const rowBox = (await row.boundingBox())!;
  await row.click({ button: "right", position: { x: 40, y: rowBox.height / 2 } });
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /^Labels…/ })
    .click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  await entered(picker);
  const opened = (await picker.boundingBox())!;
  // Filtered down to one line, then a window so short that the small
  // picker sits against its bottom edge, where the full one wouldn't fit.
  const filter = picker.getByRole("combobox", { name: "Filter labels" });
  await filter.fill("zzzz");
  await expect
    .poll(async () => (await picker.boundingBox())!.height)
    .toBeLessThan(opened.height / 2);
  const height = Math.round(opened.y + (await picker.boundingBox())!.height);
  await page.setViewportSize({ width: 1200, height });
  await expect
    .poll(async () => {
      const p = (await picker.boundingBox())!;
      return p.y >= 0 && p.y + p.height <= height;
    })
    .toBe(true);
  expect((await picker.boundingBox())!.y + opened.height).toBeGreaterThan(height);
  // The filter cleared, it grows with nothing else moving, and still fits.
  await filter.fill("");
  await expect
    .poll(async () => (await picker.boundingBox())!.height)
    .toBeGreaterThan(opened.height / 2);
  await expect
    .poll(async () => {
      const p = (await picker.boundingBox())!;
      return p.y + p.height <= height;
    })
    .toBe(true);
});

test("opened from More's menu, the label picker follows Labels back out", async ({ page }) => {
  await open(page);
  await page.getByRole("option").first().click();
  await page.setViewportSize({ width: 480, height: 800 });
  const labels = page.locator("#toolbar-label");
  await expect(labels).toHaveCount(0);
  await page.locator("#toolbar-more").click();
  await page
    .getByRole("menu", { name: "More" })
    .getByRole("menuitem", { name: /^Labels…/ })
    .click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  await expect(picker).toBeVisible();
  await expect.poll(() => rightEdgesApart(page, page.locator("#toolbar-more"))).toBe(0);

  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(labels).toHaveCount(1);
  await expect.poll(() => rightEdgesApart(page, labels)).toBe(0);
});

test("opened at a right-click low in the list, the label picker stays inside a shorter window", async ({
  page,
}) => {
  await open(page);
  const row = page.getByRole("option").nth(10);
  const rowBox = (await row.boundingBox())!;
  await row.click({ button: "right", position: { x: 40, y: rowBox.height / 2 } });
  await page
    .getByRole("menu")
    .getByRole("menuitem", { name: /^Labels…/ })
    .click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  await entered(picker);
  const opened = (await picker.boundingBox())!;

  // Short enough that where it opened would now run past the bottom.
  const height = Math.round(opened.y + opened.height / 2);
  expect(opened.y + opened.height).toBeGreaterThan(height);
  await page.setViewportSize({ width: 1200, height });
  await expect
    .poll(async () => {
      const p = (await picker.boundingBox())!;
      return p.y >= 0 && p.y + p.height <= height;
    })
    .toBe(true);
  // It stays at the point it opened at, across the window.
  expect(Math.abs((await picker.boundingBox())!.x - opened.x)).toBeLessThan(2);
});

/** The label picker, opened with `l`, with `text` typed in its field. */
async function pickerWith(page: Page, text: string, matches: string[]) {
  await open(page);
  await page.getByRole("option").first().click();
  await page.keyboard.press("l");
  const picker = page.getByRole("dialog", { name: "Labels" });
  const field = picker.getByRole("combobox", { name: "Filter labels" });
  await expect(field).toBeFocused();
  await page.keyboard.insertText(text);
  await expect(picker.getByRole("option")).toContainText(matches);
  return { picker, field };
}
/** The labels the app added or removed, by ID. */
const labelsChanged = (page: Page) =>
  page.evaluate(() => (window as unknown as { __labelsChanged?: number[] }).__labelsChanged ?? []);

test("Return on the picker's focused Create button creates, not the one label that matches", async ({
  page,
}) => {
  const { picker } = await pickerWith(page, "trav", ["Travel"]);
  await picker.getByRole("button", { name: "Create “trav”" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => order(page)).toContain("label_create trav");
});

test("the arrow keys go back to the picker's field, so Return picks what they highlight", async ({
  page,
}) => {
  const { picker, field } = await pickerWith(page, "r", ["Archive box", "Receipts", "Travel"]);
  const highlighted = async (name: string) => {
    const option = picker.getByRole("option", { name });
    await expect(option).toHaveAttribute("aria-selected", "true");
    // Heard from the field, which keeps the keyboard.
    await expect(field).toHaveAttribute(
      "aria-activedescendant",
      (await option.getAttribute("id"))!,
    );
  };
  const create = picker.getByRole("button", { name: "Create “r”" });
  await create.focus();
  await page.keyboard.press("ArrowDown");
  await expect(field).toBeFocused();
  await highlighted("Archive box");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await highlighted("Travel");
  await create.focus();
  await page.keyboard.press("ArrowUp");
  await expect(field).toBeFocused();
  await highlighted("Receipts");
  await page.keyboard.press("Enter");
  await expect.poll(() => labelsChanged(page)).toEqual([102]);
});

test("Return on a focused label changes that one, not the one under the pointer", async ({
  page,
}) => {
  const { picker } = await pickerWith(page, "r", ["Archive box", "Receipts", "Travel"]);
  await picker.getByRole("option", { name: "Travel" }).focus();
  const pointed = picker.getByRole("option", { name: "Receipts" });
  await pointAt(page, pointed);
  await expect(pointed).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect.poll(() => labelsChanged(page)).toEqual([103]);
});

/** The picker with every label, in a window too short to show them all. */
async function shortPicker(page: Page) {
  const { picker } = await pickerWith(page, "", []);
  await page.setViewportSize({ width: 1200, height: 180 });
  const list = picker.getByRole("listbox");
  await expect
    .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(28);
  const options = picker.getByRole("option");
  /** Whether the option is highlighted and the list shows all of it. */
  const shown = (option: Locator) =>
    option.evaluate((el) => {
      const row = el.getBoundingClientRect();
      const box = el.closest('[role="listbox"]')!.getBoundingClientRect();
      return {
        highlighted: el.getAttribute("aria-selected"),
        inView: row.top >= box.top - 1 && row.bottom <= box.bottom + 1,
      };
    });
  return { list, options, shown };
}
const highlightedInView = { highlighted: "true", inView: true };

test("the arrow keys keep the highlighted label in view in a long list", async ({ page }) => {
  const { options, shown } = await shortPicker(page);
  expect((await shown(options.last())).inView).toBe(false);
  // Up from the field wraps to the last label, Down from there to the first.
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => shown(options.last())).toEqual(highlightedInView);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => shown(options.first())).toEqual(highlightedInView);
  for (let i = 1; i < (await options.count()); i++) {
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => shown(options.nth(i))).toEqual(highlightedInView);
  }
});

test("a pointer resting on the list doesn't take the highlight when the arrow keys scroll it", async ({
  page,
}) => {
  const { list, options, shown } = await shortPicker(page);
  await pointAt(page, options.first());
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await stillPointerTold(page);
  expect(await shown(options.last())).toEqual(highlightedInView);
  await expect(options.last()).toContainText("Travel");
  await page.keyboard.press("Enter");
  await expect.poll(() => labelsChanged(page)).toEqual([103]);
});

test("a slow pointer, a pixel at a time, still takes the highlight", async ({ page }) => {
  const { picker } = await pickerWith(page, "r", ["Archive box", "Receipts", "Travel"]);
  const [first, second] = [picker.getByRole("option").nth(0), picker.getByRole("option").nth(1)];
  await pointAt(page, first);
  await expect(first).toHaveAttribute("aria-selected", "true");
  const box = (await first.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const down = Math.ceil(box.height);
  await page.mouse.move(x, y + down, { steps: down });
  await expect(second).toHaveAttribute("aria-selected", "true");
});

test("a pointer that left a filtered list doesn't take the highlight once the list is back under it", async ({
  page,
}) => {
  const { list, options, shown } = await shortPicker(page);
  const parked = (await options.nth(2).boundingBox())!;
  await page.keyboard.insertText("receipts");
  await expect(options).toHaveCount(1);
  await pointAt(page, options.first());
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  // Out of the list, to where the third label was and will be.
  await page.mouse.move(parked.x + parked.width / 2, parked.y + 4, { steps: 5 });
  // The field's own select all, which goes by the machine the test runs on.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(options).toHaveCount(5);
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await stillPointerTold(page);
  expect(await shown(options.last())).toEqual(highlightedInView);
});
