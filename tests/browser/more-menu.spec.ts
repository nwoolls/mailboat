import { expect, type Page, test } from "@playwright/test";

/**
 * The toolbar's More menu: what has no button on screen, with its keys.
 * What it holds for other selections is in `commands.test.ts`.
 */
async function openMore(page: Page) {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=3&todoist=1");
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.getByTitle("More", { exact: true }).click();
  return page.getByRole("menu", { name: "More" });
}

test("Create a task and Create an event open their forms from More", async ({ page }) => {
  const menu = await openMore(page);
  await expect(menu.getByRole("menuitem", { name: /^Create a task…/ })).toContainText(/T$/);
  await expect(menu.getByRole("menuitem", { name: /^(Mute|Unmute)/ })).toContainText(/m$/);
  // The open conversation has its own.
  await expect(menu.getByRole("menuitem", { name: /^(Reply|Forward|Summarize)/ })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: /^Create a task…/ }).click();
  const task = page.getByRole("dialog", { name: "New task" });
  await expect(task).toBeVisible();
  await expect(menu).toHaveCount(0);
  await task.getByRole("button", { name: "Cancel" }).click();
  await expect(task).toHaveCount(0);
  await page.getByTitle("More", { exact: true }).click();
  // By keyboard: the form takes it from the menu.
  const event = menu.getByRole("menuitem", { name: /^Create an event…/ });
  await event.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "New event" }).getByLabel("Title")).toBeFocused();
});

test("Send again in More opens the email you sent as a new message", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=3");
  await page.getByRole("option").filter({ hasText: "Lisbon in May?" }).first().click();
  await page.getByTitle("More", { exact: true }).click();
  const menu = page.getByRole("menu", { name: "More" });
  await menu.getByRole("menuitem", { name: /^Send again…/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(
    page.getByRole("form", { name: "New message" }).getByRole("textbox", { name: "Subject" }),
  ).toHaveText("Lisbon in May?");
});
