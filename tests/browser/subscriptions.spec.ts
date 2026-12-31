import { expect, type Page, test } from "@playwright/test";
import { foldsMoving } from "./sidebar";

/**
 * The Subscriptions view (owner, 2026-12-17, mockup A): a sidebar row
 * (last in All accounts, under More after Trash in each account) opens the
 * mailing lists of the last 30 days in the list and
 * reader's place. Unsubscribe asks first; a list left stays, dimmed, until
 * the view is left. The fake Rust side (`subscriptions_*` in harness.tsx)
 * answers made-up lists.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

const view = (page: Page) => page.getByRole("region", { name: "Subscriptions" });
const rows = (page: Page) => view(page).getByRole("listitem");

const allAccountsRow = (page: Page) =>
  page.locator("nav").first().getByRole("button", { name: "Subscriptions" }).first();

async function load(page: Page, extra = "") {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=3&accounts=2${extra}`);
}

async function open(page: Page, extra = "") {
  await load(page, extra);
  await allAccountsRow(page).click();
  await expect(view(page)).toBeVisible();
}

test("lists busiest first, one row per account's list", async ({ page }) => {
  await open(page);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(0)).toContainText("Paperleaf");
  await expect(rows(page).nth(0)).toContainText("23 emails");
  await expect(rows(page).nth(1)).toContainText("Riverside Climbers");
  // Two accounts: each row says whose list it is.
  await expect(rows(page).nth(1).getByLabel("alex@northwind.example")).toBeVisible();
  await expect(rows(page).nth(2)).toContainText("3 emails");
  // The mail underneath can't be reached.
  await expect(page.getByRole("listbox").first()).not.toBeVisible();
});

test("unsubscribing asks first, then the row stays dimmed until the view is left", async ({
  page,
}) => {
  await open(page);
  const paperleaf = rows(page).nth(0);
  await paperleaf.getByRole("button", { name: "Unsubscribe" }).click();
  const dialog = page.getByRole("dialog", { name: "Unsubscribe from Paperleaf?" });
  await expect(dialog).toContainText("A few more emails may arrive");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await order(page)).filter((c) => c.startsWith("message_unsubscribe"))).toEqual([]);

  await paperleaf.getByRole("button", { name: "Unsubscribe" }).click();
  await dialog.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await order(page)).toContain("message_unsubscribe:9101");
  // Read again (Rust no longer lists it), and still shown, left.
  await expect(rows(page)).toHaveCount(3);
  await expect(paperleaf).toContainText("Unsubscribed");
  await expect(paperleaf.getByRole("button", { name: "Unsubscribe" })).toHaveCount(0);

  // Back to the mail and here again: it's gone.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  await page.locator("nav").first().getByRole("button", { name: "Subscriptions" }).first().click();
  await expect(rows(page)).toHaveCount(2);
  await expect(view(page)).not.toContainText("Paperleaf");
});

test("a list left from its email is gone when the view opens", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    "/tests/browser/harness.html?mode=shell&rows=1&accounts=2&conversation=all&unsubscribe=oneClick&readerList=1",
  );
  // Seen once, so the view has an answer it could open on again.
  await allAccountsRow(page).click();
  await expect(rows(page).nth(0)).toContainText("Paperleaf");
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);

  await page.getByRole("option").first().click();
  const email = page.locator(".reader-scroll section[data-message-id]").last();
  await email.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  const reads = async () => (await order(page)).filter((c) => c === "subscriptions_list").length;
  const before = await reads();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from .+\?$/ });
  await dialog.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // Read again at once, with the view closed: opening it shows no old answer.
  await expect.poll(reads).toBe(before + 1);

  // Kept as it happens: the old answer could show for only a moment.
  await page.evaluate(() => {
    const w = window as unknown as { __sawLeft: boolean };
    w.__sawLeft = false;
    new MutationObserver(() => {
      const shown = document.querySelector('section[aria-label="Subscriptions"]');
      if (shown?.textContent?.includes("Paperleaf")) w.__sawLeft = true;
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await allAccountsRow(page).click();
  await expect(rows(page)).toHaveCount(2);
  expect(await page.evaluate(() => (window as unknown as { __sawLeft: boolean }).__sawLeft)).toBe(
    false,
  );
});

test("a list left on its website keeps its row, and its button says it opens a page", async ({
  page,
}) => {
  await open(page);
  const northwind = rows(page).nth(2);
  await expect(northwind.locator("button svg")).toHaveCount(1);
  await expect(rows(page).nth(0).locator("button svg")).toHaveCount(0);
  await northwind.getByRole("button", { name: "Unsubscribe" }).click();
  const dialog = page.getByRole("dialog", { name: "Unsubscribe on Northwind Books’s website?" });
  await dialog.getByRole("button", { name: "Open the page" }).click();
  await expect(dialog).toHaveCount(0);
  // The app can't know the page was finished.
  await expect(northwind.getByRole("button", { name: "Unsubscribe" })).toBeVisible();
});

test("a list's name shows its emails, as a search in its account", async ({ page }) => {
  await open(page);
  await rows(page).nth(1).getByRole("button", { name: "Riverside Climbers" }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Search mail" })).toHaveValue(
    "from:climbers@lists.riverside.example",
  );
  // Only in account 2, whose list it is.
  await expect
    .poll(() => order(page))
    .toContain("threads_list search:from:climbers@lists.riverside.example 2");
});

test("is last in All accounts, and under More after Trash in each account", async ({ page }) => {
  await load(page);
  const nav = page.locator("nav").first();
  // All accounts ends with All Mail, then Subscriptions.
  await expect(allAccountsRow(page)).toBeVisible();
  const buttons = (await nav.getByRole("button").allTextContents()).map((t) => t.trim());
  expect(buttons.indexOf("Subscriptions")).toBe(buttons.indexOf("All Mail") + 1);

  // The second account's More: Trash, then Subscriptions.
  const more = nav.getByRole("button", { name: "More", exact: true }).nth(1);
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => foldsMoving(page)).toBe(0);
  const fold = more.locator("xpath=../following-sibling::div[1]");
  const names = await fold.getByRole("button").allTextContents();
  expect(names.slice(-2)).toEqual(["Trash", "Subscriptions"]);

  // That account's lists only, and its row is the current one.
  await fold.getByRole("button", { name: "Subscriptions" }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Riverside Climbers");
  // One account: no account dots.
  await expect(rows(page).first().getByLabel("alex@northwind.example")).toHaveCount(0);
});

test("Settings and a search take its place; it covers the toolbar's actions", async ({ page }) => {
  await load(page);
  await page.getByRole("option").first().click();
  const archive = page.locator("[data-toolbar-end]").getByRole("button").first();
  await expect(archive).toBeEnabled();
  await allAccountsRow(page).click();
  await expect(view(page)).toBeVisible();
  // The selected conversation is hidden: no action reaches it.
  await expect(archive).toBeDisabled();

  await page.getByRole("searchbox", { name: "Search mail" }).fill("from:maya");
  await expect(view(page)).toHaveCount(0);

  await page.getByRole("searchbox", { name: "Search mail" }).fill("");
  await allAccountsRow(page).click();
  await expect(view(page)).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(view(page)).toHaveCount(0);
  // Esc closes Settings and goes back to the mail, not to Subscriptions.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option").first()).toBeVisible();
  await expect(view(page)).toHaveCount(0);
});

test("a folder in the sidebar closes the view", async ({ page }) => {
  await open(page);
  await page.locator("nav").first().getByRole("button", { name: "Inbox" }).first().click();
  await expect(view(page)).toHaveCount(0);
});

test("shows its progress while it finds lists, and nothing to show after", async ({ page }) => {
  await open(page, "&subscriptions=0&subscriptionsFill=1");
  const status = view(page).getByRole("status");
  await expect(status).toContainText(
    "Finding mailing lists in the last 30 days of mail… 0 of 120 emails",
  );
  // No "nothing here" while it's still looking.
  await expect(view(page)).not.toContainText("No mailing lists");
  await step(page, 25);
  await expect(status).toContainText("25 of 120 emails");
  // A list found by that batch shows up while it goes on.
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Paperleaf");
  await step(page, 120);
  await expect(status).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
});

test("says so when finding lists stopped on an error", async ({ page }) => {
  await open(page, "&subscriptions=0&subscriptionsFill=1");
  await step(page, 120, true);
  await expect(view(page)).toContainText("Couldn’t check all your recent mail for lists.");
  await expect(view(page)).not.toContainText("Finding mailing lists");
});

test("says so when finding lists couldn't start", async ({ page }) => {
  await open(page, "&subscriptions=0&subscriptionsFill=error");
  await expect(view(page)).toContainText("Couldn’t check all your recent mail for lists.");
  // Not "nothing here": it couldn't look.
  await expect(view(page)).not.toContainText("No mailing lists");
});

test("opening it moves focus to it and leaves the mail behind it unselected", async ({ page }) => {
  await load(page);
  await page.getByRole("option").first().click();
  await expect(page.getByRole("option", { selected: true })).toHaveCount(1);
  await allAccountsRow(page).click();
  await expect(view(page).getByRole("heading", { name: "Subscriptions" })).toBeFocused();
  // Commands from the menu or the palette have nothing to act on.
  await page.keyboard.press("Escape");
  await expect(view(page)).toHaveCount(0);
  await expect(page.getByRole("option").first()).toBeVisible();
  await expect(page.getByRole("option", { selected: true })).toHaveCount(0);
});

const step = (page: Page, done: number, failed = false) =>
  page.evaluate(
    ([d, f]) =>
      (window as unknown as { __fillStep: (n: number, f: boolean) => Promise<void> }).__fillStep(
        d as number,
        f as boolean,
      ),
    [done, failed] as const,
  );
