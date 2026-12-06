import { expect, test } from "@playwright/test";

/**
 * A `mailto:` link that reaches Rust's queue in the moment the window
 * starts listening isn't left waiting for the next link: the app listens
 * first, then takes what's queued. The harness sends the link's event
 * right after the app's first take, which, when the app took before
 * listening, nobody heard.
 */
test("a link queued while the window starts listening opens a new message", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&mailto=late");
  const card = page.locator("section.compose-card");
  await expect(card.getByRole("textbox", { name: "Subject" })).toHaveText("Sent from a link");
});
