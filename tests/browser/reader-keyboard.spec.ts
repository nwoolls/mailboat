import { expect, type Page, test } from "@playwright/test";
import { readerLineStep } from "../../src/features/reader/model/readerKeys";
import { REPLY_FOLLOW_EVENT } from "../../src/shared/lib/replyFollow";
import { scrollSettled } from "./reader";

/**
 * An open conversation with the keyboard (owner, 2026-11-23): → or Enter
 * from the list hands it the keyboard with an email outlined; ↑ / ↓ go
 * through the emails (reading down a long one first), → / ← open and
 * close the outlined one, and ← on a closed one or Esc go back to the
 * list. Esc in a reply's text hands the keyboard to the conversation.
 */
const outlined = (page: Page) => page.locator("section[data-outlined]");
const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");
const readerOpen = (page: Page) =>
  page.locator(".panel-slide-content.from-right").first().getAttribute("data-open");
const outlinedIndex = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".reader-scroll section[data-message-id]")].findIndex((c) =>
      c.hasAttribute("data-outlined"),
    ),
  );

/**
 * Makes the reader's smooth scrolls start `ms` late while it's set, as
 * WebKit's can on a busy machine: the scroll asked for doesn't move for a
 * while, so a wait for the reader to stand still returns before it has
 * started (docs/ROADMAP.md → Flaky tests, 2026-11-28). Call before `goto`;
 * `setScrollDelay` turns it on and off. A later scroll replaces one still
 * waiting, as in WebKit: kept, each late scroll from a run of keys landed
 * on its own, and under load the last one pulled the reader back after the
 * test had moved on (docs/ROADMAP.md → Flaky tests, 2026-11-30).
 */
async function lateSmoothScrolls(page: Page) {
  await page.addInitScript(() => {
    const original = Element.prototype.scrollTo;
    const waiting = new WeakMap<Element, number>();
    Element.prototype.scrollTo = function (this: Element, ...args: unknown[]) {
      clearTimeout(waiting.get(this));
      waiting.delete(this);
      const w = window as unknown as { __scrollDelay?: number; __dropSmoothScrolls?: boolean };
      const delay = w.__scrollDelay ?? 0;
      const options = args[0];
      const smooth =
        typeof options === "object" && (options as ScrollToOptions | null)?.behavior === "smooth";
      // Lost, as WebKit can lose one asked for just before the page stalls.
      if (w.__dropSmoothScrolls && smooth && this.classList.contains("reader-scroll")) return;
      if (delay > 0 && smooth && this.classList.contains("reader-scroll")) {
        waiting.set(
          this,
          window.setTimeout(() => {
            waiting.delete(this);
            const ran = window as unknown as { __lateScrollsRan?: number };
            ran.__lateScrollsRan = (ran.__lateScrollsRan ?? 0) + 1;
            original.apply(this, args as never);
          }, delay),
        );
        return;
      }
      return original.apply(this, args as never);
    } as typeof Element.prototype.scrollTo;
  });
}

/**
 * While on, the reader's smooth scrolls are lost (with `lateSmoothScrolls`
 * called before `goto`): WebKit lost one asked for just before the page
 * stalled, and the reader never moved (docs/ROADMAP.md → Flaky tests,
 * 2026-12-02).
 */
const setDropSmoothScrolls = (page: Page, on: boolean) =>
  page.evaluate((drop) => {
    (window as unknown as { __dropSmoothScrolls: boolean }).__dropSmoothScrolls = drop;
  }, on);

/**
 * How many late smooth scrolls have run (with `lateSmoothScrolls`): a test
 * that plays a late start checks that one ran, rather than being replaced
 * by something else that got the reader there (review, 2026-12-02).
 */
const lateScrollsRan = (page: Page) =>
  page.evaluate(() => (window as unknown as { __lateScrollsRan?: number }).__lateScrollsRan ?? 0);

const setScrollDelay = (page: Page, ms: number) =>
  page.evaluate((delay) => {
    (window as unknown as { __scrollDelay: number }).__scrollDelay = delay;
  }, ms);

/**
 * Waits until the reader shows the first email's top, where ↑ through the
 * conversation takes it, and has stopped there. Standing still alone isn't
 * enough: a smooth scroll that hasn't started yet stands still too.
 */
async function atFirstEmail(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
        const first = reader.querySelector<HTMLElement>("section[data-message-id]")!;
        return first.getBoundingClientRect().top - reader.getBoundingClientRect().top;
      }),
    )
    .toBeGreaterThanOrEqual(-1);
  await scrollSettled(page);
}

/**
 * Waits until every open email's text has loaded and shows: its frame
 * fades in once it has measured its height.
 */
async function openTextShown(page: Page) {
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const frames = [
          ...document.querySelectorAll<HTMLIFrameElement>(
            '.reader-scroll iframe[title="Message content"]',
          ),
        ];
        return frames.length > 0 && frames.every((f) => f.style.opacity === "1");
      }),
    )
    .toBe(true);
}

/**
 * `extra`: more of the harness's options. The emails' text answers a moment after the
 * cards show (`&openDelay`), as on a busy runner, so a test that presses a
 * key before the reader has landed fails every time, not now and then.
 */
async function preview(page: Page, extra = "") {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(
    `/tests/browser/harness.html?mode=shell&rows=1&conversation=all&openDelay=300${extra}`,
  );
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  // Every open email's text loaded and shown (its frame fades in once it
  // has measured its height), and the reader landed on the first unread
  // and still. The cards show before the text, and a key stops the
  // landing: on a busy runner → was pressed while the text was loading,
  // the reader stayed at the top with the whole conversation in view, and
  // ↑ had nothing to scroll, so it set no aim (docs/ROADMAP.md → Flaky
  // tests, 2026-11-29).
  await openTextShown(page);
  await scrollSettled(page);
  // Back on the list, as after a click on a row.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test("→ hands the conversation the keyboard, ↑ / ↓ move the outline", async ({ page }) => {
  await preview(page);
  await expect(outlined(page)).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(outlined(page)).toHaveCount(1);
  const start = await outlinedIndex(page);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => outlinedIndex(page)).toBe(1);
  // The list's selection didn't move meanwhile.
  await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  expect(start).toBeGreaterThanOrEqual(0);
});

test("→ opens the outlined email, ← closes it, ← again goes back to the list", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  // The first email is closed in a conversation opened at its newest.
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  const header = cards(page).first().locator("[data-email-header]");
  const wasOpen = await header.getAttribute("aria-expanded");
  if (wasOpen === "true") await page.keyboard.press("ArrowLeft");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowRight");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(outlined(page)).toHaveCount(0);
  expect(await readerOpen(page)).toBe("true");
});

test("Esc goes back to the list, and the next Esc hides the reader", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("Enter");
  await expect(outlined(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(outlined(page)).toHaveCount(0);
  expect(await readerOpen(page)).toBe("true");
  await page.keyboard.press("Escape");
  await expect.poll(() => readerOpen(page)).toBe("false");
});

test("↓ reads down a long email before outlining the next", async ({ page }) => {
  await lateSmoothScrolls(page);
  await preview(page);
  await page.keyboard.press("ArrowRight");
  // The scroll up to the first email starts a second late, as it did on a
  // busy CI runner: the test has to wait for the reader to get there, not
  // only to stand still.
  await setScrollDelay(page, 1000);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await setScrollDelay(page, 0);
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await atFirstEmail(page);
  expect(await lateScrollsRan(page)).toBeGreaterThan(0);
  await page.keyboard.press("ArrowRight");
  // Made long, as a newsletter would be.
  await cards(page)
    .first()
    .evaluate((card) => {
      const tall = document.createElement("div");
      tall.style.height = "3000px";
      card.append(tall);
    });
  await scrollSettled(page);
  const before = await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop);
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop))
    .toBeGreaterThan(before);
  expect(await outlinedIndex(page)).toBe(0);
});

test("a click in the conversation gives it the keyboard", async ({ page }) => {
  await preview(page);
  await page.locator(".reader-scroll h1").click();
  await page.keyboard.press("ArrowDown");
  await expect(outlined(page)).toHaveCount(1);
  await expect(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
});

/**
 * The subject can be selected with the mouse to copy it (owner,
 * 2026-12-03): the press gave the reader focus, which went straight on to
 * an email's card and ended the selection before the drag began. A right
 * click still selected a word, since it doesn't drag. From the list, and
 * with a card already focused, whose blur reaches the reader first
 * (review).
 */
for (const from of ["the list", "a focused email"] as const) {
  test(`a drag across the subject selects it, from ${from}, and the keys still work`, async ({
    page,
  }) => {
    await preview(page);
    if (from === "a focused email") {
      await page.keyboard.press("ArrowRight");
      await expect(outlined(page)).toBeFocused();
    }
    // Up to the subject: the reader landed on the first unread email, and
    // keeps landing there for a moment. A scroll then counts as a hand only
    // with the pointer over an email, and WebKit's hover could still be on
    // one from when the reader slid in, or not, so the scroll was sometimes
    // landed again and the drag went above the reader. The pointer is moved
    // off the emails, so it's never a hand, and a wheel, as a person's
    // scroll up starts with, ends the landing first.
    await page.mouse.move(1, 1);
    await page.evaluate(() => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
      document.querySelector(".reader-scroll")!.scrollTo({ top: 0, behavior: "instant" });
    });
    await scrollSettled(page);
    const subject = page.locator(".reader-scroll h1");
    // The text's own box: the heading is as wide as the reader.
    const box = await subject.evaluate((h) => {
      const range = document.createRange();
      range.selectNodeContents(h);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    });
    const middle = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, middle);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, middle, { steps: 5 });
    await page.mouse.up();
    const text = await subject.innerText();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString() ?? ""))
      .toBe(text);
    // The reader kept the focus; the keys still take it on to an email.
    await expect(page.locator(".reader-scroll")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(outlined(page)).toBeFocused();
  });
}

/**
 * A screen reader reads what has keyboard focus, so focus follows the
 * outline onto each email's card (owner, 2026-12-01), named by its sender
 * and date; the outline alone was drawn, never announced.
 */
test("focus follows the outline, onto a card named by its sender", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  await expect(outlined(page)).toBeFocused();
  await expect(outlined(page)).toHaveRole("article");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await expect(cards(page).first()).toBeFocused();
  // Its name, as a screen reader gets it, has the sender its header shows
  // (matched as text: the role lookup computes the accessible name).
  const sender = await cards(page)
    .first()
    .locator("[data-email-header] span.truncate")
    .first()
    .innerText();
  await expect(
    cards(page)
      .first()
      .and(page.getByRole("article", { name: sender })),
  ).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => outlinedIndex(page)).toBe(1);
  await expect(cards(page).nth(1)).toBeFocused();
  // Enter on an open email leaves it open: focus is on the card, not on
  // its header's button, which Enter would press and close.
  const header = cards(page).nth(1).locator("[data-email-header]");
  await page.keyboard.press("ArrowRight");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await expect(cards(page).nth(1)).not.toHaveAttribute("aria-label", /collapsed$/);
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(cards(page).nth(1)).toHaveAttribute("aria-label", /, collapsed$/);
  await expect(cards(page).nth(1)).toBeFocused();
});

test("a click on an email's header puts focus on that email", async ({ page }) => {
  await preview(page);
  await cards(page).first().locator("[data-email-header]").click();
  await expect(cards(page).first()).toBeFocused();
  await expect.poll(() => outlinedIndex(page)).toBe(0);
});

/**
 * Back from the list after Space scrolled the outlined email away: focus
 * goes to an email that shows, as ↑ / ↓ would pick, not to the one out of
 * view (review). The reader stays where Space put it.
 */
test("back from the list, focus goes to an email that shows", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await atFirstEmail(page);
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="listbox"][aria-label="Conversations"]')).toBeFocused();
  // Scrolled from the list, well past the first email (as Space does).
  await page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const first = reader.querySelector<HTMLElement>("section[data-message-id]")!;
    reader.scrollTop +=
      first.getBoundingClientRect().bottom - reader.getBoundingClientRect().top + 40;
  });
  const scrolled = await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop);
  await page.keyboard.press("ArrowRight");
  const focusedShows = () =>
    page.evaluate(() => {
      const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
      const card = document.activeElement;
      if (!(card instanceof HTMLElement) || !card.matches("section[data-message-id]")) return false;
      const box = card.getBoundingClientRect();
      const view = reader.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    });
  await expect.poll(focusedShows).toBe(true);
  expect(await outlinedIndex(page)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    scrolled,
  );
});

/**
 * WebKit lost the smooth scroll ↑ asked for when the page stalled right
 * after it: the first email was outlined, but the reader never moved to it
 * (found in CI). The reader asks again, at once, when its scroll never
 * started.
 */
test("a smooth scroll that never starts is asked for again", async ({ page }) => {
  await lateSmoothScrolls(page);
  await preview(page);
  await page.keyboard.press("ArrowRight");
  await setDropSmoothScrolls(page, true);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await atFirstEmail(page);
  await setDropSmoothScrolls(page, false);
});

/**
 * Not once the keyboard has left the reader: Esc to the list, where Space
 * scrolls the reader (or tries to, at its end), so a lost ↑ scroll asked
 * for again would pull it back (review).
 */
test("a lost smooth scroll isn't asked for again once the keyboard is on the list", async ({
  page,
}) => {
  await lateSmoothScrolls(page);
  await preview(page);
  await page.keyboard.press("ArrowRight");
  await setDropSmoothScrolls(page, true);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  const before = await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop);
  await page.keyboard.press("Escape");
  await expect(page.locator('[role="listbox"][aria-label="Conversations"]')).toBeFocused();
  // Until the aim is let go (scroll anchoring back on), past the time a
  // lost scroll is given (LOST_MS): a scroll asked for again comes before.
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.querySelector<HTMLElement>(".reader-scroll")!.style.overflowAnchor,
        ),
      { timeout: 15_000 },
    )
    .toBe("");
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
  await setDropSmoothScrolls(page, false);
});

/**
 * A sync removes the email that has focus (deleted elsewhere) while the
 * conversation stays open: focus goes back to the conversation, onto an
 * email that's left, rather than falling to the page (review).
 */
test("the focused email removed by a sync hands focus to one that's left", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const focused = outlined(page);
  await expect(focused).toBeFocused();
  const id = Number(await focused.getAttribute("data-message-id"));
  const count = await cards(page).count();
  await page.evaluate(async (gone) => {
    const w = window as unknown as {
      __droppedMessages: number[];
      __invalidateAll: () => Promise<void>;
    };
    w.__droppedMessages = [gone];
    await w.__invalidateAll();
  }, id);
  await expect(cards(page)).toHaveCount(count - 1);
  await expect(page.locator(`section[data-message-id="${id}"]`)).toHaveCount(0);
  await expect(outlined(page)).toBeFocused();
  // The keys still work there.
  const at = await outlinedIndex(page);
  await page.keyboard.press(at > 0 ? "ArrowUp" : "ArrowDown");
  await expect.poll(() => outlinedIndex(page)).not.toBe(at);
});

test("Esc in a reply's text outlines the reply; ↑ / ↓ move from it and Enter goes back in", async ({
  page,
}) => {
  await preview(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const reply = page.getByRole("region", { name: "Reply" });
  const text = reply.getByRole("textbox", { name: "Message" });
  const replyOutlined = page.locator(".reader-scroll[data-outline-reply]");
  await expect(text).toBeFocused();
  await page.keyboard.type("Sounds good");
  await page.keyboard.press("Escape");
  // The reply itself is outlined, not an email, and has the focus.
  await expect(replyOutlined).toHaveCount(1);
  await expect(outlined(page)).toHaveCount(0);
  await expect(reply).toBeFocused();
  expect(await readerOpen(page)).toBe("true");
  await expect(reply).toContainText("Sounds good");
  // ↑ goes to the last email, ↓ back to the reply.
  await page.keyboard.press("ArrowUp");
  await expect(outlined(page)).toHaveCount(1);
  await expect(outlined(page)).toBeFocused();
  await expect(replyOutlined).toHaveCount(0);
  expect(await outlinedIndex(page)).toBe((await cards(page).count()) - 1);
  await page.keyboard.press("ArrowDown");
  await expect(replyOutlined).toHaveCount(1);
  await expect(reply).toBeFocused();
  // Enter puts the cursor back in the text, where the keys type again.
  await page.keyboard.press("Enter");
  await expect(text).toBeFocused();
  await expect(replyOutlined).toHaveCount(0);
  await page.keyboard.type(" then");
  await expect(reply).toContainText("then");
});

/**
 * Enter on the outlined reply goes into its text even when ↓'s scroll down
 * to it hasn't arrived: in CI (#304) ↓ came while ↑'s smooth scroll up was
 * still moving the reader, the reader moved away from ↓'s aim, the aim was
 * dropped, and Enter took the reply, still below the view, for scrolled
 * away and went to the email showing instead. Here the reader is put back
 * up by hand just after ↓, as that last frame of ↑'s scroll did.
 */
for (const key of ["Enter", "ArrowRight"]) {
  test(`${key} on the outlined reply goes into its text before the scroll to it arrives`, async ({
    page,
  }) => {
    await preview(page);
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const reply = page.getByRole("region", { name: "Reply" });
    const text = reply.getByRole("textbox", { name: "Message" });
    const replyOutlined = page.locator(".reader-scroll[data-outline-reply]");
    await expect(text).toBeFocused();
    await page.keyboard.type("Sounds good");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowUp");
    await expect(outlined(page)).toHaveCount(1);
    // ↑'s scroll settles before ↓ (the reader stands still for 10 frames,
    // within 600).
    await page.evaluate(
      () =>
        new Promise<void>((done, fail) => {
          const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
          let last = reader.scrollTop;
          let still = 0;
          let frames = 0;
          const tick = () => {
            still = reader.scrollTop === last ? still + 1 : 0;
            last = reader.scrollTop;
            if (still >= 10) return done();
            if (++frames > 600) return fail(new Error("the reader never stood still"));
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    await page.keyboard.press("ArrowDown");
    await expect(replyOutlined).toHaveCount(1);
    // Moved away from ↓'s aim before it gets there, as the tail of ↑'s
    // scroll did in CI: far enough up that the reply is wholly below the view.
    const below = await page.evaluate(() => {
      const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
      const replyCard = reader.querySelector<HTMLElement>("[data-inline-reply]")!;
      const over = replyCard.getBoundingClientRect().top - reader.getBoundingClientRect().bottom;
      reader.scrollTo({
        top: Math.max(0, reader.scrollTop + Math.min(0, over) - 50),
        behavior: "instant",
      });
      return replyCard.getBoundingClientRect().top - reader.getBoundingClientRect().bottom;
    });
    expect(below).toBeGreaterThan(0);
    await page.keyboard.press(key);
    await expect(text).toBeFocused();
    await expect(replyOutlined).toHaveCount(0);
  });
}

/**
 * Esc from the conversation goes through the app's Esc rules: picked
 * conversations are dropped first, then back to the list, which takes
 * the keyboard (found in review: the conversation swallowed Esc).
 */
test("Esc in the conversation drops picked conversations first, then goes to the list", async ({
  page,
}) => {
  await preview(page);
  // Picks the previewed conversation (picked rows show as selected too, so
  // the first Esc keeping the outline is what shows the picks went first).
  await page.keyboard.press("x");
  await page.keyboard.press("ArrowRight");
  await expect(outlined(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await expect(outlined(page)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(outlined(page)).toHaveCount(0);
  await expect(page.locator('[role="listbox"][aria-label="Conversations"]')).toBeFocused();
  expect(await readerOpen(page)).toBe("true");
});

/** → on a focused splitter resizes; it doesn't move into the conversation (review). */
test("→ on a focused splitter doesn't take the keyboard into the conversation", async ({
  page,
}) => {
  await preview(page);
  await page.getByRole("separator").last().focus();
  await page.keyboard.press("ArrowRight");
  await expect(outlined(page)).toHaveCount(0);
  await expect(page.getByRole("separator").last()).toBeFocused();
});

/**
 * Keys in a menu over the conversation are the menu's, not the
 * conversation's (review: the email's menu and the outline both moved).
 */
test("keys in a menu inside the conversation don't move the outline", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const before = await outlinedIndex(page);
  await page.evaluate(() => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.tabIndex = -1;
    document.querySelector(".reader-scroll > div")!.append(menu);
    menu.focus();
  });
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  expect(await outlinedIndex(page)).toBe(before);
});

/**
 * A stall while ↑ is held (a busy machine, as on a CI runner): the scroll
 * toward the outlined email hasn't moved when the next ↑ comes, though
 * its time has passed. The outline stays on the first email, rather than
 * the email above the view being taken for scrolled away and the outline
 * jumping down to the one showing (docs/ROADMAP.md → Flaky tests).
 */
test("a stall while ↑ is held doesn't send the outline back down", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  // The three short emails sit above the long fourth one, outlined first.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(1);
  const before = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const first = reader.querySelector("section[data-message-id]")!;
    const up = () =>
      reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    // ↑ outlines the first email and starts scrolling to it.
    up();
    // React applies it (a microtask); no frame runs before the next ↑.
    await Promise.resolve();
    const outlinedFirst = first.hasAttribute("data-outlined");
    // Still above the view, so measured from where the reader is, it would
    // count as scrolled away.
    const above = first.getBoundingClientRect().bottom <= reader.getBoundingClientRect().top;
    // The page busy for longer than a smooth scroll's time (HEADING_MS),
    // so the scroll hasn't moved when the next ↑ comes.
    const start = performance.now();
    while (performance.now() - start < 1000);
    up();
    return { outlinedFirst, above };
  });
  expect(before).toEqual({ outlinedFirst: true, above: true });
  await scrollSettled(page);
  expect(await outlinedIndex(page)).toBe(0);
  // Once the scroll has stopped, the aim is let go: anchoring is back on.
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector<HTMLElement>(".reader-scroll")!.style.overflowAnchor,
      ),
    )
    .toBe("");
});

/**
 * The outline scrolled out of view: the next arrow outlines the first
 * email showing and stops there, rather than moving past it at once (review).
 */
test("an arrow after the outline scrolled away outlines the first email showing", async ({
  page,
}) => {
  await lateSmoothScrolls(page);
  await preview(page);
  await page.keyboard.press("ArrowRight");
  // The scroll up to the first email starts late, as it can on a busy CI
  // runner (docs/ROADMAP.md → Flaky tests, 2026-12-02): unless the test
  // waits for the reader to get there, it lands after the scroll by hand
  // below and undoes it, and the first email is the one showing.
  await setScrollDelay(page, 400);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await setScrollDelay(page, 0);
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await atFirstEmail(page);
  expect(await lateScrollsRan(page)).toBeGreaterThan(0);
  // Scrolled down by hand (a wheel), well past the outlined email.
  const showing = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const emails = [...reader.querySelectorAll("section[data-message-id]")];
    // Into the middle of the tallest email, which fills the reader (the
    // reader stayed put on the next arrow only for an email that fit).
    const tall = emails.reduce((a, b) =>
      b.getBoundingClientRect().height > a.getBoundingClientRect().height ? b : a,
    );
    reader.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true }));
    reader.scrollTop += tall.getBoundingClientRect().top - reader.getBoundingClientRect().top + 300;
    // Past where the last arrow's scroll was heading, and its window.
    await new Promise((done) => setTimeout(done, 800));
    const top = reader.getBoundingClientRect().top;
    return emails.findIndex((c) => c.getBoundingClientRect().bottom > top);
  });
  const scrolled = await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => outlinedIndex(page)).toBe(showing);
  // Focus goes with it, so a screen reader names the email picked.
  await expect(cards(page).nth(showing)).toBeFocused();
  // It's showing already, so the reader stays where it was scrolled to.
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    scrolled,
  );
});

/**
 * A click inside an email's text outlines that email, not the one outlined
 * before (review). The frame hands focus back to the email's holder
 * (`MessageFrame`); headless WebKit doesn't move focus into the frame on a
 * click, so the test does what the frame's hand-back does.
 */
test("a click inside an email's text outlines that email", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const open = await page.evaluate(() =>
    [...document.querySelectorAll(".reader-scroll section[data-message-id]")].flatMap((c, i) =>
      c.querySelector('iframe[title="Message content"]') ? [i] : [],
    ),
  );
  expect(open.length).toBeGreaterThan(0);
  const target = open[open.length - 1]!;
  // Outline another email first.
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).not.toBe(target);
  await cards(page)
    .nth(target)
    .evaluate((card) => {
      const frame = card.querySelector('iframe[title="Message content"]')!;
      frame.closest<HTMLElement>('[tabindex="-1"]')!.focus({ preventScroll: true });
    });
  await expect.poll(() => outlinedIndex(page)).toBe(target);
});

/**
 * Back into the reply's text from its outline, the cursor is where it was:
 * typing lands in the middle, not at the start or end (review).
 */
test("Enter back into the reply keeps the cursor where it was", async ({ page }) => {
  await preview(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const reply = page.getByRole("region", { name: "Reply" });
  const text = reply.getByRole("textbox", { name: "Message" });
  await expect(text).toBeFocused();
  await page.keyboard.type("See you Friday");
  // The cursor after "See you".
  for (let i = 0; i < " Friday".length; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader-scroll[data-outline-reply]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(text).toBeFocused();
  await page.keyboard.type(" on");
  await expect(text).toContainText("See you on Friday");
});

/**
 * Focus on an email's header (Tab, or a click), then ↓: the outline moves
 * on and so does the keyboard, so Enter opens the outlined email, not the
 * header left behind (review).
 */
test("Enter after ↓ from a focused header opens the outlined email", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  const header = (i: number) => cards(page).nth(i).locator("[data-email-header]");
  await expect(header(0)).toHaveAttribute("aria-expanded", "false");
  await expect(header(1)).toHaveAttribute("aria-expanded", "false");
  await header(0).focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => outlinedIndex(page)).toBe(1);
  await page.keyboard.press("Enter");
  await expect(header(1)).toHaveAttribute("aria-expanded", "true");
  await expect(header(0)).toHaveAttribute("aria-expanded", "false");
});

/**
 * An arrow's smooth scroll still on its way when the layout moves the
 * reader (an email above growing, which the browser makes up for by
 * moving the reader down): the next arrow goes on from where the reader
 * is, not from where the last one was heading (found in CI, where the
 * scroll was slower to arrive: ↓ jumped back up).
 */
test("an arrow after the layout moved the reader goes on from where it is", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await page.keyboard.press("ArrowRight");
  await expect(cards(page).first().locator("[data-email-header]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const result = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    // The first email made long, and the reader part way down it.
    const tall = document.createElement("div");
    tall.style.height = "3000px";
    reader.querySelector("section[data-message-id]")!.append(tall);
    reader.scrollTo({ top: 1500, behavior: "instant" });
    await frame();
    // ↑ starts a smooth scroll up through it; before it arrives, the
    // reader is moved well down, as the layout would.
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await frame();
    reader.scrollTo({ top: 3000, behavior: "instant" });
    // A few frames for WebKit to settle ↑'s smooth scroll, which hadn't
    // started yet when the reader was moved; ↑'s aim is still held (it
    // lasts HEADING_MS and until the reader stands still). Pressed in the
    // same frame, ↓'s smooth scroll was sometimes dropped by WebKit when
    // the page then stalled, and the reader stayed where the layout put it
    // (CI, 2026-11-28: docs/ROADMAP.md → Flaky tests).
    for (let n = 0; n < 3; n++) await frame();
    const moved = reader.scrollTop;
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    // The page stalls a moment, as a busy runner's did, before ↓'s smooth
    // scroll can start.
    setTimeout(() => {
      const end = performance.now() + 800;
      while (performance.now() < end);
    }, 0);
    // Until ↓'s scroll has moved the reader and stopped, counted in frames
    // (at most 300): on a busy runner the page stalled through a set
    // 600 ms, the scroll hadn't started, and the reader was read where the
    // layout put it (CI, 2026-11-28: docs/ROADMAP.md → Flaky tests).
    let last = reader.scrollTop;
    let still = 0;
    for (let n = 0; n < 300 && !(reader.scrollTop !== moved && still >= 10); n++) {
      await frame();
      still = reader.scrollTop === last ? still + 1 : 0;
      last = reader.scrollTop;
    }
    return { moved, after: reader.scrollTop };
  });
  // On down from where the layout put it, not back up from the old aim.
  expect(result.after).toBeGreaterThan(result.moved);
});

/**
 * An arrow's smooth scroll still on its way when the reply being written
 * takes the reader over (it starts sticking to the bottom) and leaves it
 * part way toward where the arrow was heading: the next arrow goes on from
 * where the reader is. Moving toward the aim, that scroll looked like the
 * arrow's own (review).
 */
test("an arrow after the reply took the reader over goes on from where it is", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await page.keyboard.press("ArrowRight");
  await expect(cards(page).first().locator("[data-email-header]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  // The first email made long, and the reader part way down it.
  const view = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const tall = document.createElement("div");
    tall.style.height = "3000px";
    reader.querySelector("section[data-message-id]")!.append(tall);
    reader.scrollTo({ top: 1500, behavior: "instant" });
    await new Promise((done) => requestAnimationFrame(done));
    return reader.clientHeight;
  });
  const step = readerLineStep(view);
  const moved = await page.evaluate(
    ({ followEvent, by }) => {
      const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
      const key = (k: string) =>
        reader.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
      // ↑ heads a step up; before it gets far, the reply takes the reader
      // over and leaves it half way there.
      key("ArrowUp");
      reader.dispatchEvent(new Event(followEvent));
      reader.scrollTo({ top: 1500 - by / 2, behavior: "instant" });
      const left = reader.scrollTop;
      key("ArrowDown");
      return left;
    },
    { followEvent: REPLY_FOLLOW_EVENT, by: step },
  );
  // A step down from where the reply left it. From the old aim, ↓ would
  // have gone back to 1500 and never got this far.
  await expect
    .poll(() => page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop))
    .toBeGreaterThan(moved + step * 0.75);
});

/**
 * The keyboard back in the conversation from the list, where Space and
 * n / p scroll the reader from outside: the last arrow's aim is let go,
 * so the next arrow goes on from where the reader is (review).
 */
test("the keyboard back from the list lets go of the arrow's aim", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const result = await page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const list = document.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Conversations"]',
    )!;
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    const aiming = reader.style.overflowAnchor;
    // To the list and back, within the aim's own time (HEADING_MS).
    list.focus({ preventScroll: true });
    reader.focus({ preventScroll: true });
    return { aiming, after: reader.style.overflowAnchor };
  });
  expect(result).toEqual({ aiming: "none", after: "" });
});

/**
 * Another conversation opened while an arrow's scroll is on its way: the
 * reader it was in goes, and lets go of the aim at once (review).
 */
test("another conversation opened mid-scroll lets go of the arrow's aim", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const result = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    const aiming = reader.style.overflowAnchor;
    // j: the next conversation; this reader goes once it has loaded.
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    // Meanwhile the reader moves a pixel every frame, so the aim can't run
    // out on its own (that needs the reader standing still): only the
    // unmount can let it go, however long the switch takes.
    for (let i = 0; i < 600 && reader.isConnected; i++) {
      reader.scrollTop += i % 2 ? -1 : 1;
      await frame();
    }
    return {
      aiming,
      gone: !reader.isConnected,
      after: reader.style.overflowAnchor,
    };
  });
  expect(result).toEqual({ aiming: "none", gone: true, after: "" });
});

/**
 * An arrow's scroll that stopped short (cut off, or a stall): its aim
 * doesn't run out at the first frame after its time (HEADING_MS), only once
 * the reader has stood still for some frames, as a smooth scroll can stand
 * still before it starts (review).
 */
test("a stopped arrow scroll keeps its aim until the reader has stood still", async ({ page }) => {
  await preview(page);
  await page.keyboard.press("ArrowRight");
  const frames = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    // Cut short where it is, then past its time with no frame run.
    reader.scrollTo({ top: reader.scrollTop, behavior: "instant" });
    const start = performance.now();
    while (performance.now() - start < 700);
    let n = 0;
    while (reader.style.overflowAnchor === "none" && n < 300) {
      await frame();
      n++;
    }
    return { n, released: reader.style.overflowAnchor === "" };
  });
  expect(frames.released).toBe(true);
  // Not at the first frame past the deadline: about STILL_FRAMES (30) of them.
  expect(frames.n).toBeGreaterThanOrEqual(20);
});

/**
 * Esc in the reply, then Enter back into it: the reply still sticks to the
 * bottom as it's typed in (#226). The key on the outlined reply let it go,
 * as a key on an email above does, and it stopped sticking.
 */
test("back into the reply by keys, it still sticks to the bottom as it grows", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const text = page
    .getByRole("region", { name: "Reply" })
    .getByRole("textbox", { name: "Message" });
  await expect(text).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".reader-scroll[data-outline-reply]")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(text).toBeFocused();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(`Line ${i + 1}`);
  }
  await page.waitForTimeout(500);
  const fromEnd = await page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
  });
  expect(fromEnd).toBeLessThanOrEqual(2);
});

/**
 * The conversation with the keyboard at its first email, every email made
 * long. The scroll up to the first email starts a second late, as it can
 * on a busy runner, so this waits for the reader to get there, not only to
 * stand still: `n` pressed short of the top went to the second email
 * instead, the first, still outlined, was out of view, and the next ↓ only
 * outlined the email showing (CI, 2026-11-30: docs/ROADMAP.md → Flaky
 * tests).
 */
async function longEmailsFromTheTop(page: Page) {
  await lateSmoothScrolls(page);
  await preview(page);
  await page.keyboard.press("ArrowRight");
  await setScrollDelay(page, 1000);
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
  await setScrollDelay(page, 0);
  await expect.poll(() => outlinedIndex(page)).toBe(0);
  await atFirstEmail(page);
  expect(await lateScrollsRan(page)).toBeGreaterThan(0);
  // The first email open, its text in, before the test presses `n`. Left
  // closed, `n` opened it, and its text arrived while the next key's
  // smooth scroll was moving: WebKit stopped the scroll where it was, short
  // of where the test looks for it (CI, 2026-12-09: docs/ROADMAP.md →
  // Flaky tests).
  const first = cards(page).first().locator("[data-email-header]");
  if ((await first.getAttribute("aria-expanded")) === "false")
    await page.keyboard.press("ArrowRight");
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await openTextShown(page);
  await atFirstEmail(page);
  // Every email long, so the reader has room to scroll down from any.
  await page.evaluate(() => {
    for (const card of document.querySelectorAll(".reader-scroll section[data-message-id]")) {
      const tall = document.createElement("div");
      tall.style.height = "2000px";
      card.append(tall);
    }
  });
}

/**
 * ↓ pressed while `n` still holds the email it moved to at the top
 * (`stepEmail`, 350 ms): the hold set the reader's position every frame,
 * which pulled the arrow's smooth scroll back, while the arrow's aim
 * stayed set (backlog, found in review). The arrow's scroll ends the hold.
 * From the top, `n` goes to the outlined first email, so ↓ reads on down
 * it. (Had the outline scrolled out of view, the first ↓ would only
 * outline the email showing, as after Space: `an arrow after the outline
 * scrolled away outlines the first email showing`.)
 */
test("an arrow straight after n scrolls from where n put the reader", async ({ page }) => {
  await longEmailsFromTheTop(page);
  const result = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const key = (k: string) =>
      reader.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    key("n");
    await frame();
    const held = reader.scrollTop;
    key("ArrowDown");
    // Until the arrow's scroll has moved the reader and stopped, counted in
    // frames (at most 300): on a busy runner the scroll hadn't started
    // after a set 900 ms (CI, 2026-11-28: docs/ROADMAP.md → Flaky tests).
    // Had the hold pulled the scroll back, the reader would stay where n
    // put it, so this still fails then.
    let last = reader.scrollTop;
    let still = 0;
    for (let n = 0; n < 300 && !(reader.scrollTop !== held && still >= 10); n++) {
      await frame();
      still = reader.scrollTop === last ? still + 1 : 0;
      last = reader.scrollTop;
    }
    return { held, after: reader.scrollTop, view: reader.clientHeight };
  });
  // One step down from where n put the reader.
  expect(result.after - result.held).toBeCloseTo(readerLineStep(result.view), -1);
});

/**
 * Other ways of scrolling during `n`'s hold take the reader over too
 * (review). Real keys, since a dispatched key doesn't scroll anything.
 */
for (const key of ["End", "PageDown", "Space"] as const) {
  test(`${key} straight after n scrolls the reader`, async ({ page }) => {
    await longEmailsFromTheTop(page);
    await page.keyboard.press("n");
    const held = await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop);
    await page.keyboard.press(key);
    // Waits for the reader to move, rather than a set time: on a busy
    // runner the page stalled for about a second, the key was taken only
    // as the stall ended, and the position read a moment later was still
    // where n put it (CI, 2026-11-28: docs/ROADMAP.md → Flaky tests). The
    // hold, had it pulled the key's scroll back, would leave the reader
    // there for good, so this still fails then.
    await expect
      .poll(() => page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop))
      .toBeGreaterThan(held + 100);
  });
}

/**
 * The wheel during `n`'s hold: the reader's wheel handler lets go of it,
 * so the wheel's scroll isn't pulled back. A dispatched wheel event runs
 * the handler but scrolls nothing, so the test scrolls the reader itself
 * after it, as the wheel would. (A real wheel over an email's header
 * sometimes scrolled nothing in WebKit here, hold or not. Over an email's
 * text, a frame without scripts, the wheel never reaches the app, so it
 * can't end the hold: a known limit.)
 */
test("the wheel straight after n scrolls the reader", async ({ page }) => {
  await longEmailsFromTheTop(page);
  const result = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await frame();
    const held = reader.scrollTop;
    reader.dispatchEvent(new WheelEvent("wheel", { deltaY: 400, bubbles: true }));
    reader.scrollTo({ top: held + 400, behavior: "instant" });
    // Past the hold (350 ms).
    await new Promise((done) => setTimeout(done, 500));
    return { held, after: reader.scrollTop };
  });
  expect(result.after).toBeGreaterThan(result.held + 300);
});
