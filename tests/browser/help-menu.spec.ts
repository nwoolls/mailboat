import { expect, test, type Page } from "@playwright/test";
import brand from "../../brand.json" with { type: "json" };

/**
 * The ways to reach us (docs/PAID.md → Support): GitHub for everyone, and an
 * email for people with a subscription.
 */

const choose = (page: Page, id: string) =>
  page.evaluate(
    (command) =>
      (window as unknown as { __menuCommand: (id: string) => Promise<void> }).__menuCommand(
        command,
      ),
    id,
  );

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1&syncEvents${query}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

/** ⌘K with `text` in its search. Meta, as WebKit's page says it's a Mac on CI's Linux too. */
const palette = async (page: Page, text: string) => {
  await page.keyboard.press("Meta+k");
  await page.getByRole("dialog").getByRole("combobox").fill(text);
};

test("Give feedback on GitHub opens the page to start an issue", async ({ page }) => {
  await open(page, "");
  await choose(page, "feedback");
  await expect.poll(() => order(page)).toContain(`link_open ${brand.repository}/issues/new/choose`);
});

test("Email us starts a message with the version under a line to write on", async ({ page }) => {
  await open(page, "&license=active");
  await palette(page, "email us");
  await page.getByRole("option", { name: "Email us" }).click();
  await expect(page.getByText(brand.support)).toBeVisible();
  const editor = page.locator(".tiptap").filter({ hasText: brand.name });
  const lines = editor.locator("p");
  await lines.first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Could it do this?");
  await expect(lines.first()).toHaveText("Could it do this?");
  await expect(lines.last()).toHaveText(new RegExp(`^${brand.name} 0\\.1\\.0 on \\w+$`));
});

test("Email us chosen over Settings closes them, so the message is on the mail", async ({
  page,
}) => {
  await open(page, "&license=active");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Notifications" })).toBeVisible();
  await choose(page, "emailUs");
  await expect(page.getByText(brand.support)).toBeVisible();
  await expect(page.getByRole("button", { name: "Notifications" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
});

test("Email us is from the account a new message is from, not the open conversation's", async ({
  page,
}) => {
  await open(page, "&license=active&rows=1&accounts=2&workRows=1&workAddress=1");
  const from = page.getByLabel("From", { exact: true });
  await choose(page, "new");
  const usual = await from.inputValue();
  // The second account's conversation, as `workRows` has it.
  const work = page.locator('.thread-row[aria-label*="alex@northwind.example"]');
  await work.first().click();
  await expect(work.first()).toHaveAttribute("aria-selected", "true");
  await choose(page, "emailUs");
  await expect(page.getByText(brand.support)).toBeVisible();
  await expect(from).toHaveValue(usual);
});

for (const [why, query] of [
  ["without a subscription", "&license=none"],
  ["in a build without the paid option", ""],
  ["once the subscription has ended", "&license=endedRefused&paused"],
] as const)
  test(`Email us isn't offered ${why}`, async ({ page }) => {
    await open(page, query);
    await palette(page, "feedback");
    await expect(page.getByRole("option", { name: "Give feedback on GitHub" })).toBeVisible();
    await expect(page.getByRole("option", { name: "Email us" })).toHaveCount(0);
    await page.getByRole("dialog").getByRole("combobox").fill("email us");
    await expect(page.getByRole("option", { name: "Give feedback on GitHub" })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Email us" })).toHaveCount(0);
  });

test("Settings shows the address once a subscription has ended", async ({ page }) => {
  await open(page, "&license=endedRefused&paused");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Subscription" }).click();
  await expect(
    page.getByRole("region", { name: "Settings: Subscription" }).getByText(brand.support),
  ).toBeVisible();
});
