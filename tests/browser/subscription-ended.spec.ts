import { expect, test, type Page } from "@playwright/test";

/**
 * The banner above the mail once the paid route has stopped
 * (docs/PAID.md → When a subscription ends): what happened, that the mail
 * stays, and the ways on.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

const banner = (page: Page) => page.getByRole("status", { name: "Subscription" });

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1${query}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

test("an ended subscription pauses sync and says so above the mail", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await expect(banner(page).getByText("Your subscription has ended")).toBeVisible();
  await expect(banner(page).getByText(/paused\. Your mail stays here/)).toBeVisible();
  // The account reads as paused, not failing: no error line in the sidebar.
  await expect(page.getByRole("img", { name: /Sync paused/ }).first()).toBeAttached();
  await expect(page.getByText("The paid option's license has ended")).toHaveCount(0);
});

test("no banner while the license holds, or on the free route", async ({ page }) => {
  await open(page, "&license=refused");
  await expect(banner(page)).toHaveCount(0);
  await open(page, "&license=endedRefused&freeAccounts");
  await expect(banner(page)).toHaveCount(0);
  await open(page, "");
  await expect(banner(page)).toHaveCount(0);
});

test("a license Polar hasn't confirmed for a week says it may come back", async ({ page }) => {
  await open(page, "&license=ended&paused");
  await expect(banner(page).getByText("Can’t confirm your subscription")).toBeVisible();
  await expect(banner(page).getByText(/start again once Polar confirms it/)).toBeVisible();
});

test("Renew opens Polar's page", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Renew on Polar" }).click();
  await expect.poll(() => order(page)).toContain("license_open:portal");
});

test("Renew tried without luck: subscribing again opens the checkout, then the key", async ({
  page,
}) => {
  await open(page, "&license=endedRefused&paused");
  const again = banner(page).getByRole("button", { name: "Subscribe again" });
  await expect(again).toHaveCount(0);
  await banner(page).getByRole("button", { name: "Renew on Polar" }).click();
  await expect(banner(page).getByText(/Nothing to renew there\?/)).toBeVisible();
  await again.click();
  await expect.poll(() => order(page)).toContain("license_open:checkout");
  // A new subscription has a new key.
  await expect(page.getByLabel("License key")).toBeVisible();
});

test("a banner that comes back starts over, without the line about subscribing again", async ({
  page,
}) => {
  const setState = (state: string) =>
    page.evaluate((s) => {
      const w = window as unknown as {
        __setLicenseState: (state: string) => void;
        __invalidateAll: () => void;
      };
      w.__setLicenseState(s);
      w.__invalidateAll();
    }, state);
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Renew on Polar" }).click();
  await expect(banner(page).getByRole("button", { name: "Subscribe again" })).toBeVisible();
  await setState("active");
  await expect(banner(page)).toHaveCount(0);
  await setState("endedRefused");
  await expect(banner(page)).toBeVisible();
  await expect(banner(page).getByRole("button", { name: "Subscribe again" })).toHaveCount(0);
});

test("without a checkout in this build, there's no subscribing again", async ({ page }) => {
  await open(page, "&license=endedRefused&paused&checkout=0");
  await banner(page).getByRole("button", { name: "Renew on Polar" }).click();
  await expect.poll(() => order(page)).toContain("license_open:portal");
  await expect(banner(page).getByRole("button", { name: "Subscribe again" })).toHaveCount(0);
});

test("Enter a key opens Subscription with its field, and a key ends the banner", async ({
  page,
}) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Enter a key" }).click();
  const field = page.getByLabel("License key");
  await expect(field).toBeVisible();
  await field.fill("MADE-UP-KEY");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test("the field opens once: Subscription opened later shows it closed", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Enter a key" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("License key")).toHaveCount(0);
  await page.getByRole("button", { name: "Notifications" }).click();
  await page.getByRole("button", { name: "Subscription" }).click();
  await expect(page.getByRole("button", { name: "Enter a key" })).toBeVisible();
  await expect(page.getByLabel("License key")).toHaveCount(0);
});

test("leaving Subscription without Cancel drops the key request", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Enter a key" }).click();
  await expect(page.getByLabel("License key")).toBeVisible();
  await page.getByRole("button", { name: "Notifications" }).click();
  await page.getByRole("button", { name: "Subscription" }).click();
  await expect(page.getByRole("button", { name: "Enter a key" })).toBeVisible();
  await expect(page.getByLabel("License key")).toHaveCount(0);
});

test("Use your own Google Cloud project starts the switch", async ({ page }) => {
  await open(page, "&license=endedRefused&paused&configured");
  await banner(page).getByRole("button", { name: "Use your own Google Cloud project" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Use your own Google credentials?" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  // On the user's own credentials now: nothing has stopped.
  await expect(banner(page)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await order(page)).toContain("route_switch:false");
});
