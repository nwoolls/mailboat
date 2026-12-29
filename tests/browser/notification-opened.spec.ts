import { expect, type Page, test } from "@playwright/test";

/**
 * A new-mail notification opens its conversation, and its Reply button
 * starts a reply there too (Settings, if open, makes way). Which button does
 * what is Rust's (`src-tauri/src/notifications.rs`).
 */
const reply = (page: Page) => page.getByRole("region", { name: "Reply" });

/** Presses a conversation's notification, or its Reply button. */
const press = (page: Page, id: number, withReply: boolean) =>
  page.evaluate(
    ([thread, answer]) =>
      (
        window as unknown as {
          __openNotified: (threadId: number, reply: boolean) => Promise<void>;
        }
      ).__openNotified(thread as number, answer as boolean),
    [id, withReply] as const,
  );

/** Opens a notification of the third conversation; its subject. */
async function open(page: Page, withReply: boolean) {
  const row = page.getByRole("option").nth(2);
  await expect(row).toBeVisible();
  await press(page, Number(await row.getAttribute("data-thread-id")), withReply);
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

test("Reply works for a conversation that isn't in the list on screen", async ({ page }) => {
  // The demo's mail is in the Inbox only.
  await page.addInitScript(() => {
    (window as unknown as { __rowsIn: string[] }).__rowsIn = ["inbox"];
  });
  await page.goto("/tests/browser/harness.html?mode=shell&syncEvents");
  const row = page.getByRole("option").nth(2);
  await expect(row).toBeVisible();
  const id = Number(await row.getAttribute("data-thread-id"));
  await page.getByRole("button", { name: /^Sent/ }).first().click();
  const listed = page.locator(`[role=option][data-thread-id="${id}"]`);
  await expect(listed).toHaveCount(0);
  await press(page, id, true);
  await expect(listed).toHaveAttribute("aria-selected", "true");
  await expect(reply(page).getByRole("textbox", { name: "Message" })).toBeFocused();
});

test("Reply on a notification that started the app works once the mail is there", async ({
  page,
}) => {
  const id = Number(await page.getByRole("option").nth(2).getAttribute("data-thread-id"));
  // Pressed before the window listened: it waits in Rust.
  await page.addInitScript((threadId) => {
    (window as unknown as { __notificationWaiting: unknown }).__notificationWaiting = {
      threadId,
      reply: true,
    };
  }, id);
  await page.reload();
  await expect(page.locator(`[role=option][data-thread-id="${id}"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(reply(page).getByRole("textbox", { name: "Message" })).toBeFocused();
});
