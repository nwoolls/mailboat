import { expect, type Locator, type Page, test } from "@playwright/test";
import { openMoreView } from "./sidebar";
import { scrollSettled } from "./reader";
import { MARK_READ_DELAY_MS } from "../../src/features/mailbox/model/viewingPrefs";
import { advance, driveTime, holdTime } from "./time";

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
  await landingEnded(page);
  const header = card.locator("button[aria-expanded]").first();
  const snippet = header.locator(".h-7 > span.truncate").last();
  const date = header.locator(".h-7 > span[title]");
  return { card, header, snippet, date, id: Number(await card.getAttribute("data-message-id")) };
}

/** The pointer off the reader (760 wide), so no header is hovered. */
const away = (page: Page) => page.mouse.move(1200, 800);

/**
 * Before a test points at an email. The reader (sliding in, in the whole
 * window) lands on an email, the newest or the first unread, and keeps it
 * there while the emails load, pulling back any scroll that isn't a hand's;
 * an email's buttons show only while the pointer is on its header. On a
 * slow runner the hover's scroll was pulled back, the click's own scroll
 * then moved the header from under the pointer, and the buttons hid before
 * the click (found in CI, in both the whole window and the reader alone:
 * docs/ROADMAP.md → Flaky tests). So the landing is ended as a person's
 * scroll ends it (a wheel, the pointer away), the reader put at its top
 * with the first header in full view, and its slide-in finished.
 */
async function landingEnded(page: Page) {
  await away(page);
  await page.evaluate(() => {
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 }));
    document.querySelector(".reader-scroll")!.scrollTo({ top: 0, behavior: "instant" });
  });
  await expect
    .poll(() =>
      page
        .locator(".reader-scroll")
        .evaluate((e) => e.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0);
  await scrollSettled(page);
}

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
  // It gives up only the buttons' width: it runs up to them as it ran up
  // to the date (the header's padding, less the buttons' overlap of it).
  await expect
    .poll(async () => {
      const [sn, r] = await Promise.all([snippet.boundingBox(), reply.boundingBox()]);
      return r!.x - (sn!.x + sn!.width);
    })
    .toBeLessThanOrEqual(4.5);

  await away(page);
  await expect(reply).toBeHidden();
  await expect(date).toBeVisible();
  await expect.poll(() => width(snippet)).toBe(atRest);
});

/**
 * From here on, each CSS transition in an email's header is held where it
 * starts, so a test can look at it at any moment (`currentTime` on each
 * held one): the same every run, however slow the machine. Only the
 * header's: an email's body fades in on its own.
 */
async function holdHeaderTransitions(page: Page) {
  await page.evaluate(() => {
    const held: Animation[] = [];
    (window as unknown as { __held: Animation[] }).__held = held;
    document.addEventListener(
      "transitionrun",
      (e) => {
        if (!(e.target as Element).closest(".email-head")) return;
        for (const a of (e.target as Element).getAnimations())
          if ((a as CSSTransition).transitionProperty === e.propertyName && !held.includes(a)) {
            a.pause();
            a.currentTime = 0;
            held.push(a);
          }
      },
      true,
    );
  });
}

const heldCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __held: unknown[] }).__held.length);

/** Lets the held transitions end, ready for the next change. */
const releaseHeld = (page: Page) =>
  page.evaluate(() => {
    const held = (window as unknown as { __held: Animation[] }).__held;
    for (const a of held.splice(0)) a.finish();
  });

test("with the page's clock held, hovering an email shows its buttons only as time moves on", async ({
  page,
}) => {
  // `holdTime` and `advance` work with an email open: its frame runs no
  // script, and `page.clock`'s own calls waited on it forever.
  await driveTime(page);
  const { card, header } = await closedEmail(page);
  await header.hover();
  await away(page);
  const reply = card.getByRole("button", { name: /^Reply: / });
  await expect(reply).toBeHidden();
  await scrollSettled(page);
  await holdTime(page);
  const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + box.width - 250, box.y + 12);
  // Inside the wait (80 ms), nothing yet; well past it, the buttons.
  await advance(page, 40);
  await expect(reply).toBeHidden();
  await advance(page, 460);
  await expect(reply).toBeVisible();
});

test("the buttons wait a moment on hover, then cross-fade with the date where it was", async ({
  page,
}) => {
  const { card, header, snippet, date } = await closedEmail(page);
  await away(page);
  await expect(date).toBeVisible();
  // The reader lands on the first unread email, below this one: hovering
  // brings this one into view, and it's measured once the reader stands
  // still and its buttons have gone again.
  await header.hover();
  await away(page);
  await expect(card.getByRole("button", { name: /^Reply: / })).toBeHidden();
  await scrollSettled(page);
  const atRest = await width(snippet);
  // At rest the date sits right over the room kept for it in the line.
  const room = (await card.locator(".email-date-room").boundingBox())!;
  const shown = (await date.boundingBox())!;
  expect(Math.abs(shown.x + shown.width - (room.x + room.width))).toBeLessThanOrEqual(0.5);
  // Where the date is laid out (its fade also shrinks it a little).
  const dateX = await date.evaluate((e) => (e as HTMLElement).offsetLeft);
  const box = (await header.boundingBox())!;

  await holdHeaderTransitions(page);

  // How the header looks `ms` into the change: the buttons' and the date's
  // opacity, whether the buttons can be seen at all, where the date is,
  // and the snippet's width.
  const at = (ms: number) =>
    card.evaluate((el, t) => {
      for (const a of (window as unknown as { __held: Animation[] }).__held) a.currentTime = t;
      const buttonsEl = el.querySelector<HTMLElement>(".email-buttons")!;
      const dateEl = el.querySelector<HTMLElement>(".email-date")!;
      const snippetEl = [
        ...el.querySelectorAll<HTMLElement>("[data-email-header] .h-7 > span.truncate"),
      ].pop()!;
      return {
        buttons: Number(getComputedStyle(buttonsEl).opacity),
        shown: getComputedStyle(buttonsEl).visibility === "visible",
        date: Number(getComputedStyle(dateEl).opacity),
        dateShown: getComputedStyle(dateEl).visibility === "visible",
        dateX: dateEl.offsetLeft,
        snippet: snippetEl.getBoundingClientRect().width,
      };
    }, ms);
  const partly = (o: number) => o > 0.05 && o < 0.95;
  const times = [0, 40, 70, 100, 130, 160, 200, 240, 300];

  await page.mouse.move(box.x + box.width - 250, box.y + 12);
  await expect.poll(() => heldCount(page)).toBeGreaterThan(0);
  type Frame = Awaited<ReturnType<typeof at>>;
  const showing: Frame[] = [];
  for (const t of times) showing.push(await at(t));
  // The wait: a pointer passing over doesn't show the buttons at once.
  for (const f of showing.slice(0, 3))
    expect(f).toMatchObject({ shown: false, date: 1, snippet: atRest });
  // Then a cross-fade: a moment with both partly there.
  const both = (f: Frame) => f.shown && f.dateShown && partly(f.buttons) && partly(f.date);
  expect(showing.some(both)).toBe(true);
  // The buttons have their room before they show, and the date fades where it was.
  for (const f of showing) {
    if (f.shown || f.buttons > 0) expect(f.snippet).toBeLessThan(atRest);
    expect(f.dateX).toBe(dateX);
  }
  expect(showing.at(-1)).toMatchObject({ buttons: 1, shown: true, date: 0 });
  await releaseHeld(page);

  await away(page);
  await expect.poll(() => heldCount(page)).toBeGreaterThan(0);
  const hiding: Frame[] = [];
  for (const t of times) hiding.push(await at(t));
  expect(hiding.some(both)).toBe(true);
  // The snippet gets its room back only once the buttons are gone.
  for (const f of hiding) if (f.shown || f.buttons > 0) expect(f.snippet).toBeLessThan(atRest);
  expect(hiding.at(-1)).toMatchObject({ shown: false, date: 1, snippet: atRest });
  await releaseHeld(page);
});

test("each button grows where it stands, so a quick click lands on it", async ({ page }) => {
  const { card, header } = await closedEmail(page);
  // Brought into view (the reader lands on a later email), then left.
  await header.hover();
  await away(page);
  await expect(card.getByRole("button", { name: /^Reply: / })).toBeHidden();
  await scrollSettled(page);
  const box = (await header.boundingBox())!;
  await holdHeaderTransitions(page);
  await page.mouse.move(box.x + box.width - 250, box.y + 12);
  await expect.poll(() => heldCount(page)).toBeGreaterThan(0);

  // Each button's center the moment they can first be clicked (the wait
  // just over, still small), and what is under that point once they've grown.
  const early = await card.evaluate((el) => {
    for (const a of (window as unknown as { __held: Animation[] }).__held) a.currentTime = 81;
    const row = el.querySelector<HTMLElement>(".email-buttons")!;
    return {
      shown: getComputedStyle(row).visibility === "visible",
      centers: [...row.querySelectorAll("button")].map((b) => {
        const r = b.getBoundingClientRect();
        return { label: b.getAttribute("aria-label"), x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }),
    };
  });
  expect(early.shown).toBe(true);
  expect(early.centers).toHaveLength(4);
  const under = await page.evaluate((centers) => {
    for (const a of (window as unknown as { __held: Animation[] }).__held) a.currentTime = 400;
    return centers.map(
      (c) =>
        document.elementFromPoint(c.x, c.y)?.closest("button")?.getAttribute("aria-label") ?? null,
    );
  }, early.centers);
  expect(under).toEqual(early.centers.map((c) => c.label));
  await releaseHeld(page);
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
  await landingEnded(page);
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
  await shell(page);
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
  // The reply asks for its email only once its conversation has answered;
  // a Forward asked before that takes the reply's place before it asks, so
  // the hold would catch the forward's email instead (found in CI).
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          typeof (window as unknown as { __releaseReplySource?: () => void }).__releaseReplySource,
      ),
    )
    .toBe("function");
  await (await emailButton(page, cards(page).last(), /^Forward: /)).click();
  await expect.poll(() => reply.innerText()).toMatch(/^Forward/);

  await page.evaluate(() =>
    (window as unknown as { __releaseReplySource?: () => void }).__releaseReplySource?.(),
  );
  await frames(page);
  expect(await reply.innerText()).toMatch(/^Forward/);
});

test("opened from the Trash, Reply answers the deleted email shown, not one folded away", async ({
  page,
}) => {
  await shell(page);
  await expect(shownEmails(page)).toHaveCount(5);
  const second = shownEmails(page).nth(1);
  const id = await second.getAttribute("data-message-id");
  await (
    await emailMenu(page, second)
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await expect(shownEmails(page)).toHaveCount(4);

  // In the Trash, the deleted email is the one shown and the rest fold away.
  await openMoreView(page, "Trash");
  await page.getByRole("option").first().click();
  await expect(shownEmails(page)).toHaveCount(1);
  await expect(shownEmails(page)).toHaveAttribute("data-message-id", id!);

  await page
    .getByRole("button", { name: /^Reply\b/ })
    .first()
    .click();
  await expect
    .poll(async () => (await order(page)).filter((c) => c.startsWith("reply_source:")))
    .toEqual([`reply_source:${id}`]);
});

/** The list shows its view's own rows, not the last view's while they come. */
const listArrived = (page: Page) =>
  expect(page.locator('[role="listbox"][aria-busy="true"]')).toHaveCount(0);
const trashButton = (page: Page) => page.locator('[data-toolbar-end] [data-overflow="trash"]');
type Lists = { __holdLists(): void; __releaseLists(): void };

/** One email of the first conversation deleted, then the Trash's list shown. */
async function partlyTrashed(page: Page, extra = "") {
  await shell(page, extra);
  await expect(shownEmails(page)).toHaveCount(5);
  const second = shownEmails(page).nth(1);
  await (
    await emailMenu(page, second)
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await expect(shownEmails(page)).toHaveCount(4);
  await openMoreView(page, "Trash");
  await listArrived(page);
}

test("in the Trash, a conversation only partly there gets no Move to Trash", async ({ page }) => {
  await partlyTrashed(page);
  await page.getByRole("option").first().click();
  await expect(shownEmails(page)).toHaveCount(1);
  await expect(trashButton(page)).toBeDisabled();
});

/**
 * The Trash with its first row, the partly trashed conversation, archived,
 * so its button offers Move to Inbox. Returns that row and the row count.
 */
async function partlyTrashedArchived(page: Page, extra = "") {
  await partlyTrashed(page, extra);
  const rows = page.getByRole("option");
  const count = await rows.count();
  const partly = page.locator(
    `[data-thread-id="${await rows.first().getAttribute("data-thread-id")}"]`,
  );
  await partly.click();
  await expect(shownEmails(page)).toHaveCount(1);
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await archive.click();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  await expect(rows).toHaveCount(count);
  return { rows, count, partly, archive };
}

test("in the Trash, Move to Inbox keeps a conversation only partly there", async ({ page }) => {
  const { rows, count, partly, archive } = await partlyTrashedArchived(page);
  // The list isn't read again until the end, so it shows only what the
  // action did to it; the fewest rows it ever had is kept as it changes.
  await page.evaluate(() => (window as unknown as Lists).__holdLists());
  await page.evaluate(() => {
    const list = document.querySelector('[role="listbox"]')!;
    const w = window as unknown as { __fewestRows: number };
    const shown = () => list.querySelectorAll('[role="option"]').length;
    w.__fewestRows = shown();
    new MutationObserver(() => {
      w.__fewestRows = Math.min(w.__fewestRows, shown());
    }).observe(list, { childList: true, subtree: true });
  });
  await archive.click();
  // Its deleted email stays in the Trash, so the row stays, now in the
  // Inbox, and stays chosen.
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await expect(partly).toHaveAttribute("aria-selected", "true");
  await expect(rows).toHaveCount(count);
  expect(
    await page.evaluate(() => (window as unknown as { __fewestRows: number }).__fewestRows),
  ).toBe(count);
  // And after the list read again comes in.
  await page.evaluate(() => (window as unknown as Lists).__releaseLists());
  await frames(page);
  await expect(rows).toHaveCount(count);
  await expect(partly).toHaveAttribute("aria-selected", "true");
});

test("in the Trash, Move to Inbox on a mixed pick keeps the partly trashed one picked", async ({
  page,
}) => {
  // The second and third conversations are wholly in the Trash.
  const { rows, count, partly, archive } = await partlyTrashedArchived(page, "&trashedRows=1,2");
  const [first, second] = [rows.nth(1), rows.nth(2)];
  const ids = [
    await first.getAttribute("data-thread-id"),
    await second.getAttribute("data-thread-id"),
  ];
  // One wholly trashed open; the partly trashed one and the other wholly
  // trashed one picked with it. The list isn't read again until the end.
  await second.click();
  await partly.click({ modifiers: ["Meta"] });
  await first.click({ modifiers: ["Meta"] });
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox 3/);
  await page.evaluate(() => (window as unknown as Lists).__holdLists());
  await archive.click();
  // The two wholly trashed ones go; the partly trashed one stays, picked.
  for (const id of ids) await expect(page.locator(`[data-thread-id="${id}"]`)).toHaveCount(0);
  await expect(rows).toHaveCount(count - 2);
  await expect(partly).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => (window as unknown as Lists).__releaseLists());
});

test("Undo of a Move to Inbox doesn't reopen a conversation it didn't move", async ({ page }) => {
  const { rows, partly, archive } = await partlyTrashedArchived(page, "&trashedRows=1");
  // The partly trashed one open, the wholly trashed one picked with it.
  const whole = rows.nth(1);
  const wholeId = await whole.getAttribute("data-thread-id");
  await whole.click({ modifiers: ["Meta"] });
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox 2/);
  await page.evaluate(() => (window as unknown as Lists).__holdLists());
  await archive.click();
  await expect(page.locator(`[data-thread-id="${wholeId}"]`)).toHaveCount(0);
  await expect(partly).toHaveAttribute("aria-selected", "true");
  // Another one opened, then Undo: the open one stays open.
  const other = rows.nth(1);
  await other.click();
  await expect(other).toHaveAttribute("aria-selected", "true");
  await expect(partly).toHaveAttribute("aria-selected", "false");
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  await frames(page);
  await expect(other).toHaveAttribute("aria-selected", "true");
  await expect(partly).toHaveAttribute("aria-selected", "false");
  await page.evaluate(() => (window as unknown as Lists).__releaseLists());
});

test("leaving the Trash, its rows get no Move to Trash until the next list comes", async ({
  page,
}) => {
  await partlyTrashed(page);
  // All Mail's list (not asked for yet) waits, so the Trash's rows stand
  // in for it. The More fold is still open.
  await page.evaluate(() => (window as unknown as Lists).__holdLists());
  await page.locator("nav").first().getByRole("button", { name: "All Mail", exact: true }).click();
  await expect(page.locator('[role="listbox"][aria-busy="true"]')).toHaveCount(1);
  await page.getByRole("option").first().click();
  await expect(trashButton(page)).toBeDisabled();
  // With All Mail's own rows in, it's offered again.
  await page.evaluate(() => (window as unknown as Lists).__releaseLists());
  await listArrived(page);
  await expect(trashButton(page)).toBeEnabled();
});

/**
 * Shows an email's buttons, the pointer on its header first, and returns
 * the one named once it can be clicked. The buttons grow in after the
 * hover, and a click on a button still growing isn't stable, so
 * Playwright tries again, and each try after the first scrolls the button
 * into view its own way (end, center, start). That scroll moved the header
 * from under the pointer (or under the reader's sticky foot), its buttons
 * hid, and the click waited for a hidden button until the test timed out
 * (found in CI, for ⋯ and for Forward). So the header is first put in the
 * middle of the reader, and the click waits until the button shows and
 * nothing in the header is still moving: at most 300 frames, then it fails
 * here, saying so.
 */
async function emailButton(page: Page, card: Locator, name: RegExp) {
  const header = card.locator("[data-email-header]");
  await header.evaluate((h) => h.scrollIntoView({ block: "center", behavior: "instant" }));
  await scrollSettled(page);
  await header.hover();
  const button = card.getByRole("button", { name });
  await button.evaluate(async (el) => {
    const head = el.closest(".email-head")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    for (let n = 0, still = 0; still < 2; n++) {
      if (n >= 300) throw new Error("the email's buttons were still moving after 300 frames");
      await frame();
      const shown = getComputedStyle(el).visibility === "visible";
      const moving = head.getAnimations({ subtree: true }).some((a) => a.playState === "running");
      still = shown && !moving ? still + 1 : 0;
    }
  });
  return button;
}

/** Opens an email's menu from its ⋯ (see `emailButton`). */
async function emailMenu(page: Page, card: Locator) {
  await (await emailButton(page, card, /^More actions for /)).click();
  const menu = page.getByRole("menu", { name: "This email" });
  await expect(menu).toBeVisible();
  return menu;
}

/** The emails shown, without the lines standing for folded ones. */
const shownEmails = (page: Page) =>
  page.locator(".reader-scroll section[data-message-id]:not([data-folded])");

test("Delete this email folds it into a line, Show brings it back, and Undo restores it", async ({
  page,
}) => {
  // Answered with the conversation's own ID, as in the app, so a change
  // shows in the reader before Gmail answers.
  await shell(page);
  await expect(shownEmails(page)).toHaveCount(5);
  const second = shownEmails(page).nth(1);
  const id = await second.getAttribute("data-message-id");
  await (
    await emailMenu(page, second)
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  expect(await order(page)).toContain(`messages_set_trashed:${id}:trashed=true,inbox=false`);
  await expect(shownEmails(page)).toHaveCount(4);
  const line = page.getByRole("button", { name: "1 deleted email · Show" });
  await expect(line).toBeVisible();
  // Its place in the conversation: between the first email and the third.
  const [above, folded] = await Promise.all([
    shownEmails(page).first().boundingBox(),
    line.boundingBox(),
  ]);
  expect(folded!.y).toBeGreaterThan(above!.y);

  // Undo, after the delete has finished: back out of the Trash and into
  // the Inbox, where it was.
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(shownEmails(page)).toHaveCount(5);
  await expect(line).toHaveCount(0);
  expect(await order(page)).toContain(`messages_set_trashed:${id}:trashed=false,inbox=true`);

  // Deleted again, then shown: marked as in the Trash, read out so, and its
  // menu offers Move this email to Inbox in Delete's place.
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await line.click();
  await expect(shownEmails(page)).toHaveCount(5);
  const shown = page.locator(`.reader-scroll section[data-message-id="${id}"]`);
  await expect(shown.getByText("In Trash")).toBeVisible();
  await expect(shown).toHaveAttribute("aria-label", /in Trash/);
  const menu = await emailMenu(page, shown);
  await expect(menu.getByRole("menuitem", { name: "Delete this email" })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "Move this email to Inbox" }).click();
  await expect(shown.getByText("In Trash")).toHaveCount(0);
  expect(
    (await order(page)).filter((c) => c === `messages_set_trashed:${id}:trashed=false,inbox=true`),
  ).toHaveLength(2);

  // Shown again from its line, then a move to the Inbox Gmail refuses: it
  // goes back to the Trash and stays shown, as it was. The error comes
  // after the move has shown, and the email shows in the Trash again once
  // the conversation is read again.
  await (await emailMenu(page, shown)).getByRole("menuitem", { name: "Delete this email" }).click();
  await line.click();
  await expect(shown.getByText("In Trash")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __refuseEmailChange?: boolean }).__refuseEmailChange = true;
  });
  await (
    await emailMenu(page, shown)
  )
    .getByRole("menuitem", { name: "Move this email to Inbox" })
    .click();
  await expect(page.getByText(/^Couldn’t /)).toBeVisible();
  await expect(shown.getByText("In Trash")).toBeVisible();
  await expect(shownEmails(page)).toHaveCount(5);

  // Moved to the Inbox (accepted this time), then deleted once more in the
  // same visit: it folds again, as at first.
  await (
    await emailMenu(page, shown)
  )
    .getByRole("menuitem", { name: "Move this email to Inbox" })
    .click();
  await expect(shown.getByText("In Trash")).toHaveCount(0);
  await (await emailMenu(page, shown)).getByRole("menuitem", { name: "Delete this email" }).click();
  await expect(shownEmails(page)).toHaveCount(4);
  await expect(line).toBeVisible();
});

test("Undo waits for the email's Delete to go through", async ({ page }) => {
  await shell(page);
  const id = await shownEmails(page).nth(1).getAttribute("data-message-id");
  await page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  // The reader shows the Delete while Gmail still holds it: the email
  // folds into a line.
  await expect(page.locator(".reader-scroll section[data-folded]")).toHaveCount(1);
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  // Two frames for an undo sent at once to reach the faked Rust side: only
  // the Delete is on its way (code review).
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { __changesWaiting: string[] }).__changesWaiting,
    ),
  ).toEqual(["messages_set_trashed:trashed=true,toInbox=false"]);
  await page.evaluate(() => (window as unknown as { __releaseChanges(): void }).__releaseChanges());
  await expect
    .poll(() => order(page))
    .toContain(`messages_set_trashed:${id}:trashed=false,inbox=true`);
  await expect(page.locator(".reader-scroll section[data-folded]")).toHaveCount(0);
});

test("each folded line shows only its own emails", async ({ page }) => {
  await shell(page);
  for (const at of [1, 2]) {
    // The second and then the fourth: two lines with an email between.
    await (
      await emailMenu(page, shownEmails(page).nth(at))
    )
      .getByRole("menuitem", { name: "Delete this email" })
      .click();
  }
  const lines = page.locator(".reader-scroll section[data-folded]");
  await expect(lines).toHaveCount(2);
  await lines.first().getByRole("button", { name: /Show/ }).click();
  await expect(lines).toHaveCount(1);
  await expect(shownEmails(page)).toHaveCount(4);
});

test("the arrow keys stop on a folded line, and Enter shows its emails", async ({ page }) => {
  await shell(page);
  const second = shownEmails(page).nth(1);
  await (
    await emailMenu(page, second)
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  const line = page.locator(".reader-scroll section[data-folded]");
  await expect(line).toHaveCount(1);
  // → gives the conversation the keyboard; ↑ goes up to the first email,
  // and ↓ from there stops on the line rather than stepping past it. Each
  // key waits for the reader to stand still, as a key pressed mid-scroll
  // goes on from where that scroll is heading. Where the reader stands
  // before → depends on when the click on the menu stopped its landing on
  // the first unread: with the first email out of view, → outlines one
  // further down, so ↑ is pressed until the first is outlined.
  await page.getByRole("option").first().click();
  await scrollSettled(page);
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".reader-scroll [data-outlined]")).toHaveCount(1);
  const first = shownEmails(page).first();
  for (let i = 0; i < 10 && (await first.getAttribute("data-outlined")) !== "true"; i++) {
    await scrollSettled(page);
    await page.keyboard.press("ArrowUp");
    await scrollSettled(page);
  }
  await expect(first).toHaveAttribute("data-outlined", "true");
  await page.keyboard.press("ArrowDown");
  await expect(line).toHaveAttribute("data-outlined", "true");
  await expect(line).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(line).toHaveCount(0);
  await expect(shownEmails(page)).toHaveCount(5);
});

test("Mark unread from here marks that email and the later ones, and the conversation stays open", async ({
  page,
}) => {
  await shell(page);
  // The first three are read; the last two already unread.
  const ids = await shownEmails(page).evaluateAll((els) =>
    els.map((e) => e.getAttribute("data-message-id")),
  );
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Mark unread from here" })
    .click();
  expect(await order(page)).toContain(`messages_set_read:${ids[1]},${ids[2]}`);
  await expect(shownEmails(page)).toHaveCount(5);
  await expect(shownEmails(page).first()).not.toHaveAttribute("aria-label", /unread/);
  for (const i of [1, 2, 3, 4])
    await expect(shownEmails(page).nth(i)).toHaveAttribute("aria-label", /unread/);
});

test("marking emails unread cancels the mark-read the opening scheduled", async ({ page }) => {
  // Settings → Viewing: mark read after a few seconds.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "delay" })),
  );
  await driveTime(page);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await expect(page.getByRole("option").first()).toBeVisible();
  // Time stands still from before the conversation opens until the emails
  // are marked unread, so its mark-read can't come first however slow the
  // runner. No frame comes for Playwright's checks before a click while it
  // does: the events go straight to the row, the email (a right-click, as
  // the ⋯ shows only on hover) and the menu item.
  await holdTime(page);
  const opened = await page.evaluate(() => Date.now());
  await page.getByRole("option").first().dispatchEvent("click");
  await advance(page, 500);
  await shownEmails(page)
    .nth(1)
    .locator("[data-email-header]")
    .dispatchEvent("contextmenu", { clientX: 400, clientY: 300 });
  await page
    .getByRole("menu", { name: "This email" })
    .getByRole("menuitem", { name: "Mark unread from here" })
    .dispatchEvent("click");
  await page.clock.resume();
  await expect
    .poll(async () => (await order(page)).some((c) => c.startsWith("messages_set_read:")))
    .toBe(true);
  // Once the page's clock is well past the delay, the conversation still
  // hasn't been marked read.
  await page.waitForFunction((t) => Date.now() > t, opened + MARK_READ_DELAY_MS + 1000);
  expect((await order(page)).filter((c) => c.startsWith("threads_set_read:"))).toEqual([]);
  await expect(shownEmails(page).nth(1)).toHaveAttribute("aria-label", /unread/);
});

test("Label this email… shows and changes that email's own labels", async ({ page }) => {
  await shell(page, "&labels=1");
  const first = shownEmails(page).first();
  const id = await first.getAttribute("data-message-id");
  await (await emailMenu(page, first)).getByRole("menuitem", { name: "Label this email…" }).click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  const travel = picker.getByRole("option", { name: /Travel/ });
  await expect(travel).toHaveAttribute("aria-checked", "false");
  await travel.click();
  expect(await order(page)).toContain(`messages_change_labels:${id}`);
  await expect(travel).toHaveAttribute("aria-checked", "true");
  await picker.getByRole("textbox", { name: "Filter labels" }).press("Escape");
  await expect(picker).toHaveCount(0);

  // Another email of the conversation doesn't have it.
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Label this email…" })
    .click();
  await expect(picker.getByRole("option", { name: /Travel/ })).toHaveAttribute(
    "aria-checked",
    "false",
  );
});

test("the label picker for the last email stays inside the window", async ({ page }) => {
  await shell(page, "&labels=1");
  const last = shownEmails(page).last();
  await last.scrollIntoViewIfNeeded();
  await (await emailMenu(page, last)).getByRole("menuitem", { name: "Label this email…" }).click();
  const box = await page.getByRole("dialog", { name: "Labels" }).boundingBox();
  const height = page.viewportSize()!.height;
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(height);
});

const hold = (page: Page) =>
  page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
const release = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseChanges(): void }).__releaseChanges());
/** Answers only the first change waiting; the hold goes on. */
const releaseOne = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseChange(): void }).__releaseChange());
const waiting = (page: Page) =>
  page.evaluate(() => (window as unknown as { __changesWaiting: string[] }).__changesWaiting);
/** Two frames: a change sent at once has reached the faked Rust side. */
const twoFrames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/**
 * The shell with the first email of the open conversation labeled
 * "Archive box" on its own, then that conversation and the next picked
 * and given the label from the toolbar.
 */
async function labeledTwice(page: Page) {
  await shell(page, "&labels=1");
  let picker = await emailLabels(page, 0);
  await archiveBox(picker).click();
  await expect(archiveBox(picker)).toHaveAttribute("aria-checked", "true");
  await picker.getByRole("textbox", { name: "Filter labels" }).press("Escape");
  await expect(picker).toHaveCount(0);

  const first = Number(await page.getByRole("option").first().getAttribute("data-thread-id"));
  const second = Number(await page.getByRole("option").nth(1).getAttribute("data-thread-id"));
  const emails = (await shownEmails(page).evaluateAll((all) =>
    all.map((e) => Number(e.getAttribute("data-message-id"))),
  )) as number[];
  await page
    .getByRole("option")
    .nth(1)
    .click({ modifiers: ["Meta"] });
  await page.locator("#toolbar-label").click();
  picker = page.getByRole("dialog", { name: "Labels" });
  await archiveBox(picker).click();
  await expect.poll(() => order(page)).toContain(`threads_change_labels:${first},${second}`);
  await picker.getByRole("textbox", { name: "Filter labels" }).press("Escape");
  await expect(picker).toHaveCount(0);
  return { first, second, emails };
}

const emailLabels = async (page: Page, n: number) => {
  await (
    await emailMenu(page, shownEmails(page).nth(n))
  )
    .getByRole("menuitem", { name: "Label this email…" })
    .click();
  return page.getByRole("dialog", { name: "Labels" });
};
const archiveBox = (picker: Locator) => picker.getByRole("option", { name: /Archive box/ });
const undoButton = (page: Page) =>
  page.getByRole("status").getByRole("button", { name: "Undo", exact: true });

test("Undo of a label added to conversations leaves it on an email that had it before", async ({
  page,
}) => {
  const { second, emails } = await labeledTwice(page);
  // Undo right away, before its toast goes: the label comes off the
  // emails the toolbar put it on, in both conversations, and not off the
  // first email.
  await undoButton(page).click();
  await expect
    .poll(() => order(page))
    .toEqual(
      expect.arrayContaining([
        `messages_change_labels:${emails.slice(1).join(",")}`,
        `messages_change_labels:${second * 1000 + 1},${second * 1000 + 2}`,
      ]),
    );
  // Nothing after the toolbar's change touches the first email.
  const calls = await order(page);
  const after = calls.slice(calls.findIndex((c) => c.startsWith("threads_change_labels:")));
  const undone = after.filter((c) => c.startsWith("messages_change_labels:"));
  expect(undone).toHaveLength(2);
  const touched = undone.flatMap((c) => c.split(":")[1]!.split(",").map(Number));
  expect(touched).not.toContain(emails[0]);
  await expect(archiveBox(await emailLabels(page, 1))).toHaveAttribute("aria-checked", "false");
  await page.getByRole("dialog", { name: "Labels" }).getByRole("textbox").press("Escape");
  await expect(archiveBox(await emailLabels(page, 0))).toHaveAttribute("aria-checked", "true");
});

test("a label change Gmail takes only partly keeps Undo for the conversation that changed", async ({
  page,
}) => {
  await shell(page, "&labels=1");
  const first = Number(await page.getByRole("option").first().getAttribute("data-thread-id"));
  const second = Number(await page.getByRole("option").nth(1).getAttribute("data-thread-id"));
  await page
    .getByRole("option")
    .nth(1)
    .click({ modifiers: ["Meta"] });
  await page.evaluate(
    (id) => ((window as unknown as { __refuseThreads?: number[] }).__refuseThreads = [id]),
    first,
  );
  await page.locator("#toolbar-label").click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  await archiveBox(picker).click();
  await expect.poll(() => order(page)).toContain(`threads_change_labels:${first},${second}`);
  await picker.getByRole("textbox", { name: "Filter labels" }).press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText(
    "Couldn’t change labels on 1 of 2 conversations",
  );
  // Undo takes the label back off the second conversation's emails only.
  await undoButton(page).click();
  const secondEmails = `messages_change_labels:${second * 1000 + 1},${second * 1000 + 2}`;
  await expect.poll(() => order(page)).toContain(secondEmails);
  const calls = await order(page);
  const after = calls.slice(calls.findIndex((c) => c.startsWith("threads_change_labels:")));
  expect(after.filter((c) => c.startsWith("messages_change_labels:"))).toEqual([secondEmails]);
});

test("a label change made after Undo isn't overtaken by it", async ({ page }) => {
  await labeledTwice(page);
  // Gmail holds every change from here on; Undo is pressed, then the
  // label given again. Undo's changes go first, one after another, and the
  // label given again only after both, so it can't land between them and
  // it's the one that stays.
  await hold(page);
  await undoButton(page).click();
  const kinds = async () => (await waiting(page)).map((c) => c.split(":")[0]);
  await expect.poll(kinds).toEqual(["messages_change_labels"]);
  await page.locator("#toolbar-label").click();
  const picker = page.getByRole("dialog", { name: "Labels" });
  await archiveBox(picker).click();
  await twoFrames(page);
  expect(await kinds()).toEqual(["messages_change_labels"]);
  await releaseOne(page);
  await expect.poll(kinds).toEqual(["messages_change_labels"]);
  await releaseOne(page);
  await expect.poll(kinds).toEqual(["threads_change_labels"]);
  await release(page);
  await picker.getByRole("textbox", { name: "Filter labels" }).press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(archiveBox(await emailLabels(page, 1))).toHaveAttribute("aria-checked", "true");
});

test("Undo of a label change settles only once every conversation's part has", async ({ page }) => {
  await labeledTwice(page);
  // Gmail holds Undo's two changes and refuses the first: the Undo isn't
  // over (no error yet, the lists not read again) until the second, sent
  // after it, is answered too.
  await hold(page);
  await undoButton(page).click();
  const emailChanges = async () =>
    (await waiting(page)).filter((c) => c.startsWith("messages_")).length;
  await expect.poll(emailChanges).toBe(1);
  await page.evaluate(() => {
    const g = window as unknown as { __refuseEmailChange: boolean; __releaseChange(): void };
    g.__refuseEmailChange = true;
    g.__releaseChange();
  });
  await expect.poll(emailChanges).toBe(1);
  // Ten frames: the refusal has long come back by then.
  for (let i = 0; i < 5; i++) await twoFrames(page);
  const refused = page.getByRole("status").getByText(/^Couldn’t /);
  // Read once: a retrying check would pass when an early error toast
  // times out.
  expect(await refused.count()).toBe(0);
  await release(page);
  await expect(refused).toBeVisible();
});

test("an email's change waits for a conversation action on the same account", async ({ page }) => {
  // Opening it leaves it as it was, so the only changes are the test's.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await shell(page, "&strict=0");
  await hold(page);
  await page.keyboard.press("s");
  const kinds = async () => (await waiting(page)).map((c) => c.split(":")[0]);
  await expect.poll(kinds).toEqual(["threads_set_starred"]);
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Mark unread from here" })
    .click();
  // Unread on screen at once; the request waits for the star.
  await expect(shownEmails(page).nth(1)).toHaveAttribute("aria-label", /unread/);
  await twoFrames(page);
  expect(await kinds()).toEqual(["threads_set_starred"]);
  await releaseOne(page);
  await expect.poll(kinds).toEqual(["messages_set_read"]);
  await release(page);
});

test("Undo of a Delete that took the whole conversation waits for it to go through", async ({
  page,
}) => {
  await shell(page);
  const first = await shownEmails(page).first().getAttribute("data-message-id");
  // Every email but the first deleted, the last each time: the first is
  // then the only one outside the Trash, and deleting it takes the
  // conversation (a conversation action, which moves on to the next).
  for (let left = 4; left >= 1; left--) {
    await (
      await emailMenu(page, shownEmails(page).last())
    )
      .getByRole("menuitem", { name: "Delete this email" })
      .click();
    await expect(shownEmails(page)).toHaveCount(left);
  }
  await hold(page);
  await (
    await emailMenu(page, shownEmails(page).first())
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  // Only the conversation's move to the Trash is on its way (and the next
  // conversation's mark-read): Undo's change waits for it.
  await twoFrames(page);
  const held = await waiting(page);
  expect(held).toContain("threads_set_trashed:trashed=true");
  expect(held.filter((c) => c.startsWith("messages_"))).toEqual([]);
  // Then Undo puts back only what the Delete moved: that email, into the
  // Inbox, not the ones already in the Trash.
  await release(page);
  await expect
    .poll(async () =>
      (await order(page)).filter(
        (c) => c.startsWith("messages_set_trashed:") && c.includes("trashed=false"),
      ),
    )
    .toEqual([`messages_set_trashed:${first}:trashed=false,inbox=true`]);
});

test("of two email changes queued, a refused first one comes back and the second still goes through", async ({
  page,
}) => {
  await shell(page);
  const [a, b] = await Promise.all([
    shownEmails(page).nth(1).getAttribute("data-message-id"),
    shownEmails(page).nth(3).getAttribute("data-message-id"),
  ]);
  await hold(page);
  await page.evaluate(() => {
    (window as unknown as { __refuseEmailChange: boolean }).__refuseEmailChange = true;
  });
  await (
    await emailMenu(page, page.locator(`.reader-scroll section[data-message-id="${a}"]`))
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await expect(shownEmails(page)).toHaveCount(4);
  await (
    await emailMenu(
      page,
      page.locator(`.reader-scroll section[data-message-id="${b}"]:not([data-folded])`),
    )
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await expect(shownEmails(page)).toHaveCount(3);
  // The second waits behind the first.
  await twoFrames(page);
  expect(await waiting(page)).toEqual(["messages_set_trashed:trashed=true,toInbox=false"]);

  // Gmail refuses the first: it comes back, and the second goes through.
  await release(page);
  await expect(page.getByText("Gmail refused the change")).toBeVisible();
  await expect
    .poll(() => order(page))
    .toContain(`messages_set_trashed:${b}:trashed=true,inbox=false`);
  await expect(
    page.locator(`.reader-scroll section[data-message-id="${a}"]:not([data-folded])`),
  ).toBeVisible();
  await expect(shownEmails(page)).toHaveCount(4);
  await expect(page.locator(".reader-scroll section[data-folded]")).toHaveCount(1);
});

test("n and p step over a folded line, from email to email", async ({ page }) => {
  await shell(page);
  const ids = await shownEmails(page).evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).dataset.messageId),
  );
  // The second folds into a line between the first and the third; the
  // line carries the second's id.
  await (
    await emailMenu(page, shownEmails(page).nth(1))
  )
    .getByRole("menuitem", { name: "Delete this email" })
    .click();
  await expect(page.locator(".reader-scroll section[data-folded]")).toHaveCount(1);
  // Where the reader stands now depends on the click's scroll and on the
  // fold, and can be a little past the third's top, where n goes on to the
  // fourth (found in CI). So the reader goes back to its top, as shell()
  // leaves it, and n stops on the first; then n to the third, past the
  // line, p back to the first and n again.
  await page.evaluate(() =>
    document.querySelector(".reader-scroll")!.scrollTo({ top: 0, behavior: "instant" }),
  );
  await scrollSettled(page);
  await page.keyboard.press("n");
  await expect.poll(() => topEmail(page)).toBe(ids[0]);
  await scrollSettled(page);
  await page.keyboard.press("n");
  await expect.poll(() => topEmail(page)).toBe(ids[2]);
  await scrollSettled(page);
  await page.keyboard.press("p");
  await expect.poll(() => topEmail(page)).toBe(ids[0]);
  await scrollSettled(page);
  await page.keyboard.press("n");
  await expect.poll(() => topEmail(page)).toBe(ids[2]);
});

/** The email (or line) at the top of the reader. */
function topEmail(page: Page) {
  return page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!;
    const top = reader.getBoundingClientRect().top;
    const sections = [...reader.querySelectorAll<HTMLElement>("section[data-message-id]")];
    return sections.find((c) => Math.abs(c.getBoundingClientRect().top - top) <= 1)?.dataset
      .messageId;
  });
}
