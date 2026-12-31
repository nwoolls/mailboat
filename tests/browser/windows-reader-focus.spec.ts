import { expect, type Page, test } from "@playwright/test";
import { buttonsGrown, openTextShown, scrollSettled } from "./reader";

/**
 * Focus in the open conversation after a click, on Windows. Chromium
 * (WebView2's engine) focuses a clicked button, which WebKit doesn't: a
 * click on an email's header left focus on its button, so Enter pressed it
 * and a screen reader read the button, not the email (review). The header
 * hands focus to the email's card; other controls in the email keep it.
 */
const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");

async function open(page: Page) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.evaluate(() => (document.documentElement.dataset.platform = "windows"));
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
}

/** Two frames, so whatever the click set off (focus, the email opening) has settled. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

test("a click on an email's header puts focus on the email, not the button", async ({ page }) => {
  await open(page);
  const card = cards(page).last();
  const header = card.locator("[data-email-header]");
  const wasOpen = await header.getAttribute("aria-expanded");
  await header.click();
  await frames(page);
  await expect(card).toBeFocused();
  await expect(card).toHaveAttribute("data-outlined");
  // Enter on the card doesn't press the header: an email the click opened
  // stays open (a closed one opens, as → would).
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  expect(wasOpen).not.toBeNull();
});

test("a click on Details in an email leaves focus on it", async ({ page }) => {
  await open(page);
  const details = page
    .locator(".reader-scroll section[data-message-id]")
    .getByRole("button", { name: "Details" })
    .last();
  await details.click();
  await frames(page);
  await expect(details).toBeFocused();
});

/** The last email with its smiley showing, its header pointed at. */
async function smiley(page: Page) {
  const card = cards(page).last();
  await openTextShown(page);
  await scrollSettled(page);
  // Until a key or a hand moves the reader, it's kept on the first unread email.
  await page.keyboard.press("Shift");
  await card.locator("button[aria-expanded]").first().hover();
  await buttonsGrown(card);
  return { card, button: card.getByRole("button", { name: /^React: / }) };
}
const picker = (page: Page) => page.getByRole("dialog", { name: "React" });

test("Esc from the emojis goes back to the email, not to the smiley clicked", async ({ page }) => {
  await open(page);
  const { card, button } = await smiley(page);
  await button.click();
  await expect(picker(page).getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(card).toBeFocused();
});

test("Esc from the emojis goes back to a smiley pressed from the keyboard", async ({ page }) => {
  await open(page);
  const { button } = await smiley(page);
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(picker(page).getByRole("button").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(button).toBeFocused();
});
