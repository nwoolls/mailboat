import { expect, type Page, test } from "@playwright/test";

/**
 * A card for each person on an email (0.5.0): resting the pointer on a
 * name in Details, or on the sender's name, opens it; a click or Enter
 * opens it too, since a touchpad's tap and the keyboard have no hover. It
 * offers a new message, copying, and a search, and shows only what the
 * email says.
 */

/**
 * Puts focus on the reader, as when reading with the keyboard, and marks
 * where it lands (the reader passes it on to an email), to check later
 * that it's still there.
 */
async function focusReader(page: Page) {
  await page.locator("article.reader-scroll").focus();
  await page.evaluate(() => document.activeElement?.setAttribute("data-was-focused", ""));
  return page.locator("[data-was-focused]");
}

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

/**
 * The first email, with its Details open and done opening. Details grows
 * in a fold that clips what it holds: a click on a name still clipped makes
 * Playwright scroll the fold to reach it, the scroll drops back as the
 * fold finishes, and the name under the pointer is someone else's
 * (docs/ROADMAP.md → Flaky tests).
 */
async function openDetails(page: Page) {
  await page.goto("/tests/browser/harness.html?recipients=many");
  const card = page.locator("section[data-message-id]").first();
  const details = card.getByRole("button", { name: "Details" });
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  // Open all the way: the fold (the grid two levels up from the list) as
  // tall as what it holds, so nothing in it is clipped. Waiting for its
  // transition to end could look before the transition starts.
  const fold = card.locator("dl").locator("xpath=../..");
  await expect
    .poll(() =>
      fold.evaluate(
        (el) => el.getBoundingClientRect().height >= el.firstElementChild!.scrollHeight - 0.5,
      ),
    )
    .toBe(true);
  const person = card.getByRole("button", { name: "To Person 1 <to1@x.example>" });
  await expect(person).toBeInViewport();
  return { card, person };
}

test("a click on a name opens its card, with focus in it", async ({ page }) => {
  const { person } = await openDetails(page);
  await expect(person).toHaveAttribute("aria-haspopup", "menu");
  await expect(person).toHaveAttribute("aria-expanded", "false");
  await person.click();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeVisible();
  await expect(person).toHaveAttribute("aria-expanded", "true");
  await expect(menu).toBeFocused();
  // Who, as the email says, and what can be done: the address's copy
  // button, then a wide New message and a small search button (as Gmail).
  await expect(menu.getByText("to1@x.example", { exact: true })).toBeVisible();
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAccessibleName("Copy address");
  await expect(items.nth(1)).toHaveAccessibleName("New message");
  await expect(items.nth(2)).toHaveAccessibleName("Search their emails");
  await expect(items.nth(2)).toHaveText("");
  const [send, search] = await Promise.all([
    items.nth(1).boundingBox(),
    items.nth(2).boundingBox(),
  ]);
  expect(send!.width).toBeGreaterThan(search!.width * 2);
  expect(search!.x).toBeGreaterThan(send!.x);
  // Just below the name.
  const [p, m] = await Promise.all([person.boundingBox(), menu.boundingBox()]);
  expect(m!.y).toBeGreaterThanOrEqual(p!.y + p!.height);
  expect(m!.y).toBeLessThanOrEqual(p!.y + p!.height + 8);

  // The copy button shows only with the pointer on the address. Copying
  // leaves the card open.
  const copy = menu.getByRole("menuitem", { name: "Copy address" });
  await page.mouse.move(5, 600);
  await expect(copy).toHaveCSS("opacity", "0");
  await menu.getByText("to1@x.example", { exact: true }).hover();
  await expect(copy).toHaveCSS("opacity", "1");
  await copy.click();
  expect(await order(page)).toContain("text_copy:to1@x.example");
  await expect(menu).toBeVisible();

  // Escape closes it, and focus goes back to the name it opened from.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(person).toBeFocused();
});

test("the keyboard opens a card and picks from it", async ({ page }) => {
  const { person } = await openDetails(page);
  await person.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeFocused();
  // The copy button first, shown while the keyboard is on it; then New
  // message.
  await page.keyboard.press("ArrowDown");
  const copy = menu.getByRole("menuitem", { name: "Copy address" });
  await expect(copy).toBeFocused();
  await expect(copy).toHaveCSS("opacity", "1");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "New message" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  expect(await order(page)).toContain("write:to1@x.example");
  await expect(person).toBeFocused();

  // Escape closes it, and leaves focus on the name.
  await page.keyboard.press("Enter");
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(person).toBeFocused();
});

test("Search their emails searches for the address", async ({ page }) => {
  const { card } = await openDetails(page);
  await card.getByRole("button", { name: "Cc Person 2 <cc2@x.example>" }).click();
  const menu = page.getByRole("menu", { name: "Cc Person 2" });
  await menu.getByRole("menuitem", { name: "Search their emails" }).click();
  await expect(menu).toBeHidden();
  expect(await order(page)).toContain("search:cc2@x.example");
});

test("resting on the sender's name opens their card, which goes with the pointer", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?recipients=many");
  const card = page.locator("section[data-message-id]").first();
  const name = card.locator("button[aria-expanded] .h-7 > span.truncate").first();
  const sender = (await name.textContent())!.trim();
  const reader = await focusReader(page);
  await name.hover();
  const menu = page.getByRole("menu", { name: sender });
  await expect(menu).toBeVisible();
  // Hovering leaves focus where it was.
  await expect(reader).toBeFocused();
  // Into the card: it stays, past the time it would take to close (the
  // page records whether it went meanwhile, and when the pointer came in).
  await menu.getByRole("menuitem", { name: "Copy address" }).hover();
  await page.evaluate(() => {
    const w = window as unknown as { __cardIn: number; __cardWent: boolean };
    w.__cardIn = performance.now();
    w.__cardWent = false;
    new MutationObserver(() => {
      if (!document.querySelector('[data-menu="person"]')) w.__cardWent = true;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await expect
    .poll(() =>
      page.evaluate(() => performance.now() - (window as unknown as { __cardIn: number }).__cardIn),
    )
    .toBeGreaterThan(500);
  expect(await page.evaluate(() => (window as unknown as { __cardWent: boolean }).__cardWent)).toBe(
    false,
  );
  // Away from both: it goes, and focus is back on the reader.
  await page.mouse.move(5, 600);
  await expect(menu).toBeHidden();
  await expect(reader).toBeFocused();
  // The email didn't open or close from the hover.
  await expect(card.locator("button[aria-expanded]").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});

test("Escape closes a card opened by hovering without leaving the conversation", async ({
  page,
}) => {
  const { person } = await openDetails(page);
  const reader = await focusReader(page);
  await person.hover();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(reader).toBeFocused();
});

/**
 * Scrolling the reader leaves the card behind, so it closes; but a scroll
 * that leaves the name where it was keeps it (focus on a name scrolls it
 * into view, and that scroll is reported after Enter has opened the card:
 * it closed the card under load, found while writing these tests).
 */
test("the card closes when the reader scrolls the name away, not before", async ({ page }) => {
  const { person } = await openDetails(page);
  await person.click();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeVisible();
  const reader = page.locator("article.reader-scroll");
  // A scroll reported with nothing moved, as the late one is.
  await reader.evaluate((el) => el.dispatchEvent(new Event("scroll")));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(menu).toBeVisible();
  // A real scroll moves the name: the card goes.
  await reader.evaluate((el) => (el.scrollTop += 40));
  await expect(menu).toBeHidden();
});

test("a box inside the reader scrolling its name doesn't close the card", async ({ page }) => {
  // Found in CI: Enter on a name while Details was still opening. The
  // fold's clipping box had scrolled itself to show the focused name, and
  // scrolled back as it grew, moving the name; the card closed. Here the
  // box is made to scroll every run: cut short, then scrolled.
  const { person } = await openDetails(page);
  await person.click();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeFocused();
  const moved = await person.evaluate((el) => {
    const box = el.closest<HTMLElement>(".overflow-hidden")!;
    const before = el.getBoundingClientRect().top;
    box.style.maxHeight = "12px";
    box.scrollTop = 20;
    return before - el.getBoundingClientRect().top;
  });
  expect(moved).toBeGreaterThan(1);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(menu).toBeVisible();
  await expect(menu).toBeFocused();
});

test("Space opens a card, and ← / → on a name leave the email as it is", async ({ page }) => {
  const { card, person } = await openDetails(page);
  const header = card.locator("button[aria-expanded]").first();
  await person.focus();
  // ← would close the email from the reader; on a name it does nothing.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowRight");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(person).toBeFocused();
  await page.keyboard.press(" ");
  await expect(page.getByRole("menu", { name: "To Person 1" })).toBeFocused();
});

test("a hovered card pinned with Enter gives focus back to its name", async ({ page }) => {
  const { person } = await openDetails(page);
  await focusReader(page);
  await person.hover();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeVisible();
  await person.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(person).toBeFocused();
});

test("focus leaving a card closes it, and stays where it went", async ({ page }) => {
  const { card, person } = await openDetails(page);
  await person.click();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeFocused();
  // Tab past the card's last button lands on the next stop on the page.
  // Here focus moves without scrolling, so only the leaving can close it.
  const details = card.getByRole("button", { name: "Details" });
  await details.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
  await expect(menu).toBeHidden();
  await expect(details).toBeFocused();
});

test("the card closes when its name is folded away", async ({ page }) => {
  const { card, person } = await openDetails(page);
  await person.click();
  const menu = page.getByRole("menu", { name: "To Person 1" });
  await expect(menu).toBeVisible();
  // Details closed while the card stays open: from the keyboard's click,
  // since a press outside the card would close it first, as any menu.
  const details = card.getByRole("button", { name: "Details" });
  await details.evaluate((el) => (el as HTMLButtonElement).click());
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeHidden();
  // Focus goes to the reader (which passes it to an email), not into the
  // folded list or nowhere.
  const where = await page.evaluate(() => {
    const at = document.activeElement;
    return {
      inReader: at?.closest("article.reader-scroll") != null,
      inFold: at?.closest("[inert]") != null,
    };
  });
  expect(where).toEqual({ inReader: true, inFold: false });
});

test("moving from one name to the next closes the first card before the next opens", async ({
  page,
}) => {
  const { card, person } = await openDetails(page);
  // Which cards are open, at each change.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __cards: string[] }).__cards = seen;
    new MutationObserver(() => {
      const open = [...document.querySelectorAll('[data-menu="person"]')]
        .map((m) => m.getAttribute("aria-label"))
        .join(",");
      if (seen.at(-1) !== open) seen.push(open);
    }).observe(document.body, { subtree: true, childList: true });
  });
  await person.hover();
  await expect(page.getByRole("menu", { name: "To Person 1" })).toBeVisible();
  await card.getByRole("button", { name: "To Person 2 <to2@x.example>" }).hover();
  await expect(page.getByRole("menu", { name: "To Person 2" })).toBeVisible();
  const seen = await page.evaluate(() => (window as unknown as { __cards: string[] }).__cards);
  expect(seen).toEqual(["To Person 1", "", "To Person 2"]);
});

test("from a button in one card to the next name, the next card still opens", async ({ page }) => {
  const { card, person } = await openDetails(page);
  await focusReader(page);
  await person.hover();
  const first = page.getByRole("menu", { name: "To Person 1" });
  await expect(first).toBeVisible();
  // The pointer over a button gives it focus, which closing hands back.
  const copy = first.getByRole("menuitem", { name: "Copy address" });
  await copy.hover();
  await expect(copy).toBeFocused();
  // The next name, already in view, so getting there scrolls nothing (a
  // scroll would close the first card early, and hide the case).
  const next = card.getByRole("button", { name: "To Person 2 <to2@x.example>" });
  await expect(next).toBeInViewport({ ratio: 1 });
  await next.hover();
  await expect(first).toBeHidden();
  await expect(page.getByRole("menu", { name: "To Person 2" })).toBeVisible();
});

/** The app itself: the search box, and the reader staying on Escape. */
test.describe("in the app", () => {
  async function openConversation(page: Page, width: number) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
    await page.getByRole("option").first().click();
    const reader = page.locator(".reader-scroll");
    await expect(reader).toBeVisible();
    const card = reader.locator("section[data-message-id]").last();
    await card.getByRole("button", { name: "Details" }).click();
    const person = card.locator("[data-person-name]").first();
    await expect(person).toBeInViewport();
    const text = (await person.textContent())!;
    const address = /<([^>]+)>/.exec(text)?.[1] ?? text;
    return { reader, person, address };
  }

  test("Search their emails puts the address in the search box", async ({ page }) => {
    const { person, address } = await openConversation(page, 1200);
    await person.click();
    await page.getByRole("menuitem", { name: "Search their emails" }).click();
    await expect(page.locator("#title-search")).toHaveValue(address);
  });

  test("in a narrow window, the search goes back to the list to show it", async ({ page }) => {
    const { person, address } = await openConversation(page, 480);
    // The reader fills the window: the list is folded away behind it.
    const list = page.locator("section.panel").first();
    expect(await list.evaluate((el) => el.hasAttribute("inert"))).toBe(true);
    await person.click();
    await page.getByRole("menuitem", { name: "Search their emails" }).click();
    await expect(page.locator("#title-search")).toHaveValue(address);
    // The list is back, where it was folded away behind the reader.
    await expect
      .poll(() =>
        list.evaluate((el) => el.hasAttribute("inert") || el.getBoundingClientRect().width < 1),
      )
      .toBe(false);
  });

  test("hiding the reader closes its card", async ({ page }) => {
    const { person } = await openConversation(page, 1200);
    await person.hover();
    const menu = page.locator('[data-menu="person"]');
    await expect(menu).toBeVisible();
    // The pointer rests on the card's own header: the card stays put as the
    // reader slides away, so the pointer leaving can't be what closes it,
    // and the header isn't a button, so focus stays outside the card.
    const box = (await menu.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 12, { steps: 3 });
    await expect(menu).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.closest('[data-menu="person"]') == null),
      )
      .toBe(true);
    await page.keyboard.press("Control+Meta+r");
    await expect
      .poll(() =>
        page.evaluate(() => document.querySelector(".reader-scroll")?.closest("[inert]") != null),
      )
      .toBe(true);
    await expect(menu).toBeHidden();
  });

  test("Escape closes a hovered card and the conversation stays open", async ({ page }) => {
    const { reader, person } = await openConversation(page, 1200);
    await reader.focus();
    await person.hover();
    const menu = page.locator('[data-menu="person"]');
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(reader).toBeVisible();
    // A second Escape is the app's again: back to the list.
    await page.keyboard.press("Escape");
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest("[role=listbox]") != null))
      .toBe(true);
  });
});
