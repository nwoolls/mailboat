import { expect, type Page, test } from "@playwright/test";
import { openTextShown } from "./reader";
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
 * The landing's time running out as the last email finishes loading,
 * before the page reports that it grew: the landing saw nothing loading
 * and stopped, so the reader stayed at the top. A stall that puts both in
 * one moment is the likely cause of a failure in CI (2026-12-30:
 * docs/ROADMAP.md → Flaky tests). The test plays it: the reader's growth
 * is reported only once the last loading mark has gone and the landing's
 * timer (`LANDING_SETTLE_MS`, 1.5 s) has run, which the test does itself.
 */
test("the landing's time running out as the last email loads doesn't stop it", async ({ page }) => {
  await page.addInitScript(() => {
    const SETTLE_MS = 1500;
    const w = window as unknown as { __ranOut: number };
    w.__ranOut = 0;
    const waiting = new Map<number, () => void>();
    const set = window.setTimeout.bind(window);
    const clear = window.clearTimeout.bind(window);
    // Until the test has run it, the landing's timer (`done` in
    // `useLandOn`; others wait as long) never runs by itself: on a slow run
    // it could, with an email still loading, and the test would pass
    // without the fix.
    window.setTimeout = ((run: () => void, ms?: number, ...args: unknown[]) => {
      const landing = ms === SETTLE_MS && run.name === "done";
      if (!landing || w.__ranOut > 0) return set(run, ms, ...args);
      const id = set(() => {}, 0);
      waiting.set(id, run);
      return id;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined) waiting.delete(id);
      clear(id);
    }) as typeof window.clearTimeout;
    const held = new Map<ResizeObserver, () => void>();
    window.ResizeObserver = class extends ResizeObserver {
      constructor(report: ResizeObserverCallback) {
        super((entries, observer) => {
          const reader = entries.some((e) => e.target.parentElement?.matches(".reader-scroll"));
          if (reader && w.__ranOut === 0) held.set(observer, () => report(entries, observer));
          else report(entries, observer);
        });
      }
      // As in the browser: once it's disconnected, nothing is reported.
      disconnect() {
        held.delete(this);
        super.disconnect();
      }
    };
    let loading = false;
    new MutationObserver(() => {
      const now = document.querySelector(".reader-scroll [data-email-loading]") !== null;
      if (loading && !now && document.querySelector(".reader-scroll iframe")) {
        const due = [...waiting.values()];
        waiting.clear();
        w.__ranOut += due.length;
        for (const run of due) run();
        if (w.__ranOut > 0) {
          for (const report of held.values()) report();
          held.clear();
        }
      }
      loading = now;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&openDelay=300");
  await page.getByRole("option").first().click();
  const card = page.locator('.reader-scroll section[data-message-id="13"]');
  await expect(card).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ranOut: number }).__ranOut))
    .toBe(1);
  await openTextShown(page);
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
