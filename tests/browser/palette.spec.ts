import { expect, type Page, test } from "@playwright/test";
import { pointAt, stillPointerTold } from "./pointer";

/**
 * Choosing "Search mail" in ⌘K focuses the search box (owner report,
 * 2026-10-24: it didn't). The action used to run while the palette's modal
 * dialog was still open, when the box couldn't take focus, and closing the
 * dialog then put focus back where it had been.
 */
for (const how of ["Return", "click"] as const) {
  test(`Search mail by ${how} focuses the search box`, async ({ page }) => {
    await page.goto("/tests/browser/harness.html?mode=palette");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    if (how === "Return") {
      await page.keyboard.type("search");
      await page.keyboard.press("Enter");
    } else {
      await palette.getByRole("option", { name: "Search mail" }).click();
    }
    await expect(palette).toBeHidden();
    await expect(page.getByRole("textbox", { name: "Search" })).toBeFocused();
  });
}

/** The palette over the whole app, with more commands than fit. */
async function longPalette(page: Page) {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  return palette.getByRole("option");
}

test("a pointer resting on the palette doesn't take the highlight when the arrow keys scroll it", async ({
  page,
}) => {
  const options = await longPalette(page);
  await expect(options.last()).not.toBeInViewport();
  await pointAt(page, options.nth(1));
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  // Up twice: to the first, then around to the last.
  await page.keyboard.press("ArrowUp");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toBeInViewport();
  await stillPointerTold(page);
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
});

test("a slow pointer, a pixel at a time, still takes the palette's highlight", async ({ page }) => {
  const options = await longPalette(page);
  await pointAt(page, options.nth(1));
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  const box = (await options.nth(1).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const down = Math.ceil(box.height);
  await page.mouse.move(x, y + down, { steps: down });
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
});
