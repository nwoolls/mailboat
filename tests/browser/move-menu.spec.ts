import { expect, type Page, test } from "@playwright/test";
import { pointAt, stillPointerTold } from "./pointer";

/** Move to (0.7.0, from the owner's mockup): `v`, its button, and Undo. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&labels=1");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.getByRole("option").first().click();
}
const conversations = (page: Page) =>
  page.getByRole("listbox", { name: "Conversations" }).getByRole("option");
const menu = (page: Page) => page.getByRole("dialog", { name: "Move to" });
/** The changes Gmail was sent, but for opening a conversation marking it read. */
const sent = async (page: Page) =>
  (
    await page.evaluate(
      () => (window as unknown as { __threadsSent?: string[] }).__threadsSent ?? [],
    )
  ).filter((c) => !c.startsWith("read="));
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("v, a few letters and Return move the conversation; one Undo brings it back", async ({
  page,
}) => {
  await open(page);
  const first = (await conversations(page).first().getAttribute("id"))!;
  await page.keyboard.press("v");
  const field = menu(page).getByRole("combobox", { name: "Move to" });
  await expect(field).toBeFocused();
  await expect(menu(page).getByRole("option", { name: "Inbox" })).toHaveCount(0);
  await expect(menu(page).getByRole("option", { name: "Spam" })).toBeVisible();
  await page.keyboard.insertText("trav");
  await expect(menu(page).getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  // Out of the Inbox, with the next conversation chosen.
  await expect(page.locator(`[id="${first}"]`)).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Conversation moved to “Travel”");
  await expect.poll(() => sent(page)).toHaveLength(1);
  expect((await sent(page))[0]).toMatch(/^moved=\d+:\d+$/);
  await page.keyboard.press("z");
  await expect(page.locator(`[id="${first}"]`)).toHaveCount(1);
  await expect(page.getByRole("status")).toContainText("Conversation moved back");
  await expect
    .poll(async () => (await order(page)).filter((c) => c.startsWith("threads_undo_move:")).length)
    .toBe(1);
});

test("its button opens it, and Trash there does what the Trash button does", async ({ page }) => {
  await open(page);
  await page.locator("#toolbar-move").click();
  await menu(page).getByRole("option", { name: "Trash" }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Conversation moved to Trash");
  await expect.poll(() => sent(page)).toEqual([expect.stringMatching(/^trashed=true:/)]);
});

test("a name no label has creates the label and moves there", async ({ page }) => {
  await open(page);
  await page.keyboard.press("v");
  await expect(menu(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.insertText("Lisbon");
  await expect(menu(page).getByRole("button", { name: "Create “Lisbon” and move" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Conversation moved to “Lisbon”");
  // Sent for the label just made (the faked Rust side gives it ID 900).
  await expect.poll(() => sent(page)).toEqual([expect.stringMatching(/^moved=900:\d+$/)]);
});

test("a right-clicked conversation moves without being opened", async ({ page }) => {
  await open(page);
  const third = conversations(page).nth(2);
  const id = (await third.getAttribute("id"))!;
  const subject = await page.locator(".reader-scroll").getByRole("heading").first().textContent();
  await third.click({ button: "right" });
  await page
    .getByRole("menu", { name: "Conversation" })
    .getByRole("menuitem", { name: /^Move to…/ })
    .click();
  await menu(page).getByRole("option", { name: "Receipts" }).click();
  await expect(page.locator(`[id="${id}"]`)).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Conversation moved to “Receipts”");
  await expect.poll(() => sent(page)).toHaveLength(1);
  // The open one stays open, and stays chosen.
  await expect(page.locator(".reader-scroll").getByRole("heading").first()).toHaveText(subject!);
  await expect(conversations(page).first()).toHaveAttribute("aria-selected", "true");
});

test("Undo pressed while Gmail still has the move goes before a later move", async ({ page }) => {
  // Opening a conversation sends no change of its own.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await open(page);
  await page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
  const waiting = async () =>
    (
      await page.evaluate(
        () => (window as unknown as { __changesWaiting: string[] }).__changesWaiting,
      )
    ).map((c) => c.split(":")[0]);
  const releaseOne = () =>
    page.evaluate(() => (window as unknown as { __releaseChange(): void }).__releaseChange());
  const move = async (to: string) => {
    await page.keyboard.press("v");
    await expect(menu(page).getByRole("combobox")).toBeFocused();
    await menu(page).getByRole("option", { name: to }).click();
  };
  await move("Travel");
  await expect.poll(waiting).toEqual(["threads_move_to_label"]);
  await page.keyboard.press("z");
  await expect(page.getByRole("status")).toContainText("Conversation moved back");
  // A second change in the same account, made after Undo.
  await conversations(page).nth(3).click();
  await move("Receipts");
  await expect(page.getByRole("status")).toContainText("moved to “Receipts”");
  expect(await waiting()).toEqual(["threads_move_to_label"]);
  await releaseOne();
  await expect.poll(waiting).toEqual(["threads_undo_move"]);
  await releaseOne();
  await expect.poll(waiting).toEqual(["threads_move_to_label"]);
  // The first move's Undo doesn't take the second one's away.
  await expect(page.getByRole("status")).toContainText("moved to “Receipts”");
  await page.keyboard.press("z");
  await releaseOne();
  await expect.poll(waiting).toEqual(["threads_undo_move"]);
});

test("the arrow keys go back to the field, so Return picks what they highlight", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("v");
  const field = menu(page).getByRole("combobox");
  await expect(field).toBeFocused();
  await page.keyboard.insertText("tra");
  await menu(page).getByRole("button", { name: "Create “tra” and move" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(field).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Conversation moved to “Travel”");
});

test("Return on the focused Create button creates, not the one place that matches", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("v");
  await expect(menu(page).getByRole("combobox")).toBeFocused();
  await page.keyboard.insertText("tras");
  await expect(menu(page).getByRole("option")).toHaveCount(1);
  await menu(page).getByRole("button", { name: "Create “tras” and move" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Conversation moved to “tras”");
});

test("a pointer resting on the list doesn't take the highlight when the arrow keys scroll it", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("v");
  await expect(menu(page).getByRole("combobox", { name: "Move to" })).toBeFocused();
  // Too short to show every place.
  await page.setViewportSize({ width: 1200, height: 180 });
  const options = menu(page).getByRole("option");
  await expect(options.last()).not.toBeInViewport();
  await pointAt(page, options.first());
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await expect(options.last()).toBeInViewport();
  await stillPointerTold(page);
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await expect(options.last()).toContainText("Trash");
  await page.keyboard.press("Enter");
  await expect.poll(() => sent(page)).toEqual([expect.stringMatching(/^trashed=true:/)]);
});
