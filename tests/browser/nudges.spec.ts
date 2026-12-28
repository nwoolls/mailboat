import { expect, type Page, test } from "@playwright/test";

/**
 * Mail that needs a reply and mail waiting for an answer
 * (`mail_core::nudges`): the views, the mark in the Inbox, and dismissing.
 */
async function open(page: Page, params = "&nudges=1") {
  // Opening a conversation leaves it as it was.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${params}`);
  await expect(page.getByRole("option").first()).toBeVisible();
}

const view = (page: Page, name: string) =>
  page.locator("nav").first().getByRole("button", { name, exact: true });

test("the Inbox marks mail to reply to, and only that", async ({ page }) => {
  await open(page);
  await expect(page.locator("[data-needs-reply]")).toHaveCount(1);
  const row = page.getByRole("option").nth(1);
  await expect(row.locator("[data-needs-reply]")).toHaveText("Needs reply");
  await expect(row).toHaveAccessibleName(/needs reply/);
});

test("To Reply and Waiting are in the sidebar only when something is in them", async ({ page }) => {
  await open(page, "");
  await expect(view(page, "Starred")).toBeVisible();
  await expect(view(page, "To Reply")).toHaveCount(0);
  await expect(view(page, "Waiting")).toHaveCount(0);

  await open(page);
  await view(page, "To Reply").click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option")).toContainText("Received 3 days ago");
  await expect(page.locator("[data-needs-reply]")).toHaveCount(0);
  await view(page, "Waiting").click();
  await expect(page.getByRole("option")).toContainText("Sent 5 days ago");
});

test("No reply needed takes it out, and Undo puts it back", async ({ page }) => {
  await open(page);
  await view(page, "To Reply").click();
  await page.getByRole("option").first().click();
  const note = page.getByText("Needs a reply. Received 3 days ago.");
  await expect(note).toBeVisible();
  await page.getByRole("button", { name: "No reply needed" }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole("option")).toHaveCount(0);
  // The view stays while it's the one on screen.
  await expect(view(page, "To Reply")).toBeVisible();

  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(1);
});

test("a dismissal that isn't saved says so and changes nothing", async ({ page }) => {
  await open(page);
  await view(page, "Waiting").click();
  await page.getByRole("option").first().click();
  await expect(page.getByText("No answer yet. Sent 5 days ago.")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __refuseNudge: boolean }).__refuseNudge = true;
  });
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText(/Couldn’t save/)).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(1);
});

test("Settings has a switch for each, and turning one off leaves the other on", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=viewing");
  const reply = page.getByRole("switch", { name: "Mail that needs a reply" });
  const waiting = page.getByRole("switch", { name: "Mail you’re waiting on" });
  await expect(reply).toHaveAttribute("aria-checked", "true");
  await expect(waiting).toHaveAttribute("aria-checked", "true");
  await waiting.click();
  await expect(waiting).toHaveAttribute("aria-checked", "false");
  await expect(reply).toHaveAttribute("aria-checked", "true");
});
