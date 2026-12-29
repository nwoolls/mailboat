import { expect, type Page, test } from "@playwright/test";

/**
 * Sending through an address's own mail server can break off after the
 * server had the email (`maybe_sent`). The message reopens with a note
 * that it may have gone, and Send reads "Send anyway" (the reopening is
 * tested in composeState.test.ts).
 */
const card = (page: Page) => page.locator("section.compose-card");
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).includes("message_send"),
  );

test("a message that may have gone says so, and Send reads Send anyway", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&maybeSent=1");
  await card(page).getByRole("combobox", { name: "To" }).click();
  await page.keyboard.type("maya@x.example,");
  await expect(card(page).locator("[data-address-line=to]")).toContainText("maya@x.example");

  const note = card(page).getByRole("status").filter({ hasText: "may have gone" });
  await expect(note).toBeVisible();
  await expect(card(page).getByRole("alert")).toHaveCount(0);
  await expect(card(page).getByRole("button", { name: "Send", exact: true })).toHaveCount(0);

  await card(page).getByRole("textbox", { name: "Subject" }).click();
  await page.keyboard.insertText("Invoice");
  await card(page).getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("one that may have gone is asked about too, with one Send anyway", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&maybeSent=1");
  await card(page).getByRole("combobox", { name: "To" }).click();
  await page.keyboard.type("maya@x.example,");
  const editor = card(page).getByRole("textbox", { name: "Message" });
  await card(page).getByRole("textbox", { name: "Subject" }).click();
  await page.keyboard.insertText("Invoice");
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("I’ve attached the invoice.");
  await card(page).getByRole("button", { name: "Send anyway" }).click();
  await expect(card(page).getByRole("alert")).toContainText(
    "You mention an attachment, but there isn’t one.",
  );
  expect(await sent(page)).toBe(false);
  await expect(card(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
  // The line's: strict, so it fails if there are two.
  await card(page).getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("a message sent normally has no note", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  await expect(card(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(card(page).getByRole("status").filter({ hasText: "may have gone" })).toHaveCount(0);
});
