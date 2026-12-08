import { expect, type Page, test } from "@playwright/test";

/**
 * A sign-in code's Copy buttons (the pill in the list and the notice card)
 * go through `code_copy`, which keeps the code out of clipboard history;
 * every other copy goes through `text_copy`. A button that went back to
 * `text_copy` would still copy, so only the command it calls tells them
 * apart (review, 2026-12-06).
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&codes");
});

test("the code in the list is copied as a sign-in code", async ({ page }) => {
  await page.getByTitle("Copy sign-in code 482913").click();
  await expect.poll(() => order(page)).toContain("code_copy:482913");
  expect(await order(page)).not.toContain("text_copy:482913");
});

test("the code in a new-mail notice is copied as a sign-in code", async ({ page }) => {
  // The list is there first, so the shell is listening for new mail.
  await expect(page.getByTitle("Copy sign-in code 482913")).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __arriveCode: () => Promise<void> }).__arriveCode(),
  );
  const notice = page.getByRole("status", { name: "Sign-in codes" });
  await notice.getByTitle("Copy 482913").click();
  await expect.poll(() => order(page)).toContain("code_copy:482913");
  expect(await order(page)).not.toContain("text_copy:482913");
});
