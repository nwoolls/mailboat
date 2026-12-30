import { expect, test, type Page } from "@playwright/test";

/** Settings on Windows, where running on without a window is a choice. */
const SETTINGS = "/tests/browser/harness.html?mode=settings";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

async function open(page: Page, query: string, userAgent = WINDOWS) {
  await page.addInitScript((value) => {
    Object.defineProperty(navigator, "userAgent", { value });
  }, userAgent);
  await page.goto(SETTINGS + query);
}

test("keeping the app running when its window closes is off until chosen", async ({ page }) => {
  await open(page, "&section=general");
  const toggle = page.getByRole("switch", { name: "Keep running when the window closes" });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(
    "Mail and notifications keep coming. Its icon stays in the notification area.",
  );
  await toggle.click();
  await expect(toggle).toBeChecked();
  // What Rust was asked to save.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { __savedSettings?: { keepRunning: boolean } }).__savedSettings
            ?.keepRunning,
      ),
    )
    .toBe(true);
});

test("elsewhere it isn't offered", async ({ page }) => {
  await open(page, "&section=general", "Mozilla/5.0 (Macintosh)");
  await expect(page.getByText("Update channel")).toBeVisible();
  await expect(page.getByText("Keep running when the window closes")).toHaveCount(0);
});

test("the dot on the icon has a choice only while there's an icon", async ({ page }) => {
  await open(page, "&section=notifications&keepRunning");
  await expect(
    page.getByRole("radiogroup", { name: "Unread dot in the notification area" }),
  ).toBeVisible();
  await page.goto(`${SETTINGS}&section=notifications`);
  await expect(page.getByText("Quiet hours", { exact: true })).toBeVisible();
  await expect(page.getByText("Unread dot")).toHaveCount(0);
  await expect(page.getByText("Unread count", { exact: true })).toHaveCount(0);
});
