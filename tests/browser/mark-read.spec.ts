import { expect, type Locator, type Page, test } from "@playwright/test";
import { MARK_READ_DELAY_MS } from "../../src/features/mailbox/model/viewingPrefs";
import { advance, holdTime } from "./time";

/**
 * Settings → Viewing → Mark as read: opening a conversation marks it read
 * once, `u` keeps it unread for that visit, and the next visit marks it read
 * again. Closing the reader keeps the conversation drawn while it slides
 * away, so the visit is counted, not the drawing. Without StrictMode
 * (`&strict=0`), so each mark is sent once, as in a release build.
 */

const URL = "/tests/browser/harness.html?mode=shell&rows=1&strict=0";

const reads = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
      c.startsWith("threads_set_read:"),
    ),
  );
const reader = (page: Page) => page.locator(".panel-slide-content.from-right");

/** The list's unread rows, by position. */
async function unreadRows(page: Page) {
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const at = await rows.evaluateAll((els) =>
    els.flatMap((el, i) => (el.querySelector(".font-semibold") ? [i] : [])),
  );
  return at.map((i) => rows.nth(i));
}

/**
 * `u` once the row shows its conversation as read, and the window has taken
 * that in (its effects run after the frame). `u` goes by what the row says,
 * and the row is drawn a moment after the mark is sent: pressed in between,
 * it marks the conversation read again (CI, 2026-12-14, 12-30 and 12-31).
 */
async function keepUnread(page: Page, row: Locator) {
  await expect(row).not.toHaveAttribute("aria-label", /^unread/);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await page.keyboard.press("u");
}

/** Esc hides the reader; the conversation stays drawn while it slides away. */
async function hide(page: Page) {
  await page.keyboard.press("Escape");
  await expect(reader(page)).toHaveAttribute("data-open", "false");
}

test("reopening a conversation left unread with u marks it read again", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(URL);
  const row = (await unreadRows(page))[0]!;
  const id = await row.getAttribute("data-thread-id");
  await row.click();
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${id}:true`]);

  // u keeps it unread; the visit doesn't mark it read again.
  await keepUnread(page, row);
  await expect
    .poll(() => reads(page))
    .toEqual([`threads_set_read:${id}:true`, `threads_set_read:${id}:false`]);

  // Opening the same conversation again is a new visit.
  await hide(page);
  await row.click();
  await expect
    .poll(() => reads(page))
    .toEqual([
      `threads_set_read:${id}:true`,
      `threads_set_read:${id}:false`,
      `threads_set_read:${id}:true`,
    ]);

  // Without u, a later visit sends nothing more: it's read already.
  await hide(page);
  await row.click();
  await expect(reader(page)).toHaveAttribute("data-open", "true");
  // A mark would have gone out by now: it's sent as the reader is drawn.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await reads(page)).toHaveLength(3);
});

test("reopened while the next conversation loads, the last one shown isn't marked read", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(URL);
  const [first, second] = await unreadRows(page);
  const a = await first!.getAttribute("data-thread-id");
  const b = await second!.getAttribute("data-thread-id");
  await first!.click();
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${a}:true`]);
  await keepUnread(page, first!);
  await expect
    .poll(() => reads(page))
    .toEqual([`threads_set_read:${a}:true`, `threads_set_read:${a}:false`]);

  // The next conversation is on its way: the last one stays up, dimmed,
  // while the reader is hidden and shown again.
  await page.evaluate(() => {
    (window as unknown as { __holdThreads: boolean }).__holdThreads = true;
  });
  await second!.click();
  await expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as { __releaseThreads?: () => void }).__releaseThreads,
      ),
    )
    .toBe("function");
  await hide(page);
  await second!.click();
  await expect(reader(page)).toHaveAttribute("data-open", "true");
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await reads(page)).toEqual([`threads_set_read:${a}:true`, `threads_set_read:${a}:false`]);

  // Once it's in, the one opened is marked read, and only it.
  await page.evaluate(() =>
    (window as unknown as { __releaseThreads: () => void }).__releaseThreads(),
  );
  await expect
    .poll(() => reads(page))
    .toEqual([
      `threads_set_read:${a}:true`,
      `threads_set_read:${a}:false`,
      `threads_set_read:${b}:true`,
    ]);
});

test("after a few seconds: hiding the reader first leaves it unread, and reopening waits again", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "delay" })),
  );
  // The page's clock, not its animations: nothing here measures motion.
  await page.clock.install();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(URL);
  const row = (await unreadRows(page))[0]!;
  const id = await row.getAttribute("data-thread-id");
  await holdTime(page);
  await row.dispatchEvent("click");
  await advance(page, MARK_READ_DELAY_MS / 2);
  await page.keyboard.press("Escape");
  await expect(reader(page)).toHaveAttribute("data-open", "false");
  // Well past the delay with the reader hidden: still unread.
  await advance(page, MARK_READ_DELAY_MS);
  expect(await reads(page)).toEqual([]);

  // Shown again, it waits the whole delay again before marking it read.
  await row.dispatchEvent("click");
  await expect(reader(page)).toHaveAttribute("data-open", "true");
  await advance(page, MARK_READ_DELAY_MS - 500);
  expect(await reads(page)).toEqual([]);
  await advance(page, 1000);
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${id}:true`]);
});

/** Holds the next conversation asked for until `releaseThread`. */
async function holdThread(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __holdThreads: boolean }).__holdThreads = true;
  });
}
const threadHeld = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => typeof (window as unknown as { __releaseThreads?: () => void }).__releaseThreads,
      ),
    )
    .toBe("function");
const releaseThread = (page: Page) =>
  page.evaluate(() => (window as unknown as { __releaseThreads: () => void }).__releaseThreads());

test("back to a conversation left unread with u before the next one loaded marks it read again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(URL);
  const [first, second] = await unreadRows(page);
  const a = await first!.getAttribute("data-thread-id");
  await first!.click();
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${a}:true`]);
  await keepUnread(page, first!);
  await expect
    .poll(() => reads(page))
    .toEqual([`threads_set_read:${a}:true`, `threads_set_read:${a}:false`]);

  // The next one is on its way, A still up, dimmed; opening A again is a
  // new visit, though A never left the screen.
  await holdThread(page);
  await second!.click();
  await threadHeld(page);
  await first!.click();
  await expect
    .poll(() => reads(page))
    .toEqual([
      `threads_set_read:${a}:true`,
      `threads_set_read:${a}:false`,
      `threads_set_read:${a}:true`,
    ]);
  await releaseThread(page);
});

test("after a few seconds: the wait for a conversation hidden early doesn't run while the next one loads", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "delay" })),
  );
  await page.clock.install();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(URL);
  const [first, second] = await unreadRows(page);
  const b = await second!.getAttribute("data-thread-id");
  await holdTime(page);
  await first!.dispatchEvent("click");
  await advance(page, MARK_READ_DELAY_MS / 2);
  await page.keyboard.press("Escape");
  await expect(reader(page)).toHaveAttribute("data-open", "false");

  // B is held well past the delay, A up, dimmed, meanwhile: A stays unread.
  await holdThread(page);
  await second!.dispatchEvent("click");
  await threadHeld(page);
  await expect(reader(page)).toHaveAttribute("data-open", "true");
  await expect(page.locator(".reader-scroll")).toHaveClass(/opacity-50/);
  await advance(page, MARK_READ_DELAY_MS * 2);
  expect(await reads(page)).toEqual([]);

  // Once B is in (no longer dimmed), only B is marked read, after its own
  // wait.
  await releaseThread(page);
  // The answer reaches the page on a timer (TanStack Query's), so the held
  // clock moves on a little for it.
  await advance(page, 50);
  await expect(page.locator(".reader-scroll")).not.toHaveClass(/opacity-50/);
  await advance(page, MARK_READ_DELAY_MS - 500);
  expect(await reads(page)).toEqual([]);
  await advance(page, 1000);
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${b}:true`]);
});

test("a reaction to an email in the open conversation marks it read again, once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`${URL}&syncEvents`);
  const row = (await unreadRows(page))[0]!;
  const id = await row.getAttribute("data-thread-id");
  await row.click();
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${id}:true`]);
  await keepUnread(page, row);
  await expect.poll(() => reads(page)).toHaveLength(2);

  // An unread reaction comes in, already known as one, so it's never listed
  // as an email of its own.
  const cards = page.locator("section[data-message-id]");
  const count = await cards.count();
  const show = (reaction: boolean) =>
    page.evaluate(async (known) => {
      const w = window as unknown as {
        __newReply: boolean;
        __reactions: Record<number, unknown>;
        __mailMoved: () => Promise<void>;
      };
      const email = document.querySelector<HTMLElement>("section[data-message-id]")!;
      const on = Number(email.dataset.messageId);
      w.__newReply = true;
      w.__reactions = known ? { 99_001: { emoji: "👍", on } } : {};
      await w.__mailMoved();
    }, reaction);
  await show(true);
  const reactions = page.getByRole("list", { name: "Reactions" });
  await expect(reactions).toBeVisible();
  await expect(cards).toHaveCount(count);
  await expect.poll(() => reads(page)).toHaveLength(3);
  expect((await reads(page))[2]).toBe(`threads_set_read:${id}:true`);

  // Kept unread again: the same reaction changing between an email and an
  // emoji (its text read later) isn't a new arrival.
  await keepUnread(page, row);
  await expect.poll(() => reads(page)).toHaveLength(4);
  await show(false);
  await expect(cards).toHaveCount(count + 1);
  await show(true);
  await expect(cards).toHaveCount(count);
  await expect(reactions).toBeVisible();
  expect(await reads(page)).toHaveLength(4);
});
