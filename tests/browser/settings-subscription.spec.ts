import { expect, test, type Page } from "@playwright/test";

/**
 * Settings → Subscription (docs/PAID.md → The license): on the paid route,
 * the license's state, a key to enter when it's ending, and removing this
 * computer from the license; on the free route, the paid one beside it;
 * and switching between them (docs/PAID.md → Switching route).
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

/** What switching asked of Rust, in order, without the window's other calls. */
const switchCalls = async (page: Page) =>
  (await order(page)).filter((c) => /^(route_switch|account_add|moved|license_open):/.test(c));

async function openSubscription(page: Page, query: string) {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1${query}`);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Subscription" }).click();
}

test("Subscription isn't listed without the paid option", async ({ page }) => {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1`);
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Notifications" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Subscription" })).toHaveCount(0);
});

test("Settings → Privacy names Polar only with a license here", async ({ page }) => {
  const row = page.getByText("Polar, which sells the subscription");
  const openPrivacy = async (query: string) => {
    await page.goto(`/tests/browser/harness.html?mode=settings&section=privacy${query}`);
    await expect(page.getByRole("heading", { name: "Leaves this computer" })).toBeVisible();
  };
  for (const query of ["", "&license=none"]) {
    await openPrivacy(query);
    await expect(row).toHaveCount(0);
  }
  await openPrivacy("&license=active");
  await expect(row).toBeVisible();
  await expect(page.getByText("Your license", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /change in Subscription$/ }).click();
  expect(await order(page)).toContain("settings_select:subscription");
  // Not read: said so, with no button to a section Settings doesn't list.
  await openPrivacy("&licenseUnread");
  await expect(row).toBeVisible();
  await expect(page.getByText(/Your license couldn't be read/)).toBeVisible();
  await expect(page.getByRole("button", { name: /change in Subscription$/ })).toHaveCount(0);
});

test("on the free route, Subscription offers the paid one beside the one in use", async ({
  page,
}) => {
  await openSubscription(page, "&license=none&freeAccounts");
  await expect(page.getByText("In use")).toBeVisible();
  await expect(page.getByText("You’re signed in this way now.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start free trial" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove this/ })).toHaveCount(0);
});

test("Subscription's cards show the price too", async ({ page }) => {
  await openSubscription(page, "&license=none&freeAccounts&price");
  await expect(page.getByText("$3 a month or $30 a year")).toBeVisible();
  await expect(page.getByText("Free", { exact: true })).toBeVisible();
  await expect(page.getByText("Free for 14 days, no card needed")).toBeVisible();
  await expect(page.getByText("No subscription", { exact: true })).toBeVisible();
  await expect(page.getByText(/trial needs no card/)).toHaveCount(0);
});

test("a license here before the switch can be used for it, or removed", async ({ page }) => {
  // A key entered, then the switch never started: the account still signs
  // in the user's way, and the license is still this computer's.
  await openSubscription(page, "&license=active&freeAccounts");
  await expect(page.getByText("In use")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start free trial" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Remove this (Mac|computer)$/ })).toBeVisible();
  await page.getByRole("button", { name: "Switch with your license" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  expect(await switchCalls(page)).toEqual([
    "route_switch:true",
    "account_add:null",
    "moved:alex@rivera.example",
  ]);
});

test("the two cards stand side by side when there's room, and stack when there isn't", async ({
  page,
}) => {
  const cards = async () => {
    const paid = await page.getByRole("heading", { name: "Sign in with Google" }).boundingBox();
    const own = await page
      .getByRole("heading", { name: "Your own Google credentials" })
      .boundingBox();
    return { paid: paid!, own: own! };
  };
  await page.setViewportSize({ width: 1300, height: 900 });
  await openSubscription(page, "&license=none&freeAccounts");
  let { paid, own } = await cards();
  expect(own.x).toBeGreaterThan(paid.x + paid.width);
  expect(Math.abs(own.y - paid.y)).toBeLessThan(2);
  await page.setViewportSize({ width: 720, height: 900 });
  await expect.poll(async () => (await cards()).own.y).toBeGreaterThan(paid.y + 100);
  ({ paid, own } = await cards());
  expect(Math.abs(own.x - paid.x)).toBeLessThan(2);
});

test("switching to the paid route: confirm, key, then each account signs in", async ({ page }) => {
  await openSubscription(page, "&license=none&freeAccounts&accounts=2");
  await page.getByRole("button", { name: "I have a license key" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /^Switch to .+’s sign-in$/ })).toBeVisible();
  await expect(dialog.getByText("Signs in once more")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByLabel("License key").fill("MADE-UP-KEY");
  await dialog.getByRole("button", { name: "Activate" }).click();
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  await expect(dialog.getByText("Moved")).toHaveCount(2);
  expect(await switchCalls(page)).toEqual([
    "route_switch:true",
    "account_add:null",
    "moved:alex@rivera.example",
    "account_add:null",
    "moved:alex@northwind.example",
  ]);
  await dialog.getByRole("button", { name: "Done" }).click();
  // Now on the paid route: the license, and the way back.
  await expect(page.getByText("billing@x.example")).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch…" })).toBeVisible();
});

test("the switch can't be closed while Polar checks a key", async ({ page }) => {
  await openSubscription(page, "&license=none&freeAccounts&activate=held");
  await page.getByRole("button", { name: "I have a license key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await dialog.getByLabel("License key").fill("MADE-UP-KEY");
  await dialog.getByRole("button", { name: "Activate" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { __releaseActivate: () => void }).__releaseActivate(),
  );
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
});

test("a free trial opens Polar's checkout as the switch goes on", async ({ page }) => {
  await openSubscription(page, "&license=none&freeAccounts");
  await page.getByRole("button", { name: "Start free trial" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Then paste your license key")).toBeVisible();
  expect(await switchCalls(page)).toEqual(["license_open:checkout"]);
});

test("canceling before the key is accepted changes nothing", async ({ page }) => {
  await openSubscription(page, "&license=none&freeAccounts");
  await page.getByRole("button", { name: "I have a license key" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByLabel("License key")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("In use")).toBeVisible();
  expect(await switchCalls(page)).toEqual([]);
});

test("switching to your own credentials leaves the license first", async ({ page }) => {
  await openSubscription(page, "&license=active&configured");
  await page.getByRole("button", { name: "Switch…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Use your own Google credentials?" }),
  ).toBeVisible();
  await expect(dialog.getByText(/leaves your license, freeing its place/)).toBeVisible();
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  expect(await switchCalls(page)).toEqual([
    "route_switch:false",
    "account_add:null",
    "moved:alex@rivera.example",
  ]);
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText("In use")).toBeVisible();
});

test("without a project set up, switching to your own credentials sets one up first", async ({
  page,
}) => {
  await openSubscription(page, "&license=active");
  await page.getByRole("button", { name: "Switch…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Set up my own project" }).click();
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: "Set up your Google Cloud project" }),
  ).toBeVisible();
  expect(await switchCalls(page)).toEqual([]);
});

test("when Polar can't be reached, the switch to your own credentials waits", async ({ page }) => {
  await openSubscription(page, "&license=active&configured&switch=offline");
  await page.getByRole("button", { name: "Switch…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Can’t reach Polar right now");
  await expect(
    dialog.getByRole("heading", { name: "Use your own Google credentials?" }),
  ).toBeVisible();
});

test("a switch finished later picks up where it was left", async ({ page }) => {
  await openSubscription(page, "&license=active&configured&signIn=held");
  await page.getByRole("button", { name: "Switch…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByText("Waiting for you in the browser")).toBeVisible();
  await dialog.getByRole("button", { name: "Finish later" }).click();
  await expect(dialog).toHaveCount(0);
  // The browser sign-in still waiting is canceled.
  expect(await order(page)).toContain("account_add_cancel");
  await expect(page.getByText(/^1 account still needs to sign in once more/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await dialog.getByRole("button", { name: "Sign in to the next account" }).click();
  await page.evaluate(() =>
    (window as unknown as { __releaseSignIn: () => void }).__releaseSignIn(),
  );
  await expect(dialog.getByRole("heading", { name: "All set" })).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/still needs to sign in/)).toHaveCount(0);
});

test("without a limit from Polar, the page names no number", async ({ page }) => {
  await openSubscription(page, "&license=active&limit=none");
  await expect(page.getByText(/^Removing this (Mac|computer) frees its place/)).toBeVisible();
  await expect(page.getByText(/covers/)).toHaveCount(0);
});

test("a computer can't be removed while a new key is being checked", async ({ page }) => {
  await openSubscription(page, "&license=refused&activate=held");
  const remove = page.getByRole("button", { name: /^Remove this (Mac|computer)$/ });
  await page.getByRole("button", { name: "Enter a key" }).click();
  await page.getByLabel("License key").fill("MADE-UP-KEY");
  await page.getByRole("button", { name: "Activate" }).click();
  await expect(page.getByRole("button", { name: "Checking" })).toBeVisible();
  await expect(remove).toBeDisabled();
  await page.evaluate(() =>
    (window as unknown as { __releaseActivate: () => void }).__releaseActivate(),
  );
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
  await expect(remove).toBeEnabled();
});

test("an active license shows who it's for, its key, its limit and Polar's page", async ({
  page,
}) => {
  await openSubscription(page, "&license=active");
  await expect(page.getByText("Checked with Polar today.")).toBeVisible();
  await expect(page.getByText("billing@x.example")).toBeVisible();
  await expect(page.getByText("****-1F37")).toBeVisible();
  await expect(page.getByText(/^Your license covers up to 5 computers\./)).toBeVisible();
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
  await expect.poll(() => order(page)).toContain("sync_now:null");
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
  // The banner above the mail (under Settings) says it too.
  const settings = page.getByRole("region", { name: "Settings: Subscription" });
  await expect(settings.getByText("No license on this computer")).toBeVisible();
  await expect(page.getByText("billing@x.example")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enter a key" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove this/ })).toHaveCount(0);
});

test("a key being typed stays when a check says the old license still works", async ({ page }) => {
  await openSubscription(page, "&license=refused");
  await page.getByRole("button", { name: "Enter a key" }).click();
  await page.getByLabel("License key").fill("MADE-UP-KEY");
  await page.evaluate(async () => {
    const w = window as unknown as {
      __setLicenseState: (state: string) => void;
      __invalidateAll: () => Promise<void>;
    };
    w.__setLicenseState("unverified");
    await w.__invalidateAll();
  });
  await expect(page.getByText("Can’t reach Polar right now.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("License key")).toHaveValue("MADE-UP-KEY");
});

test("Renew tried without luck in Settings: subscribing again opens the key field", async ({
  page,
}) => {
  await openSubscription(page, "&license=endedRefused");
  await expect(page.getByRole("button", { name: "Subscribe again" })).toHaveCount(0);
  await page.getByRole("button", { name: "Renew on Polar" }).click();
  await page.getByRole("button", { name: "Subscribe again" }).click();
  await expect(page.getByLabel("License key")).toBeVisible();
  expect(await switchCalls(page)).toEqual(["license_open:portal", "license_open:checkout"]);
  await expect(page.getByRole("button", { name: "Subscribe again" })).toHaveCount(0);
});
