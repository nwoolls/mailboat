import { expect, test } from "@playwright/test";

/** Settings → General → System on Windows, where running on is a choice. */
const OPEN = "/tests/browser/harness.html?mode=settings&section=general";

test("keeping the app running when its window closes is off until chosen", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
  });
  await page.goto(OPEN);
  const toggle = page.getByRole("switch", { name: "Keep running when the window closes" });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(
    "Mail and notifications keep coming. Its icon stays in the notification area.",
  );
  await toggle.click();
  await expect(toggle).toBeChecked();
});

test("elsewhere it isn't offered", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)" });
  });
  await page.goto(OPEN);
  await expect(page.getByText("Update channel")).toBeVisible();
  await expect(page.getByText("Keep running when the window closes")).toHaveCount(0);
});
