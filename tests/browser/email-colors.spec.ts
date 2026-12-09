import { expect, test } from "@playwright/test";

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
 * In the light theme an open email sits on white, as nearly every email is
 * made for (#418): on the glass's gray tint it looked dull. Dark mode keeps
 * the glass, where its colors are remapped for it.
 */
for (const scheme of ["light", "dark"] as const)
  test(`an open email in the ${scheme} theme sits on ${scheme === "light" ? "white" : "the glass"}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/tests/browser/harness.html?mode=inline&colors=2");
    const frame = page.getByTitle("Message content");
    await expect(frame).toBeVisible();
    const card = page.locator("section.message-card").filter({ has: frame });
    await expect(card).toHaveCount(1);
    if (scheme === "light") await expect(card).toHaveCSS("background-color", "rgb(255, 255, 255)");
    else await expect(card).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
  });
