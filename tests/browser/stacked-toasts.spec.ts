import { expect, type Page, test } from "@playwright/test";
import { advance, driveTime, holdTime } from "./time";

/**
 * Several toasts at once (0.7.0): a column of three with the newest at the
 * bottom, older ones behind the top one until the pointer is on them. Each
 * keeps its own Undo, and "Sending…" its place.
 */
const TOAST_MS = 6000;
const cards = (page: Page) => page.locator("[data-toast]");
const card = (page: Page, text: string) => cards(page).filter({ hasText: text });
const messages = (page: Page) => page.locator("[data-toast] .selectable").allTextContents();
const tucked = (page: Page) => page.locator("[data-toast][inert]").count();
const sent = (page: Page) =>
  page.evaluate(() => [
    ...((window as unknown as { __threadsSent?: string[] }).__threadsSent ?? []),
  ]);

/** The Inbox, with nothing marked read and time the test drives. */
async function inbox(page: Page) {
  await driveTime(page);
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&inboxRows");
  await expect(page.getByRole("option").nth(4)).toBeVisible();
}

/** Archives a conversation (the first listed), and says which. */
async function archive(page: Page, at = 0) {
  const row = page.getByRole("option").nth(at);
  const id = (await row.getAttribute("data-thread-id"))!;
  await row.click();
  await page.keyboard.press("e");
  // With the time held, the row needs some to leave.
  await advance(page, 300);
  await expect(page.locator(`[role=option][data-thread-id="${id}"]`)).toHaveCount(0);
  return id;
}

test("three show, older ones wait behind, and pointing opens them all until it leaves", async ({
  page,
}) => {
  await inbox(page);
  // Held first: on a slow machine the first toast went before the fifth came.
  await holdTime(page);
  for (let i = 1; i <= 5; i++) {
    await archive(page);
    await expect(cards(page)).toHaveCount(i);
  }
  await advance(page, 400);
  expect(await tucked(page)).toBe(2);
  // The column's bottom stays where a single toast was, newest last.
  const bottoms = await cards(page).evaluateAll((all) =>
    all.slice(2).map((c) => c.getBoundingClientRect().bottom),
  );
  expect(bottoms).toEqual(bottoms.toSorted((a, b) => a - b));
  expect(bottoms.at(-1)).toBe(800 - 20);
  // The ones behind show only an edge above the top one.
  const [oldest, second, top] = await cards(page).evaluateAll((all) =>
    all.slice(0, 3).map((c) => c.getBoundingClientRect().top),
  );
  expect([top! - second!, top! - oldest!].map(Math.round)).toEqual([7, 14]);

  await cards(page).last().hover();
  await advance(page, 400);
  expect(await tucked(page)).toBe(0);
  const boxes = await cards(page).evaluateAll((all) =>
    all.map((c) => {
      const { top: y, bottom } = c.getBoundingClientRect();
      return { y, bottom };
    }),
  );
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.bottom);
  // In the gap between two is still on them.
  const x = (await cards(page).first().boundingBox())!.x + 40;
  await page.mouse.move(x, (boxes[0]!.bottom + boxes[1]!.y) / 2);
  await advance(page, TOAST_MS);
  await expect(cards(page)).toHaveCount(5);

  await page.mouse.move(700, 200);
  await advance(page, 400);
  expect(await tucked(page)).toBe(2);
});

test("⌘Z undoes the newest, then the one before", async ({ page }) => {
  await inbox(page);
  await holdTime(page);
  const first = await archive(page);
  const second = await archive(page);
  await expect(cards(page)).toHaveCount(2);
  await expect(page.locator("[data-toast] kbd")).toHaveCount(1);
  await expect(cards(page).last().locator("kbd")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(() => sent(page))
    .toEqual([`archived=true:${first}`, `archived=true:${second}`, `archived=false:${second}`]);
  // What the Undo says comes last, and the first archive's key is still there.
  expect(await messages(page)).toEqual(["Conversation archived", "Conversation moved to Inbox"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await sent(page)).at(-1)).toBe(`archived=false:${first}`);
  expect(await messages(page)).toEqual(["Conversation moved to Inbox"]);
});

test("Sending… keeps its Undo and its place through other actions, then says it went", async ({
  page,
}) => {
  await inbox(page);
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeFocused();
  await editor.click();
  await page.keyboard.insertText("The second option, please.");
  await holdTime(page);
  await page.keyboard.press("ControlOrMeta+Enter");
  const sending = card(page, "Sending…");
  await expect(sending).toBeVisible();
  const id = await sending.getAttribute("data-toast");
  for (let i = 0; i < 4; i++) await archive(page);
  await expect(cards(page)).toHaveCount(5);
  await expect(sending).not.toHaveAttribute("inert");
  await expect(sending.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  // The pointer holds the others, not a message about to go.
  await cards(page).last().hover();
  await advance(page, 5000);
  const same = page.locator(`[data-toast="${id}"]`);
  await expect(same).toContainText("Message sent");
  await expect(same.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(cards(page)).toHaveCount(5);
});

test("Undo of a send still works after another toast has come", async ({ page }) => {
  await inbox(page);
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeFocused();
  await editor.click();
  await page.keyboard.insertText("The second option, please.");
  await holdTime(page);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(card(page, "Sending…")).toBeVisible();
  await archive(page, 1);
  await card(page, "Sending…").getByRole("button", { name: "Undo", exact: true }).click();
  await advance(page, 6000);
  await page.getByRole("option").first().click();
  await expect(page.getByRole("textbox", { name: "Message" })).toContainText(
    "The second option, please.",
  );
  const order = await page.evaluate(
    () => (window as unknown as { __order?: string[] }).__order ?? [],
  );
  expect(order.filter((c) => c.startsWith("message_send"))).toEqual([]);
});

test("a send that fails says so in view, not behind newer toasts", async ({ page }) => {
  await inbox(page);
  await page.evaluate(() => {
    (window as unknown as { __failSend: string }).__failSend = "No connection";
  });
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeFocused();
  await editor.click();
  await page.keyboard.insertText("The second option, please.");
  await holdTime(page);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(card(page, "Sending…")).toBeVisible();
  await advance(page, 3000);
  for (let i = 0; i < 3; i++) await archive(page);
  await advance(page, 2000);
  const failed = card(page, "Couldn’t send: No connection");
  await expect(failed).toBeVisible();
  await expect(failed).not.toHaveAttribute("inert");
  expect(await tucked(page)).toBe(1);
});

test("z under a pointer that stays still doesn't leave the rest open", async ({ page }) => {
  await inbox(page);
  await holdTime(page);
  await archive(page);
  await archive(page);
  await cards(page).first().hover();
  await advance(page, 400);
  await page.keyboard.press("z");
  await advance(page, 400);
  await page.keyboard.press("z");
  await expect(cards(page)).toHaveCount(1);
  // The pointer is above the one line left.
  await advance(page, TOAST_MS);
  await expect(cards(page)).toHaveCount(0);
});

test("dismissing by keyboard gives focus back", async ({ page }) => {
  await inbox(page);
  await archive(page);
  await holdTime(page);
  const before = page.locator("[data-toolbar-end] button").first();
  await before.focus();
  await expect(before).toBeFocused();
  await cards(page).getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(cards(page)).toHaveCount(0);
  await expect(before).toBeFocused();
});
