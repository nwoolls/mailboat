import { expect, type Page, test } from "@playwright/test";

/**
 * The search box's keys (owner, 2026-12-04), as search fields on macOS and
 * Windows have them: Return (or ↓) is done typing and takes the keyboard to
 * the results, with the first highlighted; Esc goes back a step at a time (the
 * recent searches put away, the text cleared, then back to the list); `/`
 * comes back with the text selected, so typing replaces it.
 */
const box = (page: Page) => page.getByRole("searchbox", { name: "Search mail" });
const list = (page: Page) => page.getByRole("listbox", { name: "Conversations" });
const recent = (page: Page) => page.getByRole("listbox", { name: "Recent searches" });

/**
 * The row the list points at (the keyboard's row, highlighted but not open,
 * so not `aria-selected`): its place and its name.
 */
const pointedAt = (page: Page) =>
  page.evaluate(() => {
    const id = document
      .querySelector('[role="listbox"][aria-label="Conversations"]')
      ?.getAttribute("aria-activedescendant");
    const row = id ? document.getElementById(id) : null;
    return row
      ? {
          posinset: row.getAttribute("aria-posinset"),
          name: row.getAttribute("aria-label") ?? "",
        }
      : null;
  });

const open = async (page: Page, extra = "") => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${extra}`);
  await expect(list(page).getByRole("option").first()).toBeVisible();
};

const hold = (page: Page) =>
  page.evaluate(() => (window as unknown as { __holdLists: () => void }).__holdLists());
const release = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseLists: () => void }).__releaseLists());
/** Maya's one conversation is listed: the held answer is in and drawn. */
const mayaListed = async (page: Page) => {
  await expect(list(page).getByRole("option")).toHaveCount(1);
  await expect(list(page).getByRole("option").first()).toHaveAttribute("aria-label", /Maya/);
  // A frame for the focus to move, were it going to.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
};

test("Return takes the keyboard to the results, the first highlighted", async ({ page }) => {
  await open(page);
  // Any other search lists the demo's whole Inbox here.
  await box(page).fill("lisbon");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "1" });
  // The list has the keyboard: ↓ moves on.
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "2" });
});

test("Return waits for the results of what was typed", async ({ page }) => {
  await open(page);
  await hold(page);
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  // The results are on their way: the box keeps the focus meanwhile, and
  // the previous list's first row isn't highlighted.
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
  await release(page);
  await expect(list(page)).toBeFocused();
  await expect
    .poll(() => pointedAt(page))
    .toMatchObject({ posinset: "1", name: expect.stringMatching(/Maya/) });
});

test("typing on while the results load keeps the focus in the box", async ({ page }) => {
  await open(page);
  await hold(page);
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  // Even a space, which doesn't change the search.
  await page.keyboard.insertText(" ");
  await release(page);
  await mayaListed(page);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("from:maya ");
  expect(await pointedAt(page)).toBeNull();
});

test("leaving the box while the results load calls it off", async ({ page }) => {
  await open(page);
  await hold(page);
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  // Out and back in before the answer: it's a new visit to the box.
  await box(page).blur();
  await box(page).focus();
  await release(page);
  await mayaListed(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
});

test("where the reader fills the window, Return brings the list back", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await list(page).getByRole("option").nth(1).click();
  // The reader fills the window: the list is folded away behind it.
  const pane = page.locator("section.panel").first();
  await expect.poll(() => pane.evaluate((el) => el.hasAttribute("inert"))).toBe(true);
  await page.keyboard.press("/");
  await box(page).fill("lisbon");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  expect(await pane.evaluate((el) => el.hasAttribute("inert"))).toBe(false);
  // The conversation that was open stays the one selected.
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "2" });
});

test("where the reader fills the window, an open conversation not found gives way", async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await list(page).getByRole("option").filter({ hasNotText: "Maya" }).first().click();
  const pane = page.locator("section.panel").first();
  await expect.poll(() => pane.evaluate((el) => el.hasAttribute("inert"))).toBe(true);
  await page.keyboard.press("/");
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  // The list's keys act on a result: the first, and Return opens it.
  await expect
    .poll(() => pointedAt(page))
    .toMatchObject({ posinset: "1", name: expect.stringMatching(/Maya/) });
  await page.keyboard.press("Enter");
  await expect(list(page).getByRole("option").first()).toHaveAttribute("aria-selected", "true");
});

test("Return highlights the first result, not the end of an old ⇧ range", async ({ page }) => {
  await open(page);
  // ⇧↓ three times: the first row, then a range from it to the third.
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowDown");
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "3" });
  await page.keyboard.press("/");
  // Any other search lists the demo's whole Inbox here, the range's rows too.
  await box(page).fill("lisbon");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "1" });
});

test("↓ with the recent searches put away goes to the results too", async ({ page }) => {
  await open(page);
  await box(page).fill("from:maya");
  await expect(list(page).getByRole("option").first()).toHaveAttribute("aria-label", /Maya/);
  await page.keyboard.press("ArrowDown");
  await expect(list(page)).toBeFocused();
  await expect.poll(() => pointedAt(page)).toMatchObject({ posinset: "1" });
});

test("⇧↓ in the box selects text, and stays there", async ({ page }) => {
  await open(page);
  await box(page).fill("lisbon");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowDown");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
});

const holdGmail = (page: Page) =>
  page.evaluate(() => (window as unknown as { __holdGmailSearch: () => void }).__holdGmailSearch());
const releaseGmail = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __releaseGmailSearch: () => void }).__releaseGmailSearch(),
  );
/** Gmail has been asked (after the text settled), and its answer is held. */
const gmailAsked = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __gmailHeld?: unknown[] }).__gmailHeld?.length ?? 0,
      ),
    )
    .toBe(1);
const frame = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));

test("with no results, Return stays in the box", async ({ page }) => {
  await open(page);
  await holdGmail(page);
  await box(page).fill("no-results");
  await expect(list(page).getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await gmailAsked(page);
  await releaseGmail(page);
  await expect(page.getByText("No matches for “no-results”")).toBeVisible();
  // A frame for the focus to move, were it going to.
  await frame(page);
  await expect(box(page)).toBeFocused();
  // Rows that come later (mail arriving) don't take the keyboard: Return
  // was answered.
  await page.evaluate(() => {
    (window as unknown as { __noResultsFound: boolean }).__noResultsFound = true;
    return (window as unknown as { __invalidateAll: () => Promise<void> }).__invalidateAll();
  });
  await mayaListed(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
});

test("when the cache finds nothing, Return waits for Gmail's results", async ({ page }) => {
  await open(page);
  await holdGmail(page);
  // `subject:` is Gmail's to answer: the cache finds nothing.
  await box(page).fill("from:maya subject:launch");
  await expect(list(page).getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await gmailAsked(page);
  await frame(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();

  await releaseGmail(page);
  await expect(list(page)).toBeFocused();
  await expect
    .poll(() => pointedAt(page))
    .toMatchObject({ posinset: "1", name: expect.stringMatching(/Maya/) });
});

test("when Gmail's search fails, Return stays in the box", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as unknown as { __olderFailsIn: string[] }).__olderFailsIn = ["search"];
  });
  await box(page).fill("from:maya subject:launch");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Couldn’t search Gmail.")).toBeVisible();
  await frame(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
  // Rows that come later don't take the keyboard: Return was answered.
  await page.evaluate(() => {
    (window as unknown as { __gmailFound: boolean }).__gmailFound = true;
    return (window as unknown as { __invalidateAll: () => Promise<void> }).__invalidateAll();
  });
  await mayaListed(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
});

test("offline, Return doesn't wait for Gmail", async ({ page, context }) => {
  await open(page, "&network=app");
  await context.setOffline(true);
  await box(page).fill("from:maya subject:launch");
  // Once the text settles, Gmail's request waits for the connection, and
  // the list says so.
  await expect(page.getByText("Searching Gmail…")).toBeVisible();
  await page.keyboard.press("Enter");
  await frame(page);
  await expect(box(page)).toBeFocused();
  // Back online, Gmail's rows come in, but Return was long ago.
  await context.setOffline(false);
  await mayaListed(page);
  await expect(box(page)).toBeFocused();
  expect(await pointedAt(page)).toBeNull();
});

test("Esc puts the recent searches away, then clears, then leaves", async ({ page }) => {
  await open(page);
  // A recent search that matches what's typed, so the list is offered.
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await page.keyboard.press("/");
  await box(page).fill("from");
  await expect(recent(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(recent(page)).toBeHidden();
  await expect(box(page)).toHaveValue("from");
  await expect(box(page)).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveValue("");
  await expect(box(page)).toBeFocused();
  await expect(recent(page)).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(list(page)).toBeFocused();
});

test("/ selects the search, so typing replaces it", async ({ page }) => {
  await open(page);
  await box(page).fill("from:maya");
  await page.keyboard.press("Enter");
  await expect(list(page)).toBeFocused();
  await page.keyboard.press("/");
  await expect(box(page)).toBeFocused();
  await page.keyboard.insertText("budget");
  await expect(box(page)).toHaveValue("budget");
});
