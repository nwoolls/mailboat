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
 * which runs from -10 to +90 points in the light theme, its tint being
 * 10%): 88% by default, 58% at its clearest, solid at its most solid. Dark
 * mode keeps the glass, where its colors are remapped.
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

/** The card's background color and alpha, with the slider set to `adjust`. */
function background(card: Locator, adjust?: string) {
  return card.evaluate((el: HTMLElement, value) => {
    // The card eases its color (transition-colors); read where it lands.
    el.style.transition = "none";
    if (value !== undefined) el.style.setProperty("--glass-sidebar-adjust", value);
    const bg = getComputedStyle(el).backgroundColor;
    // The same color drawn by the browser on a 1px canvas gives its sRGB
    // channels and alpha, whatever notation the browser reports it in.
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = ctx.getImageData(0, 0, 1, 1).data;
    return { white: r === 255 && g === 255 && b === 255, alpha: a / 255 };
  }, adjust);
}

test("an open email in the light theme sits on white that follows the Window slider", async ({
  page,
}) => {
  const card = await openCard(page, "light");
  for (const [adjust, alpha] of [
    [undefined, 0.88],
    ["-10%", 0.58],
    ["0%", 0.88],
  ] as const) {
    const bg = await background(card, adjust);
    expect(bg.white).toBe(true);
    expect(bg.alpha).toBeCloseTo(alpha, 2);
  }
  // The slider's most solid in the light theme: fully opaque.
  expect(await background(card, "90%")).toEqual({ white: true, alpha: 1 });
});

test("an open email in the dark theme sits on the glass", async ({ page }) => {
  const card = await openCard(page, "dark");
  // The glass's own tint: the content color at 7%, as before.
  const bg = await background(card);
  expect(bg.white).toBe(false);
  expect(bg.alpha).toBeCloseTo(0.07, 2);
});
