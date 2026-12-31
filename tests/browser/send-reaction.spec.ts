import { expect, type Page, test } from "@playwright/test";
import { buttonsGrown, openTextShown, scrollSettled } from "./reader";

/**
 * Reacting to an email with an emoji (0.7.0; owner, 2026-12-29: mockup A):
 * the smiley beside Reply, six emojis and "+" for the rest, and Undo until
 * it's sent. Which emails take one is tested in Rust (`compose/react.rs`).
 */
type Win = { __order?: string[]; __failReact?: string; __releaseReact?: () => void };
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as Win).__order ?? []).filter((c) => c.startsWith("message_react")),
  );
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const picker = (page: Page) => page.getByRole("dialog", { name: "React" });
const quick = (page: Page, emoji: string) =>
  picker(page).getByRole("button", { name: `React with ${emoji}` });

/** Your name on an email's header. */
const yourName = (page: Page) =>
  page.locator("button[aria-expanded] span.truncate").getByText("me", { exact: true });

/**
 * The conversation of five, with someone else's email in it and one of yours,
 * its text loaded and the reader still. An email's buttons show only while
 * the pointer is on its header, and text that arrived after the hover moved
 * the header from under it, so the smiley hid before the click
 * (docs/ROADMAP.md → Flaky tests). The text answers late here
 * (`&openDelay`): without the waits, the smiley's own test fails every time.
 */
async function open(page: Page, more = "") {
  await page.clock.install();
  await page.goto(
    `/tests/browser/harness.html?mode=shell&rows=1&threadIds=1&conversation=all&syncEvents&openDelay=600${more}`,
  );
  await page.getByRole("option").first().click();
  const cards = page.locator("section[data-message-id]");
  await expect(cards).toHaveCount(5);
  await openTextShown(page);
  await scrollSettled(page);
  // Until a hand moves the reader, it's kept on the first unread email. A
  // key is one; Playwright's scroll to the last email isn't, so the reader
  // could go back after the pointer had reached that email's header.
  await page.keyboard.press("Shift");
  // A busy page tells of that scroll only once the pointer is there, so
  // here it always does.
  await page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!;
    const hold = (e: Event) => {
      if (e.target === reader) e.stopImmediatePropagation();
    };
    document.addEventListener("scroll", hold, true);
    const tell = () => {
      document.removeEventListener("scroll", hold, true);
      reader.dispatchEvent(new Event("scroll"));
    };
    window.addEventListener("pointermove", tell, { capture: true, once: true });
  });
  // On a busy page the click came while the smiley was still growing, so
  // here it grows slowly (`buttonsGrown`).
  await page.addStyleTag({
    content: ".email-head:hover .email-buttons > * { transition-duration: 600ms !important; }",
  });
  // The newest is open, and stays where it is.
  const id = Number(await cards.last().getAttribute("data-message-id"));
  const card = page.locator(`section[data-message-id="${id}"]`);
  const react = card.getByRole("button", { name: /^React: / });
  return { id, card, cards, react, header: card.locator("button[aria-expanded]").first() };
}

/** Points at the email and opens its emojis. */
async function openPicker(page: Page, at: Awaited<ReturnType<typeof open>>) {
  await at.header.hover();
  await buttonsGrown(at.card);
  await at.react.click();
  await expect(quick(page, "👍")).toBeFocused();
}

test("a reaction shows at once, and goes out when Undo's time is over", async ({ page }) => {
  const at = await open(page, "&react=held");
  await openPicker(page, at);
  await expect(at.react).toHaveAttribute("aria-expanded", "true");
  await quick(page, "🎉").click();

  await expect(picker(page)).toHaveCount(0);
  const chip = at.card.getByRole("list", { name: "Reactions" }).getByRole("listitem");
  await expect(chip).toHaveText("🎉me");
  await expect(toast(page, "Reacted with 🎉")).toBeVisible();
  expect(await sent(page)).toEqual([]);

  await page.clock.fastForward(5000);
  await expect.poll(() => sent(page)).toEqual([`message_react:${at.id}:🎉`]);
  await expect(chip).toHaveText("🎉me");
  // Sent, the conversation has it: still one, and no email of its own.
  await page.evaluate(() => (window as unknown as Win).__releaseReact!());
  await page.clock.runFor(1000);
  await expect(chip).toHaveText("🎉me");
  await expect(at.cards).toHaveCount(5);
  // The same again adds nothing.
  await openPicker(page, at);
  await quick(page, "🎉").click();
  await page.clock.fastForward(5000);
  expect(await sent(page)).toHaveLength(1);
});

test("Undo takes it back, and a failed one goes with the reason", async ({ page }) => {
  const at = await open(page);
  const reactions = at.card.getByRole("list", { name: "Reactions" });
  await openPicker(page, at);
  await quick(page, "👍").click();
  await toast(page, "Reacted with 👍").getByRole("button", { name: "Undo" }).click();
  await expect(reactions).toHaveCount(0);
  await page.clock.fastForward(6000);
  expect(await sent(page)).toEqual([]);

  await page.evaluate(() => ((window as unknown as Win).__failReact = "No connection"));
  await openPicker(page, at);
  await quick(page, "👍").click();
  await expect(reactions).toHaveCount(1);
  await page.clock.fastForward(5000);
  await expect(toast(page, "Couldn’t send 👍: No connection")).toBeVisible();
  await expect(reactions).toHaveCount(0);
});

test("one Gmail took stays, and isn't sent again, until the conversation has it", async ({
  page,
}) => {
  const at = await open(page, "&react=late");
  await openPicker(page, at);
  await quick(page, "👍").click();
  await page.clock.fastForward(5000);
  await expect.poll(() => sent(page)).toHaveLength(1);
  await page.clock.runFor(1000);
  const chip = at.card.getByRole("list", { name: "Reactions" }).getByRole("listitem");
  await expect(chip).toHaveText("👍me");
  await openPicker(page, at);
  await quick(page, "👍").click();
  await page.clock.fastForward(6000);
  expect(await sent(page)).toHaveLength(1);
  // A sync brings it: still one. Deleting that email takes it away.
  const change = (what: "__reactionSynced" | "__reactionDeleted") =>
    page.evaluate(async (name) => {
      const w = window as unknown as Record<string, () => unknown>;
      w[name]!();
      await w.__mailMoved!();
    }, what);
  await change("__reactionSynced");
  await page.clock.runFor(1000);
  await expect(chip).toHaveText("👍me");
  await change("__reactionDeleted");
  await page.clock.runFor(1000);
  await expect(chip).toHaveCount(0);
});

test("a reaction leaves the conversation's summary on screen", async ({ page }) => {
  const at = await open(page, "&summary=live");
  const summary = page.getByRole("region", { name: "Summary" });
  await expect(summary.getByRole("listitem")).toHaveCount(4);
  // The fewest points it showed at any moment: a new summary starts with none.
  await page.evaluate(() => {
    const w = window as unknown as { __fewest: number };
    w.__fewest = 4;
    new MutationObserver(() => {
      const points = document.querySelectorAll('section[aria-label="Summary"] li').length;
      w.__fewest = Math.min(w.__fewest, points);
    }).observe(document.body, { childList: true, subtree: true });
  });
  await openPicker(page, at);
  await quick(page, "👍").click();
  await page.clock.fastForward(5000);
  // Read again, the conversation has the reaction as its newest message.
  await expect.poll(() => sent(page)).toHaveLength(1);
  await page.clock.runFor(1000);
  await expect(at.card.getByRole("list", { name: "Reactions" })).toHaveText("👍me");
  await expect(summary.getByRole("listitem")).toHaveCount(4);
  expect(await page.evaluate(() => (window as unknown as { __fewest: number }).__fewest)).toBe(4);
});

test("+ finds any emoji by the keyboard, and lists the last ones used", async ({ page }) => {
  // A known bug, not the test's (docs/ROADMAP.md → Bugs: "On Linux, Esc can do nothing").
  test.fixme(process.platform === "linux", "the clicked button takes the focus with it");
  const at = await open(page);
  await openPicker(page, at);
  // To the "+" at the end, and on it.
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const search = page.getByRole("combobox", { name: "Search emojis" });
  await expect(search).toBeFocused();
  const chosen = page.getByRole("option", { selected: true });
  await expect(page.getByRole("option", { name: "fox" })).toBeVisible();
  // Down a row at a time: the first group has 20, in rows of eight.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
  await expect(chosen.and(page.getByLabel("fox"))).toHaveCount(1);
  await search.fill("tada");
  await expect(chosen.and(page.getByLabel("party popper"))).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(toast(page, "Reacted with 🎉")).toBeVisible();

  await openPicker(page, at);
  await picker(page).getByRole("button", { name: "All emojis" }).click();
  await expect(page.getByRole("group", { name: "Recent" }).getByRole("option")).toHaveText("🎉");
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(at.card).toBeFocused();
});

test("the emojis close with the reader, and stay closed", async ({ page }) => {
  const at = await open(page);
  await openPicker(page, at);
  // As its shortcut does: a press outside would close them anyway.
  const press = (name: string) =>
    page.getByRole("button", { name }).evaluate((b) => (b as HTMLElement).click());
  await press("Hide reader");
  await expect(picker(page)).toHaveCount(0);
  await press("Show reader");
  await expect(at.header).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
});

test("clicking someone's reaction adds yours", async ({ page }) => {
  const at = await open(page);
  // Someone else's email turns out to be a reaction to the newest.
  const theirs = at.cards.filter({ hasNot: yourName(page) });
  const reaction = Number(await theirs.first().getAttribute("data-message-id"));
  await page.evaluate(
    async (ids) => {
      const w = window as unknown as { __reactions: unknown; __mailMoved: () => Promise<void> };
      w.__reactions = { [ids.reaction]: { emoji: "👍", on: ids.on } };
      await w.__mailMoved();
    },
    { reaction, on: at.id },
  );
  await page.clock.runFor(1000);
  const chip = at.card.getByRole("list", { name: "Reactions" }).getByRole("listitem");
  await expect(chip).toHaveCount(1);
  await chip.getByRole("button").click();
  await expect(chip).toContainText("me");
  // Yours now, so there's nothing left to click.
  await expect(chip.getByRole("button")).toHaveCount(0);
  await page.clock.fastForward(5000);
  await expect.poll(() => sent(page)).toEqual([`message_react:${at.id}:👍`]);
});

test("the smiley closes its emojis, and your own email has none", async ({ page }) => {
  const at = await open(page);
  await openPicker(page, at);
  // It stays while they're open, wherever the pointer goes.
  await page.mouse.move(5, 5);
  await expect(at.react).toBeVisible();
  await at.react.click();
  await expect(picker(page)).toHaveCount(0);

  const yours = at.cards.filter({ has: yourName(page) });
  await yours.first().locator("button[aria-expanded]").first().hover();
  await page.clock.runFor(500);
  await expect(yours.first().getByRole("button", { name: /^Reply: / })).toBeVisible();
  await expect(yours.first().getByRole("button", { name: /^React: / })).toHaveCount(0);
});

test("the ⋯ menu and ⌘K open them too", async ({ page }) => {
  const at = await open(page);
  await at.header.click({ button: "right" });
  await page.getByRole("menuitem", { name: "React…" }).click();
  await expect(quick(page, "👍")).toBeFocused();
  await page.keyboard.press("Escape");

  // Outlined, for ⌘K's "This email".
  await at.header.click();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("section[data-outlined]")).toHaveCount(1);
  while (!(await at.card.getAttribute("data-outlined").then((v) => v !== null)))
    await page.keyboard.press("n");
  await page.keyboard.press("Meta+k");
  await page.keyboard.insertText("React to this");
  await page.getByRole("option", { name: "React to this email…" }).click();
  await expect(quick(page, "👍")).toBeFocused();
});
