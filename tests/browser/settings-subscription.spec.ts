import { expect, test, type Page } from "@playwright/test";

/**
 * Settings → Subscription (docs/PAID.md → The license): listed only on the
 * paid route, with the license's state, a key to enter when it's ending,
 * and removing this computer from the license.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

async function openSubscription(page: Page, query: string) {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1${query}`);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Subscription" }).click();
}

test("Subscription isn't listed off the paid route", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&synced=1");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Subscription" })).toHaveCount(0);
});

test("an active license shows who it's for, its key, its limit and Polar's page", async ({
  page,
}) => {
  await openSubscription(page, "&license=active");
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
  await expect(page.getByText("billing@x.example")).toBeVisible();
  await expect(page.getByText("****-1F37")).toBeVisible();
  await expect(page.getByText(/^Your license covers up to 3 computers\./)).toBeVisible();
  await expect(page.getByRole("button", { name: "Enter a key" })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Polar" }).click();
  await expect.poll(() => order(page)).toContain("license_open:portal");
});

test("a refused license takes a new key, which wakes the sync", async ({ page }) => {
  await openSubscription(page, "&license=refused");
  await expect(page.getByText("Ending", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enter a key" }).click();
  const field = page.getByLabel("License key");
  await expect(field).toBeFocused();

  await field.fill("MADE-UP-UNKNOWN");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByRole("alert")).toContainText("wasn't recognized");
  await expect(field).toBeFocused();

  await field.fill("MADE-UP-KEY");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect.poll(() => order(page)).toContain("sync_now");
});

test("removing this computer asks first, and says when Polar can't be reached", async ({
  page,
}) => {
  await openSubscription(page, "&license=active&deactivate=offline");
  await page.getByRole("button", { name: /^Remove this (Mac|computer)$/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^Remove this (Mac|computer)$/ }).click();
  await expect(dialog).toContainText("Can’t reach Polar right now.");
  expect(await order(page)).toContain("license_deactivate");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
});

test("a removed computer stays on the page, ready for a key", async ({ page }) => {
  await openSubscription(page, "&license=active");
  await page.getByRole("button", { name: /^Remove this (Mac|computer)$/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Remove this (Mac|computer)$/ })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("No license on this computer")).toBeVisible();
  await expect(page.getByText("billing@x.example")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enter a key" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove this/ })).toHaveCount(0);
});
