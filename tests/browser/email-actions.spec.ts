import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Per-email actions in the reader. Designed with the owner, 2026-12-05.
 * At rest an email's header
 * is as it was, its snippet running up to the date; hovering it swaps the
 * date for Reply, Reply all, Forward and ⋯, and only then does the snippet
 * give up the room they need. ⋯ and a right-click open its menu.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

/**
 * The first closed email of a conversation of five, the first three read
 * and folded: its snippet shows, so its width can be read.
 */
async function closedEmail(page: Page) {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator("section.message-card-collapsed[data-email-actions]").first();
  await expect(card).toBeVisible();
  const header = card.locator("button[aria-expanded]").first();
  const snippet = header.locator(".h-7 > span.truncate").last();
  const date = header.locator(".h-7 > span[title]");
  return { card, header, snippet, date, id: Number(await card.getAttribute("data-message-id")) };
}

/** The pointer off the reader (760 wide), so no header is hovered. */
const away = (page: Page) => page.mouse.move(1200, 800);

const width = (el: Locator) => el.evaluate((e) => e.getBoundingClientRect().width);

test("hovering an email's header swaps its date for its buttons, and only then shortens the snippet", async ({
  page,
}) => {
  const { card, header, snippet, date } = await closedEmail(page);
  const reply = card.getByRole("button", { name: /^Reply: / });
  const more = card.getByRole("button", { name: /^More actions for / });
  await away(page);
  await expect(date).toBeVisible();
  await expect(reply).toBeHidden();
  await expect(more).toBeHidden();
  const atRest = await width(snippet);
  // The snippet runs up to the date: nothing else takes room beside it.
  const [s, d] = await Promise.all([snippet.boundingBox(), date.boundingBox()]);
  expect(d!.x - (s!.x + s!.width)).toBeLessThanOrEqual(13);

  await header.hover();
  await expect(reply).toBeVisible();
  await expect(card.getByRole("button", { name: /^Reply all: / })).toBeVisible();
  await expect(card.getByRole("button", { name: /^Forward: / })).toBeVisible();
  await expect(more).toBeVisible();
  await expect(date).toBeHidden();
  expect(await width(snippet)).toBeLessThan(atRest);

  await away(page);
  await expect(reply).toBeHidden();
  await expect(date).toBeVisible();
  expect(await width(snippet)).toBe(atRest);
});

test("a button acts on its own email, and ⋯ opens the email's menu, kept while it's open", async ({
  page,
}) => {
  const { card, header, date, id } = await closedEmail(page);
  await header.hover();
  await card.getByRole("button", { name: /^Forward: / }).click();
  expect(await order(page)).toContain(`email:forward:${id}`);

  const more = card.getByRole("button", { name: /^More actions for / });
  await more.click();
  const menu = page.getByRole("menu", { name: "This email" });
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  for (const item of [
    "Reply",
    "Reply all",
    "Forward",
    "Print this email…",
    "Translate",
    "Show original",
  ])
    await expect(menu.getByRole("menuitem", { name: item, exact: true })).toBeVisible();
  // Its buttons stay while the menu is open, though the pointer has left.
  await away(page);
  await expect(more).toBeVisible();
  await expect(date).toBeHidden();

  await menu.getByRole("menuitem", { name: "Print this email…" }).click();
  await expect(menu).toBeHidden();
  expect(await order(page)).toContain(`email:print:${id}`);
  await away(page);
  await expect(more).toBeHidden();
  await expect(date).toBeVisible();
});

test("right-clicking an email's header opens its menu at the pointer", async ({ page }) => {
  const { header, id } = await closedEmail(page);
  // Scrolled into view first: the reader lands on the first unread email.
  await header.click({ button: "right", position: { x: 200, y: 12 } });
  const menu = page.getByRole("menu", { name: "This email" });
  await expect(menu).toBeVisible();
  const [box, at] = await Promise.all([header.boundingBox(), menu.boundingBox()]);
  expect(Math.abs(at!.x - (box!.x + 200))).toBeLessThanOrEqual(2);
  await menu.getByRole("menuitem", { name: "Show original" }).click();
  expect(await order(page)).toContain(`email:original:${id}`);
  // The right-click didn't open or close the email.
  await expect(header).toHaveAttribute("aria-expanded", "false");
});

const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");

/** The whole window, its first conversation open with all its emails loaded. */
async function shell(page: Page, extra = "") {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1&conversation=all${extra}`);
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
}

const THIS_EMAIL = [
  "Reply to this email",
  "Reply all to this email",
  "Forward this email",
  "Print this email…",
  "Translate this email",
  "Show original of this email",
];

test("⌘K lists the outlined email's actions, and Show original starts on that email", async ({
  page,
}) => {
  await shell(page);
  const palette = page.getByRole("dialog", { name: "Command palette" });
  // From the list: no email is outlined, so the group isn't there.
  await page.keyboard.press("Meta+k");
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("option", { name: "Forward this email" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);

  // → gives the conversation the keyboard, outlining the email it landed
  // on (the first unread, not the newest that Show original starts on).
  await page.keyboard.press("ArrowRight");
  const outlined = cards(page).and(page.locator("[data-outlined]"));
  await expect(outlined).toHaveCount(1);
  const id = (await outlined.getAttribute("data-message-id"))!;
  expect(id).not.toBe(await cards(page).last().getAttribute("data-message-id"));

  await page.keyboard.press("Meta+k");
  for (const title of THIS_EMAIL)
    await expect(palette.getByRole("option", { name: title })).toBeVisible();
  await palette.getByRole("option", { name: "Show original of this email" }).click();
  const original = page.getByRole("dialog", { name: "Original email" });
  await expect(original.getByRole("combobox", { name: "Email" })).toHaveValue(id);
});

test("a conversation on its way out has no email actions while the next one loads", async ({
  page,
}) => {
  await shell(page, "&threads=distinct");
  const card = cards(page).first();
  const thread = await card.getAttribute("data-conversation-id");
  const header = card.locator("[data-email-header]");
  // The next conversation answers only when released: this one stays up,
  // dimmed, meanwhile.
  await page.evaluate(
    () => ((window as unknown as { __holdThreads: boolean }).__holdThreads = true),
  );
  await page.getByRole("option").nth(1).click();
  await expect(card).toHaveAttribute("data-conversation-id", thread!);
  await expect(card).not.toHaveAttribute("data-email-actions");

  // Acted on, it would land where the reader no longer shows it (a reply
  // in a conversation that's leaving), so nothing offers to.
  await header.hover();
  await expect(card.getByRole("button", { name: /^More actions for / })).toHaveCount(0);
  await header.click({ button: "right", position: { x: 40, y: 12 } });
  await expect(page.getByRole("menu", { name: "This email" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole("option", { name: "Reply to this email" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.evaluate(() =>
    (window as unknown as { __releaseThreads?: () => void }).__releaseThreads?.(),
  );
  await expect(cards(page).first()).not.toHaveAttribute("data-conversation-id", thread!);
  await expect(cards(page).first()).toHaveAttribute("data-email-actions", "true");
});

test("clicking ⋯ again closes its menu", async ({ page }) => {
  const { card, header } = await closedEmail(page);
  await header.hover();
  const more = card.getByRole("button", { name: /^More actions for / });
  await more.click();
  const menu = page.getByRole("menu", { name: "This email" });
  await expect(menu).toBeVisible();
  await more.click();
  await expect(menu).toBeHidden();
  await expect(more).toHaveAttribute("aria-expanded", "false");
});

/** Takes these emails away, as a sync that deleted them elsewhere. */
const drop = (page: Page, ids: number[]) =>
  page.evaluate(async (gone) => {
    const w = window as unknown as {
      __droppedMessages: number[];
      __invalidateAll: () => Promise<void>;
    };
    w.__droppedMessages = gone;
    await w.__invalidateAll();
  }, ids);

/** A few frames, for work already under way to land. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 3;
        const tick = () => (--left === 0 ? done() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
  );

test("⌘K's email taken away by a sync while it's open says so, and does nothing", async ({
  page,
}) => {
  await shell(page);
  await page.keyboard.press("ArrowRight");
  const outlined = cards(page).and(page.locator("[data-outlined]"));
  await expect(outlined).toHaveCount(1);
  const id = Number(await outlined.getAttribute("data-message-id"));
  const count = await cards(page).count();
  await page.keyboard.press("Meta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette.getByRole("option", { name: "Reply to this email" })).toBeVisible();

  await drop(page, [id]);
  await expect(cards(page)).toHaveCount(count - 1);
  // Show original, which (unlike Reply) has no check of its own.
  await palette.getByRole("option", { name: "Show original of this email" }).click();
  await expect(page.getByText("That email is no longer in this conversation.")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Original email" })).toHaveCount(0);
});

test("an email's open menu closes when a sync takes the email away", async ({ page }) => {
  await shell(page);
  const card = cards(page).first();
  const id = Number(await card.getAttribute("data-message-id"));
  await card.locator("[data-email-header]").hover();
  await card.getByRole("button", { name: /^More actions for / }).click();
  const menu = page.getByRole("menu", { name: "This email" });
  await expect(menu).toBeVisible();
  await drop(page, [id]);
  await expect(menu).toHaveCount(0);
});

test("a reply that has to wait on Gmail doesn't replace one asked for after it", async ({
  page,
}) => {
  await shell(page);
  const reply = page.getByRole("region", { name: "Reply" });
  await page.evaluate(
    () => ((window as unknown as { __holdReplySource: boolean }).__holdReplySource = true),
  );
  const first = cards(page).first();
  await first.locator("[data-email-header]").hover();
  await first.getByRole("button", { name: /^Reply: / }).click();
  const last = cards(page).last();
  await last.locator("[data-email-header]").hover();
  await last.getByRole("button", { name: /^Forward: / }).click();
  await expect.poll(() => reply.innerText()).toMatch(/^Forward/);

  await page.evaluate(() =>
    (window as unknown as { __releaseReplySource?: () => void }).__releaseReplySource?.(),
  );
  await frames(page);
  expect(await reply.innerText()).toMatch(/^Forward/);
});
