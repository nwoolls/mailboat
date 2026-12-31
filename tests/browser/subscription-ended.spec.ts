import { expect, test, type Page } from "@playwright/test";

/**
 * The banner above the mail once the paid route has stopped
 * (docs/PAID.md → When a subscription ends): what happened, that the mail
 * stays, and the ways on.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

const banner = (page: Page) => page.getByRole("status", { name: "Subscription" });

const again = (page: Page) => banner(page).getByRole("button", { name: "Subscribe again" });

/** A check changes the license's state, and the page reads it again. */
const setState = (page: Page, state: string) =>
  page.evaluate(async (s) => {
    const w = window as unknown as {
      __setLicenseState: (state: string) => void;
      __invalidateAll: () => Promise<void>;
    };
    w.__setLicenseState(s);
    await w.__invalidateAll();
  }, state);

/** Two frames, so an answer already given has been drawn. */
const drawn = (page: Page) =>
  page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );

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

test("a license Freemius hasn't confirmed for a week says it may come back", async ({ page }) => {
  await open(page, "&license=ended&paused");
  await expect(banner(page).getByText("Can’t confirm your subscription")).toBeVisible();
  await expect(banner(page).getByText(/paused until it does/)).toBeVisible();
});

test("renewing comes first for an ended subscription, a key when there's no license here", async ({
  page,
}) => {
  const own = "Use your own Google Cloud project";
  for (const [state, buttons] of [
    ["endedRefused", ["Renew on Freemius", "Enter a key", own]],
    ["ended", ["Renew on Freemius", "Enter a key", own]],
    // Taken off this computer: the subscription may be fine, so nothing says to renew it.
    ["none", ["Enter a key", "Open Freemius", own]],
  ] as const) {
    await open(page, `&license=${state}&paused`);
    await expect(banner(page).getByRole("button")).toHaveText([...buttons]);
  }
});

test("Renew opens the license's own checkout, with nothing about subscribing again", async ({
  page,
}) => {
  await open(page, "&license=endedRefused&paused&renew=checkout");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await expect.poll(() => order(page)).toContain("license_renew");
  await drawn(page);
  await expect(again(page)).toHaveCount(0);
});

test("Renew pressed twice asks once", async ({ page }) => {
  await open(page, "&license=endedRefused&paused&renew=held");
  const renew = banner(page).getByRole("button", { name: "Renew on Freemius" });
  await renew.click();
  await renew.click();
  await page.evaluate(() => (window as unknown as { __releaseRenew: () => void }).__releaseRenew());
  await expect(again(page)).toBeVisible();
  expect((await order(page)).filter((c) => c === "license_renew")).toHaveLength(1);
});

test("Renew in Settings, pressed while the banner's is still asking, asks no more", async ({
  page,
}) => {
  await open(page, "&license=endedRefused&paused&renew=held");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await banner(page).getByRole("button", { name: "Enter a key" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("region", { name: "Settings: Subscription" })
    .getByRole("button", { name: "Renew on Freemius" })
    .click();
  await drawn(page);
  expect((await order(page)).filter((c) => c === "license_renew")).toHaveLength(1);
});

for (const [state, button, lead] of [
  ["endedRefused", "Renew on Freemius", /Nothing to renew there\?/],
  ["ended", "Renew on Freemius", /Nothing to renew there\?/],
  ["none", "Open Freemius", /No subscription there\?/],
] as const)
  test(`${button} tried without luck (${state}): subscribing again opens the checkout, then the key`, async ({
    page,
  }) => {
    await open(page, `&license=${state}&paused`);
    await expect(banner(page)).toBeVisible();
    await expect(again(page)).toHaveCount(0);
    await banner(page).getByRole("button", { name: button }).click();
    await expect(banner(page).getByText(lead)).toBeVisible();
    await again(page).click();
    await expect.poll(() => order(page)).toContain("license_open:checkout");
    // A new subscription has a new key.
    await expect(page.getByLabel("License key")).toBeFocused();
  });

test("the line about subscribing again stays while the subscription is still over", async ({
  page,
}) => {
  await open(page, "&license=ended&paused");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await expect(again(page)).toBeVisible();
  await setState(page, "endedRefused");
  await expect(banner(page).getByText("Your subscription has ended")).toBeVisible();
  await expect(again(page)).toBeVisible();
});

test("a banner that comes back starts over, without the line about subscribing again", async ({
  page,
}) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await expect(again(page)).toBeVisible();
  await setState(page, "active");
  await expect(banner(page)).toHaveCount(0);
  await setState(page, "endedRefused");
  await expect(banner(page)).toBeVisible();
  await expect(again(page)).toHaveCount(0);
});

test("removing this computer after Renew was tried starts the line over", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await expect(again(page)).toBeVisible();
  await setState(page, "none");
  await expect(banner(page).getByRole("button", { name: "Open Freemius" })).toBeVisible();
  await expect(again(page)).toHaveCount(0);
  await banner(page).getByRole("button", { name: "Open Freemius" }).click();
  await expect(banner(page).getByText(/No subscription there\?/)).toBeVisible();
});

test("without a checkout in this build, there's no subscribing again", async ({ page }) => {
  await open(page, "&license=endedRefused&paused&checkout=0");
  await banner(page).getByRole("button", { name: "Renew on Freemius" }).click();
  await expect.poll(() => order(page)).toContain("license_renew");
  await drawn(page);
  await expect(again(page)).toHaveCount(0);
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
  await expect(page.getByText("Checked with Freemius today.")).toBeVisible();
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
    dialog.getByRole("heading", { name: "Use your own Google Cloud project?" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  // On the user's own credentials now: nothing has stopped.
  await expect(banner(page)).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await order(page)).toContain("route_switch:false");
});
