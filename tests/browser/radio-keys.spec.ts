import { expect, test } from "@playwright/test";

/**
 * A row of choices in Settings is one Tab stop, on the chosen choice. The
 * arrow keys move the focus between choices without choosing, since a
 * setting applies as soon as it's chosen; Space or Enter chooses. The
 * segmented control, the grid of choices and the color swatches share the
 * same keys.
 */
test("a segmented control is one Tab stop, the arrows move and Space chooses", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=list");
  const group = page.getByRole("radiogroup", { name: "Density" });
  const radio = (name: string) => group.getByRole("radio", { name, exact: true });
  await expect(radio("Default")).toBeChecked();
  // Only the chosen one takes Tab.
  await expect(radio("Default")).toHaveAttribute("tabindex", "0");
  await expect(radio("Compact")).toHaveAttribute("tabindex", "-1");
  await expect(radio("Roomy")).toHaveAttribute("tabindex", "-1");

  await radio("Default").focus();
  await page.keyboard.press("ArrowRight");
  await expect(radio("Roomy")).toBeFocused();
  // Moving doesn't choose: the choice stays where it was.
  await expect(radio("Default")).toBeChecked();
  // The Tab stop goes with the focus while the group has it.
  await expect(radio("Roomy")).toHaveAttribute("tabindex", "0");
  await expect(radio("Default")).toHaveAttribute("tabindex", "-1");
  // Wraps around, both ways, and ↑ ↓ work too.
  await page.keyboard.press("ArrowDown");
  await expect(radio("Compact")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(radio("Roomy")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(radio("Default")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(radio("Compact")).toBeFocused();
  await expect(radio("Default")).toBeChecked();

  // Tab leaves the group in one step from a choice that isn't chosen, and
  // Shift-Tab comes back to the chosen one.
  await page.keyboard.press("Tab");
  await expect(group.getByRole("radio").and(page.locator(":focus"))).toHaveCount(0);
  await expect(radio("Default")).toHaveAttribute("tabindex", "0");
  await expect(radio("Compact")).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Shift+Tab");
  await expect(radio("Default")).toBeFocused();

  // Space chooses the focused one, and the Tab stop stays on it.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expect(radio("Roomy")).toBeChecked();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(radio("Roomy")).toBeFocused();
});

test("the Tab stop goes with focus that comes by a click or a script", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=list");
  const group = page.getByRole("radiogroup", { name: "Density" });
  const radio = (name: string) => group.getByRole("radio", { name, exact: true });
  const tabStops = group.locator('[role="radio"][tabindex="0"]');
  const focusedRadios = group.getByRole("radio").and(page.locator(":focus"));

  // An arrow to Roomy, then a click on Compact: only Compact takes Tab.
  await radio("Default").focus();
  await page.keyboard.press("ArrowRight");
  await expect(radio("Roomy")).toBeFocused();
  await radio("Compact").click();
  await expect(radio("Compact")).toBeChecked();
  await expect(tabStops).toHaveCount(1);
  await expect(radio("Compact")).toHaveAttribute("tabindex", "0");

  // An arrow to Default, then focus put on Roomy by a script: only Roomy
  // takes Tab, and Tab leaves the group in one step.
  await radio("Compact").focus();
  await page.keyboard.press("ArrowRight");
  await expect(radio("Default")).toBeFocused();
  await radio("Roomy").focus();
  await expect(tabStops).toHaveCount(1);
  await expect(radio("Roomy")).toHaveAttribute("tabindex", "0");
  await page.keyboard.press("Tab");
  await expect(focusedRadios).toHaveCount(0);
  await expect(radio("Compact")).toHaveAttribute("tabindex", "0");
});

test("a grid of choices takes the same keys, and Enter chooses", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=toybox");
  const group = page.getByRole("radiogroup", { name: "Style" });
  const radio = (name: string) => group.getByRole("radio", { name });
  await expect(radio("Pixel art")).toBeChecked();
  await expect(radio("ASCII art")).toHaveAttribute("tabindex", "-1");
  await radio("Pixel art").focus();
  await page.keyboard.press("ArrowRight");
  await expect(radio("ASCII art")).toBeFocused();
  await expect(radio("Pixel art")).toBeChecked();
  await page.keyboard.press("Enter");
  await expect(radio("ASCII art")).toBeChecked();
});

test("color swatches take the same keys", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=appearance");
  const group = page.getByRole("radiogroup", { name: "Accent color" });
  const radios = group.getByRole("radio");
  const chosen = group.getByRole("radio", { checked: true });
  const name = await chosen.getAttribute("aria-label");
  await expect(group.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await chosen.focus();
  await page.keyboard.press("ArrowRight");
  const focused = group.getByRole("radio").and(page.locator(":focus"));
  await expect(focused).toHaveCount(1);
  expect(await focused.getAttribute("aria-label")).not.toBe(name);
  // Still the same choice until Space.
  await expect(group.getByRole("radio", { checked: true })).toHaveAttribute("aria-label", name!);
  expect(await radios.count()).toBeGreaterThan(1);
});
