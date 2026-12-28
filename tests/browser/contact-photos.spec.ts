import { expect, test } from "@playwright/test";

/**
 * Contact photos (0.7.0): a person's photo from Google Contacts shows on
 * their conversations' rows and beside their emails, in the conversation's
 * own account. Rows of people without one stay as they were, and the
 * reader keeps their initial. Your own emails show your account's Google
 * profile picture. The harness gives Maya a photo and the personal account
 * a picture (`&photos=demo`).
 */

const MAYA = /Maya/;

test("a row shows the photo of a person who has one, and only theirs", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&photos=demo");
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const maya = rows.filter({ hasText: MAYA }).first();
  await expect(maya.locator("img")).toHaveCount(1);
  await expect(maya.locator("img")).toHaveAttribute("src", /^data:image\//);
  // A row with no one who has a photo shows none (checked once Maya's has
  // loaded, so the photos are in).
  const other = rows.filter({ hasNotText: MAYA }).first();
  await expect(other).toBeVisible();
  await expect(other.locator("img")).toHaveCount(0);
});

test("without photos, rows show none", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  await expect(page.getByRole("listbox", { name: "Conversations" }).locator("img")).toHaveCount(0);
});

test("the reader shows the photo in place of the initial", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&photos=demo");
  await page.getByRole("option").filter({ hasText: MAYA }).first().click();
  const fromMaya = page
    .locator("section[data-message-id]")
    .filter({ has: page.locator(".email-head", { hasText: MAYA }) })
    .first();
  await expect(fromMaya.locator(".email-head img")).toHaveAttribute("src", /^data:image\//);
});

test("your own card shows your account's picture", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&photos=demo");
  await page.getByRole("option").filter({ hasText: MAYA }).first().click();
  const card = page.locator("section[data-message-id]").first();
  const details = card.getByRole("button", { name: "Details" });
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  // Maya's card: her contact photo.
  await card.getByRole("button", { name: /^Maya Chen </ }).click();
  const mayaCard = page.getByRole("menu", { name: "Maya Chen" });
  const mayaSrc = await mayaCard.locator("img").getAttribute("src");
  expect(mayaSrc).toMatch(/^data:image\//);
  await page.keyboard.press("Escape");
  await expect(mayaCard).toBeHidden();
  // Yours: the account's own picture, not Maya's.
  await card.getByRole("button", { name: /^Alex Rivera </ }).click();
  const own = page.getByRole("menu", { name: "Alex Rivera" }).locator("img");
  await expect(own).toHaveAttribute("src", /^data:image\//);
  expect(await own.getAttribute("src")).not.toBe(mayaSrc);
});

// `ownAddresses`: a send-as address is you too, in its own account's mail.
test("mail you sent from an alias shows as you", async ({ page }) => {
  // The harness's OWN_PICTURE, by its color: Maya's is another one.
  const yours = /^data:image\/.*e76f51/;
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&photos=demo&alias=1&from=alias");
  const row = page.getByRole("option").first();
  await expect(row.getByText("me", { exact: true })).toBeVisible();
  await expect(row.getByText("Alex Rivera")).toHaveCount(0);
  await expect(row.locator("img")).toHaveAttribute("src", yours);
  await row.click();
  const card = page.locator("section[data-message-id]").first();
  const head = card.locator(".email-head");
  await expect(head.getByText("me", { exact: true })).toBeVisible();
  await expect(head.locator("img")).toHaveAttribute("src", yours);
  // The line under the header names who it went to.
  await expect(card.getByText(/→ .*Maya.*\bme\b/)).toBeVisible();
  const details = card.getByRole("button", { name: "Details" });
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await card
    .getByRole("button", { name: /^Alex Rivera <alex@northwind/ })
    .first()
    .click();
  const own = page.getByRole("menu", { name: "Alex Rivera" }).locator("img");
  await expect(own).toHaveAttribute("src", yours);
});
