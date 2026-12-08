import { expect, type Page, test } from "@playwright/test";

/**
 * Saved searches (owner, 2026-11-29): a search's results offer "Save
 * search"; a saved one shows in the sidebar's Saved searches section,
 * opens as a folder (its name as the heading, the search beside it, the
 * search box empty), is edited in place in the search box, and is deleted
 * at once with Undo. The whole window, with the demo's Inbox listed.
 */
const searchBox = (page: Page) => page.getByLabel("Search mail").first();
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);
const section = (page: Page) => page.getByText("Saved searches", { exact: true }).first();

test("a search is saved from its results and opens as a folder", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  // Nothing saved: no section.
  await expect(page.getByRole("option").first()).toBeVisible();
  await expect(section(page)).toHaveCount(0);

  await searchBox(page).fill("in:inbox label:Travel");
  await page.getByRole("button", { name: "Save search" }).click();
  const dialog = page.getByRole("dialog", { name: "New saved search" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("in:inbox label:Travel")).toBeVisible();
  await expect(dialog.getByText(/Opens at once/)).toBeVisible();
  await dialog.getByLabel("Name").fill("Trips");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(section(page)).toBeVisible();
  const row = page.getByRole("button", { name: "Trips" }).first();
  await expect(row).toHaveAttribute("aria-current", "page");
  // Opened as a folder: its name heads the list, the search box is empty.
  await expect(page.locator("[data-card-title]")).toHaveText("Trips");
  await expect(searchBox(page)).toHaveValue("");
  await expect(page.getByRole("option").first()).toBeVisible();
});

test("a search only Gmail can answer says so before saving", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await searchBox(page).fill("has:attachment");
  await page.getByRole("button", { name: "Save search" }).click();
  const dialog = page.getByRole("dialog", { name: "New saved search" });
  await expect(dialog.getByText(/Searches Gmail for mail not on this computer yet/)).toBeVisible();
});

test("Edit search changes it in place, with its results as you type", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  await page.getByRole("button", { name: "Travel" }).first().click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(searchBox(page)).toHaveValue("in:inbox label:Travel");
  await expect(page.locator("[data-card-title]")).toContainText("Editing");

  const rows = page.getByRole("option");
  const before = await rows.count();
  await searchBox(page).fill("from:maya");
  // The list shows what the saved search will, before it's saved: only
  // Maya's conversations (the harness lists them for `from:maya`).
  await expect.poll(() => order(page)).toContain("threads_list savedSearchDraft:from:maya all");
  await expect.poll(() => rows.count()).toBeLessThan(before);
  await expect(rows.first()).toContainText("Maya");
  await expect(page.getByRole("button", { name: "Travel" }).first()).toBeVisible();
  const asked = (await order(page)).filter((o) => o === "threads_list savedSearch:1 all").length;
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Back to the saved search (the same one, by its ID), with its new search
  // and its name kept; its list is read again once the save is in.
  await expect
    .poll(
      async () => (await order(page)).filter((o) => o === "threads_list savedSearch:1 all").length,
    )
    .toBeGreaterThan(asked);
  await expect(rows.first()).toContainText("Maya");
  await expect(page.locator("[data-card-title]")).toHaveText("Travel");
  await expect(page.getByText("from:maya", { exact: true })).toBeVisible();
  await expect.poll(() => order(page)).toContain("threads_list savedSearch:1 all");
  await expect(searchBox(page)).toHaveValue("");
});

test("Cancel leaves the search as it was", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  await page.getByRole("button", { name: "Travel" }).first().click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await searchBox(page).fill("from:maya");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("[data-card-title]")).toHaveText("Travel");
  await expect(page.getByText("in:inbox label:Travel")).toBeVisible();
  await expect(searchBox(page)).toHaveValue("");
});

test("Delete happens at once, and Undo brings it back", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const row = page.getByRole("button", { name: "Travel" }).first();
  // Deleted while it's the list shown.
  await row.click();
  await expect(page.locator("[data-card-title]")).toHaveText("Travel");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  // Gone from the sidebar at once; the list goes back to the Inbox.
  await expect(page.getByRole("button", { name: "Travel" })).toHaveCount(0);
  await expect(page.locator("[data-card-title]")).toHaveText("Inbox");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Travel" }).first()).toBeVisible();
});

test("a row's mark stays under the pointer, clear of its ⋮, so its tooltip can show", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const row = page.getByRole("button", { name: "Attachments" }).first();
  const mark = row.locator("[data-row-badge]");
  const menu = page.getByRole("button", { name: "Attachments: saved search options" });
  for (const state of ["resting", "hovered", "selected"]) {
    if (state === "hovered") await row.hover();
    if (state === "selected") await row.click();
    await expect(mark, state).toBeVisible();
    await expect(mark.locator("[title]"), state).toHaveAttribute("title", /Gmail/);
    if (state === "resting") continue;
    const a = (await mark.boundingBox())!;
    const b = (await menu.boundingBox())!;
    expect(a.x + a.width, `${state}: the mark ends before the ⋮`).toBeLessThanOrEqual(b.x);
  }
});

test("a selected saved search keeps its count; the ⋮ shows only under the pointer", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const row = page.getByRole("button", { name: "Travel" }).first();
  const dots = page.getByRole("button", { name: "Travel: saved search options" });
  await row.click();
  await page.mouse.move(900, 500);
  await expect(dots).toHaveCSS("opacity", "0");
  await expect(row.getByText("2", { exact: true })).toBeVisible();
  await row.hover();
  await expect(dots).toHaveCSS("opacity", "1");
  await expect(row.getByText("2", { exact: true })).toBeHidden();
});

test("a saved search for one account shows its ring beside the cloud, close to the count", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1&accounts=2");
  const row = page.getByRole("button", { name: "Attachments" }).first();
  const ring = row.locator("[data-account-mark]");
  await expect(ring).toHaveAttribute("title", "Searches alex@northwind.example only");
  // The ring itself says the same, not just the address.
  await expect(ring.locator("span[title]")).toHaveAttribute(
    "title",
    "Searches alex@northwind.example only",
  );
  await expect(row.locator('[title="Searches Gmail"]')).toBeVisible();
  // Close to the row's right edge: only a three-digit count's room after
  // the marks (which also clears the ⋮).
  const r = (await row.boundingBox())!;
  const m = (await row.locator("[data-row-badge]").boundingBox())!;
  expect(r.x + r.width - (m.x + m.width)).toBeLessThanOrEqual(44);
});

test("a saved search's marks line up from row to row, whatever the count", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=marks&accounts=2");
  await page.mouse.move(900, 500);
  const row = (name: string) => page.getByRole("button", { name }).first();
  const right = async (name: string, mark: string) => {
    const b = (await row(name).locator(mark).boundingBox())!;
    return Math.round(b.x + b.width);
  };
  await expect(row("Receipts").getByText("248", { exact: true })).toBeVisible();
  const ring = "[data-account-mark]";
  const cloud = '[title="Searches Gmail"]';
  // A three-digit count, a two-digit one, and none (a cloud beside the
  // ring instead) leave each ring in the same place.
  const at = await right("Receipts", ring);
  expect(await right("Follow up", ring)).toBe(at);
  expect(await right("Attachments", ring)).toBe(at);
  // A row with no marks keeps its count where the others' are.
  await expect(row("Travel").locator(ring)).toHaveCount(0);
  expect(await right("Travel", "text=7")).toBe(await right("Follow up", "text=26"));
  expect(await right("Attachments", cloud)).toBeGreaterThan(at);
  // A cloud sits in the same place with or without a ring before it.
  expect(await right("Shipping", cloud)).toBe(await right("Attachments", cloud));
});

test("the heading names a saved search's one account, and Edit search can change it", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1&accounts=2");
  const row = page.getByRole("button", { name: "Attachments" }).first();
  await row.click();
  const heading = page.locator("[data-card-title]");
  await expect(heading).toHaveText("Attachments · alex@northwind.example");

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const accounts = page.getByRole("combobox", { name: "Accounts" });
  await expect(accounts).toHaveValue("2");
  await accounts.selectOption({ label: "All accounts" });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Saved for every account: no account in the heading, no ring on the row.
  await expect(heading).toHaveText("Attachments");
  await expect(row.locator("[data-account-mark]")).toHaveCount(0);
});

test("deleting the saved search being edited ends the edit", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const row = page.getByRole("button", { name: "Travel" }).first();
  await row.click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await searchBox(page).fill("from:maya");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.locator("[data-card-title]")).toHaveText("Inbox");
  await expect(page.getByRole("button", { name: "Save as new…" })).toHaveCount(0);
  await expect(searchBox(page)).toHaveValue("");
});

test("Save as new keeps the saved search as it was and adds another", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  await page.getByRole("button", { name: "Travel" }).first().click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await searchBox(page).fill("in:inbox label:Travel from:maya");
  await page.getByRole("button", { name: "Save as new…" }).click();
  const dialog = page.getByRole("dialog", { name: "New saved search" });
  await dialog.getByLabel("Name").fill("Maya's trips");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-card-title]")).toHaveText("Maya's trips");
  await page.getByRole("button", { name: "Travel" }).first().click();
  await expect(page.getByText("in:inbox label:Travel", { exact: true })).toBeVisible();
});

test("a save that fails leaves the saved search's text and accounts as they were", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1&accounts=2");
  const row = page.getByRole("button", { name: "Attachments" }).first();
  await row.click();
  const heading = page.locator("[data-card-title]");
  await expect(heading).toHaveText("Attachments · alex@northwind.example");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("combobox", { name: "Accounts" }).selectOption({ label: "All accounts" });
  // Longer than Rust takes: the save is refused.
  await searchBox(page).fill(`has:attachment ${"x".repeat(1000)}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/That search is too long/)).toBeVisible();
  await expect(heading).toHaveText("Attachments · alex@northwind.example");
  await expect(page.getByText("has:attachment", { exact: true })).toBeVisible();
  await expect(row).toHaveAttribute("aria-current", "page");
});

test("deleting the saved search shown closes its conversation too", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const row = page.getByRole("button", { name: "Travel" }).first();
  await row.click();
  await page.getByRole("option").first().click();
  await expect(page.locator(".reader-scroll")).toBeVisible();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.locator("[data-card-title]")).toHaveText("Inbox");
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
});

test("a saved search asks Gmail for its text, not its ID", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&saved=1");
  // No rows: the list is at its end at once, so Gmail is asked.
  await page.getByRole("button", { name: "Attachments" }).first().click();
  await expect
    .poll(() => order(page))
    .toContain("threads_load_older savedSearchDraft:has:attachment");
  expect(await order(page)).not.toContain("threads_load_older savedSearch:");
});

test("Saved searches folds away like an account, and a new one opens it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const header = page.getByRole("button", { name: "Saved searches" });
  // In a closed fold a row is clipped to nothing and inert (out of reach
  // of the mouse, Tab and screen readers).
  const folded = (name: string) =>
    page
      .getByRole("button", { name })
      .first()
      .evaluate((el) => el.closest("[inert]") !== null);
  await expect(header).toHaveAttribute("aria-expanded", "true");
  expect(await folded("Travel")).toBe(false);

  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await expect.poll(() => folded("Travel")).toBe(true);
  // And painted folded: the fold closes to no height at all.
  await expect
    .poll(() =>
      page
        .getByRole("button", { name: "Travel" })
        .first()
        .evaluate((el) => el.closest("[inert]")!.getBoundingClientRect().height),
    )
    .toBe(0);

  // Remembered between launches.
  await page.reload();
  await expect(header).toHaveAttribute("aria-expanded", "false");
  expect(await folded("Travel")).toBe(true);

  // Saving a search opens the section, so the new one shows where it went.
  await searchBox(page).fill("from:maya");
  await page.getByRole("button", { name: "Save search" }).click();
  const dialog = page.getByRole("dialog", { name: "New saved search" });
  await dialog.getByLabel("Name").fill("From Maya");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => folded("From Maya")).toBe(false);
});

test("a new saved search from the folded section's + opens it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&saved=1");
  const header = page.getByRole("button", { name: "Saved searches" });
  await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "false");

  // The + sits in the header, outside the fold, so it works folded.
  await page.getByRole("button", { name: "New saved search" }).click();
  const dialog = page.getByRole("dialog", { name: "New saved search" });
  await dialog.getByLabel("Search").fill("from:priya");
  await dialog.getByLabel("Name").fill("From Priya");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
  const row = page.getByRole("button", { name: "From Priya" }).first();
  await expect(row).toHaveAttribute("aria-current", "page");
  await expect.poll(() => row.evaluate((el) => el.closest("[inert]") !== null)).toBe(false);
});

test("a saved search for unread mail keeps what's read until it's left, as Unread does", async ({
  page,
}) => {
  // Opening a conversation marks it read, as the app does.
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await searchBox(page).fill("is:unread");
  await page.getByRole("button", { name: "Save search" }).click();
  await page
    .getByRole("dialog", { name: "New saved search" })
    .getByRole("button", { name: "Save" })
    .click();
  const saved = page.getByRole("button", { name: "is:unread" }).first();
  await expect(saved).toHaveAttribute("aria-current", "page");
  const rows = page.getByRole("option");
  const before = await rows.count();
  // Opened, so read; the list is read again (as after any change) and the
  // conversation, no longer unread, is still there.
  const first = rows.first();
  const id = await first.getAttribute("data-thread-id");
  await first.click();
  await expect(page.locator(".reader-scroll")).toBeVisible();
  const refresh = () =>
    page.evaluate(() =>
      (window as unknown as { __invalidateLists: () => Promise<void> }).__invalidateLists(),
    );
  await refresh();
  await expect(page.locator(`[data-thread-id="${id}"]`)).toBeVisible();
  // Kept, shown as read.
  await expect(page.locator(`[data-thread-id="${id}"] [aria-label="Unread"]`)).toHaveCount(0);
  expect(await rows.count()).toBe(before);
  // Left and opened again: only what's still unread.
  await page.getByRole("button", { name: "Inbox", exact: true }).first().click();
  await saved.click();
  await refresh();
  await expect(page.locator(`[data-thread-id="${id}"]`)).toHaveCount(0);
});

/** Saves the search typed as a saved search and opens it. */
async function saveTyped(page: Page, text: string) {
  await searchBox(page).fill(text);
  await page.getByRole("button", { name: "Save search" }).click();
  await page
    .getByRole("dialog", { name: "New saved search" })
    .getByRole("button", { name: "Save" })
    .click();
  const saved = page.getByRole("button", { name: text }).first();
  await expect(saved).toHaveAttribute("aria-current", "page");
  return saved;
}

const refreshLists = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __invalidateLists: () => Promise<void> }).__invalidateLists(),
  );

test("in a saved search for unread mail, one archived while unread still goes", async ({
  page,
}) => {
  // Opening a conversation leaves it as it was (Settings → Viewing: mark
  // read never), so it is still unread when it's archived.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await saveTyped(page, "in:inbox is:unread");
  const first = page.getByRole("option").first();
  const id = await first.getAttribute("data-thread-id");
  await first.click();
  await page.keyboard.press("e");
  await refreshLists(page);
  await expect(page.locator(`[data-thread-id="${id}"]`)).toHaveCount(0);
});

test("a deleted saved search for unread mail comes back from Undo with a fresh list", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const saved = await saveTyped(page, "is:unread");
  const first = page.getByRole("option").first();
  const id = await first.getAttribute("data-thread-id");
  await first.click();
  await refreshLists(page);
  await expect(page.locator(`[data-thread-id="${id}"]`)).toBeVisible();
  await saved.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "is:unread" }).first().click();
  await refreshLists(page);
  await expect(page.getByRole("option").first()).toBeVisible();
  await expect(page.locator(`[data-thread-id="${id}"]`)).toHaveCount(0);
});
