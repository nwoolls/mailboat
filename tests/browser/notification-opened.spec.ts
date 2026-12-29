import { expect, type Page, test } from "@playwright/test";

/**
 * A new-mail notification opens its conversation, and its Reply button
 * starts a reply there too (Settings, if open, makes way). Which button does
 * what is Rust's (`src-tauri/src/notifications.rs`).
 */
const reply = (page: Page) => page.getByRole("region", { name: "Reply" });

/** Opens a notification of the third conversation; its subject. */
async function open(page: Page, withReply: boolean) {
  const row = page.getByRole("option").nth(2);
  await expect(row).toBeVisible();
  const id = Number(await row.getAttribute("data-thread-id"));
  await page.evaluate(
    ([thread, answer]) =>
      (
        window as unknown as {
          __notificationOpened: (threadId: number, reply: boolean) => Promise<void>;
        }
      ).__notificationOpened(thread as number, answer as boolean),
    [id, withReply] as const,
  );
  await expect(row).toHaveAttribute("aria-selected", "true");
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&syncEvents");
});

test("a notification's Reply opens its conversation with a reply started", async ({ page }) => {
  await open(page, true);
  await expect(reply(page).getByRole("textbox", { name: "Message" })).toBeFocused();
});

test("a click on a notification opens its conversation, with no reply", async ({ page }) => {
  await open(page, false);
  await expect(page.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await expect(reply(page)).toHaveCount(0);
});
