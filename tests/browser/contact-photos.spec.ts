import { expect, test } from "@playwright/test";

/**
 * Contact photos (0.7.0): a person's photo from Google Contacts shows on
 * their conversations' rows and beside their emails, in the conversation's
 * own account. Rows of people without one stay as they were, and the
 * reader keeps their initial. The harness gives Maya a photo
 * (`&photos=demo`).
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
  // A row with no one who has a photo shows none.
  await expect(rows.filter({ hasNotText: MAYA }).first().locator("img")).toHaveCount(0);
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
