import { expect, type Page, test } from "@playwright/test";
import { advance, holdTime } from "./time";

/**
 * Opening a conversation lands on its first unread email (owner request,
 * 2026-10-22): read ones collapsed above, the first unread one's card at
 * the top of the reader, even though the expanded emails are measured
 * (and grow) after it opens.
 */
test("a conversation opens scrolled to its first unread email", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator('section[data-message-id="13"]');
  await expect(card).toBeVisible();
  await page.waitForTimeout(1200);
  const offset = await card.evaluate(
    (el) =>
      el.getBoundingClientRect().top - el.closest(".reader-scroll")!.getBoundingClientRect().top,
  );
  expect(Math.abs(offset)).toBeLessThanOrEqual(1);
});

/**
 * The emails' text arriving later than the landing's 1.5 s
 * (`LANDING_SETTLE_MS`), as on a busy runner: before the text, the whole
 * conversation fits, so there's nothing to scroll yet. The landing counted
 * its time from opening and had stopped by then, so the reader stayed at
 * the top (CI, 2026-12-02: docs/ROADMAP.md → Flaky tests). It now counts
 * from the last time the emails grew. 2 s is a timer, so it's never
 * sooner than the landing's time.
 */
test("a conversation whose text arrives late still lands on its first unread", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&openDelay=2000");
  await page.getByRole("option").first().click();
  // The first unread email (13), and its text not there yet.
  const card = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(card).toBeVisible();
  const loading = page.getByRole("status", { name: "Loading message" });
  await expect(loading.first()).toBeVisible();
  await expect(loading).toHaveCount(0);
  await expect.poll(() => readerOffset(card)).toBeLessThanOrEqual(1);
  expect(await readerOffset(card)).toBeGreaterThanOrEqual(-1);
});

/**
 * The emails' text in, but their frames measured later than the landing's
 * 1.5 s, as on a busy runner: until a frame has measured its email it
 * holds a short place, so the whole conversation fits and there's nothing
 * to scroll. The landing waited only for the text, and had stopped by the
 * time the frames grew, so the reader stayed at the top (CI, 2026-12-07:
 * docs/ROADMAP.md → Flaky tests). Each frame's `load` is held until the
 * test releases it, after moving the page's clock on past two of the
 * landing's settle times (a load seen just after the first check buys it
 * one more), so the landing would have stopped without the fix.
 */
test("a conversation whose emails are measured late still lands on its first unread", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const held: HTMLIFrameElement[] = [];
    let released = false;
    const again = new WeakSet<Event>();
    const replay = (frame: HTMLIFrameElement) => {
      const e = new Event("load");
      again.add(e);
      frame.dispatchEvent(e);
    };
    document.addEventListener(
      "load",
      (e) => {
        const frame = e.target;
        if (!(frame instanceof HTMLIFrameElement) || again.has(e) || released) return;
        e.stopImmediatePropagation();
        held.push(frame);
      },
      true,
    );
    (window as unknown as { __releaseFrameLoads: () => void }).__releaseFrameLoads = () => {
      released = true;
      for (const frame of held.splice(0)) replay(frame);
    };
  });
  await page.clock.install();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.getByRole("option").first().click();
  const card = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(card).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  const frames = page.locator('.reader-scroll iframe[title="Message content"]');
  await expect(frames.first()).toBeAttached();
  // Past two settle times (`LANDING_SETTLE_MS`, 1.5 s), with the frames
  // still short. `holdTime` stops the clock a second ahead: it stopped
  // 100 ms ahead here, and on a busy runner the page's clock had passed
  // that by the time the pause reached it (docs/ROADMAP.md → Flaky tests).
  await holdTime(page);
  await advance(page, 3500);
  await page.clock.resume();
  await page.evaluate(() =>
    (window as unknown as { __releaseFrameLoads: () => void }).__releaseFrameLoads(),
  );
  // Every frame measured and shown, so the conversation is its full height.
  await expect
    .poll(() => frames.evaluateAll((all) => all.every((f) => getComputedStyle(f).opacity === "1")))
    .toBe(true);
  await expect.poll(async () => Math.abs(await readerOffset(card))).toBeLessThanOrEqual(1);
});

/**
 * The wheel over an email's text goes to its frame, which runs no scripts,
 * so the app sees only the reader scrolling (review, 2026-12-02). A scroll
 * it didn't make, with the pointer over an email and nothing resized, ends
 * the landing: the emails growing after it no longer pull the reader back.
 * The test scrolls the reader itself, as such a wheel does, while the
 * landing still holds (the card grown just before restarts its time), then
 * grows the emails again.
 */
test("a scroll over an email ends the landing", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator('section[data-message-id="13"]');
  await expect(card).toBeVisible();
  const email = card.locator('iframe[title="Message content"]');
  await expect(email).toBeVisible();
  await email.hover();
  expect(await afterScrolling(card, 100)).toBeGreaterThan(50);
});

/**
 * Anything else that moves the reader while the landing holds lands it
 * again. In CI an email briefly got smaller, the reader was pulled to the
 * top, and the emails were back to their height before the scroll was
 * told, so the landing took it for a hand and stopped there
 * (docs/ROADMAP.md → Flaky tests, 2026-12-03). The pointer stays off the
 * reader, as after a click on the list.
 */
test("a scroll to the top with the pointer elsewhere lands again", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=unread");
  const card = page.locator('section[data-message-id="13"]');
  await expect(card).toBeVisible();
  await page.mouse.move(1, 1);
  expect(Math.abs(await afterScrolling(card, Number.MAX_SAFE_INTEGER))).toBeLessThanOrEqual(1);
});

/**
 * Grows the first email (restarting the landing's time), scrolls the
 * reader up by `by` itself, grows it again, and returns where the card
 * then sits below the reader's top.
 */
const afterScrolling = (card: import("@playwright/test").Locator, by: number) =>
  card.evaluate(async (el, up) => {
    const reader = el.closest<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const grow = () => {
      const tall = document.createElement("div");
      tall.style.height = "40px";
      reader.querySelector("section[data-message-id]")!.append(tall);
    };
    grow();
    await frame();
    await frame();
    reader.scrollTop = Math.max(0, reader.scrollTop - up);
    await frame();
    await frame();
    grow();
    await frame();
    await frame();
    return el.getBoundingClientRect().top - reader.getBoundingClientRect().top;
  }, by);

const readerOffset = (card: import("@playwright/test").Locator) =>
  card.evaluate(
    (el) =>
      el.getBoundingClientRect().top - el.closest(".reader-scroll")!.getBoundingClientRect().top,
  );

/** Which emails are reactions, told as the app is when their text is read. */
const react = (page: Page, reactions: Record<number, { emoji: string; on: number }>) =>
  page.evaluate(async (known) => {
    const w = window as unknown as {
      __reactions: typeof known;
      __mailMoved: () => Promise<void>;
    };
    w.__reactions = known;
    await w.__mailMoved();
  }, reactions);

test("a conversation whose first unread email is a reaction lands on the email it's on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&syncEvents");
  await expect(page.getByRole("option").first()).toBeVisible();
  await react(page, { 13: { emoji: "👍", on: 12 } });
  await page.getByRole("option").first().click();
  const card = page.locator('.reader-scroll section[data-message-id="12"]');
  await expect(card.getByRole("list", { name: "Reactions" })).toBeVisible();
  await expect.poll(() => readerOffset(card).then(Math.abs)).toBeLessThanOrEqual(1);
});

test("landed on an email that proves to be a reaction, the reader moves to the one it's on", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&syncEvents");
  await page.getByRole("option").first().click();
  const landed = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(landed).toBeVisible();
  await expect.poll(() => readerOffset(landed).then(Math.abs)).toBeLessThanOrEqual(1);
  await react(page, { 13: { emoji: "👍", on: 12 } });
  await expect(landed).toHaveCount(0);
  const card = page.locator('.reader-scroll section[data-message-id="12"]');
  await expect.poll(() => readerOffset(card).then(Math.abs)).toBeLessThanOrEqual(1);
});

test("a reaction found after a scroll by hand leaves the reader where it is", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 500 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&syncEvents");
  await page.getByRole("option").first().click();
  const landed = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(landed).toBeVisible();
  await expect.poll(() => readerOffset(landed).then(Math.abs)).toBeLessThanOrEqual(1);
  await page.evaluate(() => {
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    document.querySelector(".reader-scroll")!.scrollTo({ top: 0, behavior: "instant" });
  });
  await react(page, { 13: { emoji: "👍", on: 12 } });
  await expect(landed).toHaveCount(0);
  expect(await page.locator(".reader-scroll").evaluate((e) => e.scrollTop)).toBe(0);
});
