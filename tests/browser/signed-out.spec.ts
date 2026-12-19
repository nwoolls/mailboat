import { expect, test, type Page } from "@playwright/test";

/**
 * When Google signs an account out (Milestone 15): the sidebar has no red
 * text, the avatar's menu says why and offers Sign in again, and a notice
 * at the top right does the same, until dismissed.
 */
test("a signed-out account gets a notice and a menu, not red text in the sidebar", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=signedout");
  const notice = page.getByRole("status", { name: "Signed out" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("Google signed you out");
  await expect(notice.getByRole("button", { name: "Sign in again" })).toBeVisible();

  // The sidebar's line is gone; the avatar's own title still says it.
  await expect(page.locator("nav").getByText("Google signed you out")).toHaveCount(0);
  const avatarButton = page.getByRole("button", { name: /menu$/ });
  await expect(avatarButton.locator("[title*='signed you out']")).toHaveCount(1);
  // The red dot on the avatar stays.
  await expect(avatarButton.locator(".bg-danger")).toHaveCount(1);

  // No reason is given: Google's error doesn't say why.
  await expect(notice).not.toContainText("seven days");

  // The avatar's menu: the state, and Sign in again.
  await avatarButton.click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Google signed you out");
  await expect(menu).not.toContainText("seven days");
  await expect(menu.getByRole("menuitem", { name: "Sign in again" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Dismissing hides the notice; the menu still offers the way back in.
  await notice.getByRole("button", { name: /^Dismiss/ }).click();
  await expect(notice).toBeHidden();
  // The sidebar ignores a click that reopens a menu closed a moment ago
  // (300 ms, `lastClose` in Sidebar.tsx): wait just over it.
  const reopenGuardMs = 300;
  await page.waitForTimeout(reopenGuardMs + 100);
  await avatarButton.click();
  await expect(page.getByRole("menuitem", { name: "Sign in again" })).toBeVisible();
});

/**
 * On the free route, in a build with the paid option, the notice also says
 * why Google signs out weekly and where the other route is (docs/PAID.md;
 * design board 7), until "Don't show this again".
 */
const tipPage = (query: string) =>
  `/tests/browser/harness.html?mode=shell&synced=1&signedOut${query}`;

// The license has loaded once Settings lists Subscription (only a build
// with the paid option does), so a missing tip is an answer, not a wait.
async function licenseLoaded(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Subscription" }).first()).toBeVisible();
}

test("on the free route the notice says why, until it's turned off", async ({ page }) => {
  await page.goto(tipPage("&license=none&freeAccounts"));
  const notice = page.getByRole("status", { name: "Signed out" });
  await expect(notice).toContainText("Google ends sign-ins every 7 days");

  // Compare the two opens Settings → Subscription, with both routes.
  await notice.getByRole("button", { name: "Compare the two" }).click();
  const subscription = page.getByRole("region", { name: "Settings: Subscription" });
  await expect(subscription.getByRole("button", { name: "Start free trial" })).toBeVisible();
  await expect(subscription.getByRole("button", { name: "I have a license key" })).toBeVisible();

  // Turned off, it stays off after a reload; the notice itself stays.
  await notice.getByRole("button", { name: "Don’t show this again" }).click();
  await expect(notice).not.toContainText("every 7 days");
  await page.reload();
  await licenseLoaded(page);
  await expect(notice).toContainText("Google signed you out");
  await expect(notice).not.toContainText("every 7 days");
});

test("no tip on the paid route", async ({ page }) => {
  await page.goto(tipPage("&license=active"));
  await licenseLoaded(page);
  const notice = page.getByRole("status", { name: "Signed out" });
  await expect(notice).toContainText("Google signed you out");
  await expect(notice).not.toContainText("every 7 days");
});
