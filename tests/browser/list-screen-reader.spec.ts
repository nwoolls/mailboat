import { expect, type Page, test } from "@playwright/test";

/**
 * The conversation list for screen readers (docs/ROADMAP.md, 0.5.0): focus
 * stays on the list while ↑ / ↓ move the selection, so the list points at
 * the selected row (`aria-activedescendant`), which VoiceOver follows. Each
 * row says where it is in the list and reads as words, not drawn marks.
 */
const list = (page: Page) => page.getByRole("listbox", { name: "Conversations" });

/** The ID of the row the list points at, and whether it's the selected one. */
const pointedAt = (page: Page) =>
  page.evaluate(() => {
    const box = document.querySelector('[role="listbox"][aria-label="Conversations"]')!;
    const id = box.getAttribute("aria-activedescendant");
    const row = id ? document.getElementById(id) : null;
    return {
      posinset: row?.getAttribute("aria-posinset") ?? null,
      selected: row?.getAttribute("aria-selected") ?? null,
    };
  });

test("↑ / ↓ move the row the list points at, with focus left on the list", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const rows = page.getByRole("option");
  await rows.first().click();
  await expect(list(page)).toBeFocused();
  await expect.poll(() => pointedAt(page)).toEqual({ posinset: "1", selected: "true" });

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => pointedAt(page)).toEqual({ posinset: "3", selected: "true" });
  await expect(list(page)).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect.poll(() => pointedAt(page)).toEqual({ posinset: "2", selected: "true" });
});

test("each row says its place in the list and reads as words", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const first = page.getByRole("option").first();
  await expect(first).toBeVisible();
  await expect(first).toHaveAttribute("aria-posinset", "1");
  // The demo's Inbox is one page: the last row's place is the list's size.
  await list(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  const last = page.getByRole("option").last();
  const size = await last.getAttribute("aria-setsize");
  expect(Number(size)).toBeGreaterThan(1);
  await expect(last).toHaveAttribute("aria-posinset", size!);
  await list(page).evaluate((el) => (el.scrollTop = 0));
  // The name holds the subject and the date shown on the row.
  const subject = (await first.locator(".truncate").nth(1).textContent())!.trim();
  const date = (await first.locator(".ml-auto.shrink-0").textContent())!.trim();
  const name = (await first.getAttribute("aria-label"))!;
  expect(name).toContain(subject);
  expect(name).toContain(date);
  // Unread rows say so: the dot alone is drawn, not read.
  const unread = page.locator("[role=option]:has(span[aria-label='Unread'])").first();
  await expect(unread).toHaveAttribute("aria-label", /^unread, /);
});

test("after a ⇧ range, a plain arrow points the list at the new selection", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await page.getByRole("option").first().click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect.poll(() => pointedAt(page)).toEqual({ posinset: "3", selected: "true" });
  await expect(list(page)).toHaveAttribute("aria-multiselectable", "true");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => pointedAt(page)).toEqual({ posinset: "2", selected: "true" });
});

test("the list is multiselectable only while rows are picked", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await page.getByRole("option").first().click();
  await expect(list(page)).not.toHaveAttribute("aria-multiselectable", /.*/);
  await page
    .getByRole("option")
    .nth(2)
    .click({ modifiers: ["Meta"] });
  await expect(list(page)).toHaveAttribute("aria-multiselectable", "true");
  // A plain click drops the picks.
  await page.getByRole("option").nth(1).click();
  await expect(list(page)).not.toHaveAttribute("aria-multiselectable", /.*/);
});
