import { expect, type Page, test } from "@playwright/test";

/**
 * Mark as important, or not (0.7.0): Gmail's `=` / `+` and `-`, and the
 * menus, with Undo.
 */
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __threadsSent?: string[] }).__threadsSent ?? []).filter((c) =>
      c.startsWith("important"),
    ),
  );

/** Two rows the demo hasn't marked important (its second row is), the first open. */
async function twoRows(page: Page) {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const rows = page.getByRole("option");
  await expect(rows.nth(2)).toBeVisible();
  const ids = await rows.evaluateAll((els) =>
    els.map((el) => (el.closest("[data-thread-id]") as HTMLElement).dataset["threadId"]!),
  );
  await rows.first().click();
  return { rows, first: ids[0]!, third: ids[2]! };
}

for (const key of ["=", "+"]) {
  test(`${key} marks and - unmarks, and Undo puts it back`, async ({ page }) => {
    const { first } = await twoRows(page);
    const toast = page.getByRole("status").filter({ hasText: "marked" });
    await page.keyboard.press(key);
    await expect(toast).toContainText("Conversation marked important");
    await expect.poll(() => sent(page)).toEqual([`important=true:${first}`]);
    await page.keyboard.press("-");
    await expect(toast).toContainText("Conversation marked not important");
    const both = [`important=true:${first}`, `important=false:${first}`];
    await expect.poll(() => sent(page)).toEqual(both);
    await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect.poll(() => sent(page)).toEqual([...both, `important=true:${first}`]);
  });
}

test("= pressed after an Undo still on its way marks it again", async ({ page }) => {
  const { first } = await twoRows(page);
  type Held = { __holdChanges: () => void; __releaseChanges: () => void };
  await page.evaluate(() => (window as unknown as Held).__holdChanges());
  await page.keyboard.press("=");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Conversation marked important");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toast).toContainText("Conversation marked not important");
  await page.keyboard.press("=");
  await expect(toast).toContainText("Conversation marked important");
  await page.evaluate(() => (window as unknown as Held).__releaseChanges());
  await expect
    .poll(() => sent(page))
    .toEqual([`important=true:${first}`, `important=false:${first}`, `important=true:${first}`]);
});

test("the right-click menu marks one, then offers the other", async ({ page }) => {
  const { rows, third } = await twoRows(page);
  await rows.nth(2).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Conversation" });
  await menu.getByRole("menuitem", { name: "Mark as important" }).click();
  await expect.poll(() => sent(page)).toEqual([`important=true:${third}`]);
  await rows.nth(2).click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Mark as not important" })).toBeVisible();
});
