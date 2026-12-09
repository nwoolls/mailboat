import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * "Original colors" floated over the top right of the email and hid the
 * end of its first line (owner, 2026-10-21 and 10-24: "obscuring email
 * text isn't an option"). It now sits in the line above the email: beside
 * "Block images" when that's shown, or on a line of its own.
 */
for (const [colors, what] of [
  ["1", "beside Block images"],
  ["2", "on its own line"],
] as const)
  test(`the colors switch sits above the email, ${what}`, async ({ page }) => {
    await page.goto(`/tests/browser/harness.html?mode=inline&colors=${colors}`);
    const frame = page.getByTitle("Message content");
    await expect(frame).toBeVisible();
    const button = page.getByRole("button", { name: "Original colors" });
    await expect(button).toBeVisible();
    await expect(page.getByRole("button", { name: "Block images" })).toHaveCount(
      colors === "1" ? 1 : 0,
    );
    const b = (await button.boundingBox())!;
    const f = (await frame.boundingBox())!;
    expect(b.y + b.height).toBeLessThanOrEqual(f.y);
  });

/**
 * In the light theme an open email sits on translucent white, as nearly
 * every email is made for (#418): on the glass's gray tint it looked dull.
 * The white follows the Window transparency slider (`--glass-sidebar-adjust`,
 * -10 to +93.5 points): 88% by default, 58% at its clearest, solid at its
 * most solid. Dark mode keeps the glass, where its colors are remapped.
 */
async function openCard(page: Page, scheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto("/tests/browser/harness.html?mode=inline&colors=2");
  const frame = page.getByTitle("Message content");
  await expect(frame).toBeVisible();
  const card = page.locator("section.message-card").filter({ has: frame });
  await expect(card).toHaveCount(1);
  return card;
}

/** The card's background as white and alpha, or null if it isn't white. */
function whiteAlpha(card: Locator, adjust?: string) {
  return card.evaluate((el: HTMLElement, value) => {
    // The card eases its color (transition-colors); read where it lands.
    el.style.transition = "none";
    if (value !== undefined) el.style.setProperty("--glass-sidebar-adjust", value);
    const bg = getComputedStyle(el).backgroundColor;
    const srgb = /^(?:color\(srgb 1 1 1|oklab\(1 0 0)(?: \/ ([\d.]+))?\)$/.exec(bg);
    if (srgb) return srgb[1] === undefined ? 1 : Number(srgb[1]);
    const rgb = /^rgba?\(255, 255, 255(?:, ([\d.]+))?\)$/.exec(bg);
    if (rgb) return rgb[1] === undefined ? 1 : Number(rgb[1]);
    return null;
  }, adjust);
}

test("an open email in the light theme sits on white that follows the Window slider", async ({
  page,
}) => {
  const card = await openCard(page, "light");
  expect(await whiteAlpha(card)).toBeCloseTo(0.88, 2);
  expect(await whiteAlpha(card, "-10%")).toBeCloseTo(0.58, 2);
  expect(await whiteAlpha(card, "93.5%")).toBeCloseTo(1, 2);
  expect(await whiteAlpha(card, "0%")).toBeCloseTo(0.88, 2);
});

test("an open email in the dark theme sits on the glass", async ({ page }) => {
  const card = await openCard(page, "dark");
  expect(await whiteAlpha(card)).toBeNull();
});
