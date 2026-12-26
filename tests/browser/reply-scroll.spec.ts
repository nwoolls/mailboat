import { expect, type Page, test } from "@playwright/test";

/**
 * Reply with AI (owner reports, 2026-10-22 and 10-24): the reader stopped
 * partway down the last email, or showed only the AI chat with the reply
 * below it. The reply, down to its Send button, should end up in view,
 * and all of it when it fits. Since 2026-11-23 the reply sticks to the
 * bottom of the reader until the person scrolls up (owner). Since
 * 2026-12-08 a reply that doesn't fit with the assistant open shows its
 * top, where the assistant is, instead; Send is pinned to the bottom, or
 * in a reader under 24rem a scroll away (owner; the tests at the end).
 */
async function replyInView(page: Page) {
  return page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
    const reply = document.querySelector('section[aria-label="Reply"]')!.getBoundingClientRect();
    return {
      top: reply.top - reader.top,
      bottom: reader.bottom - reply.bottom,
      fits: reply.height <= reader.height,
    };
  });
}

/**
 * Waits until the conversation has finished laying out (its height the same
 * for half a second), as it has long before a person clicks Reply. On a slow
 * machine (CI) the email above was still being measured after the click,
 * and the reply was sometimes left out of view. Clicking while it is still
 * loading is a separate case, with tests of its own below ("while the
 * conversation is still laying out").
 */
async function contentSettled(page: Page, selector = ".reader-scroll > *") {
  await page.evaluate(async (which) => {
    const content = document.querySelector(which)!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    let height = content.getBoundingClientRect().height;
    let since = performance.now();
    const start = since;
    while (performance.now() - since < 500 && performance.now() - start < 15_000) {
      await frame();
      const now = content.getBoundingClientRect().height;
      if (now !== height) {
        height = now;
        since = performance.now();
      }
    }
  }, selector);
}

for (const height of [640, 360])
  for (const button of ["Reply", "Reply with AI"]) {
    test(`${button}, ${height}px reader: the reply scrolls into view`, async ({ page }) => {
      await page.goto("/tests/browser/harness.html?mode=inline");
      await expect(page.getByTitle("Message content")).toBeVisible();
      await page.evaluate((h) => {
        document.querySelector<HTMLElement>("#root > div")!.style.height = `${h}px`;
      }, height);
      await contentSettled(page);
      await page.getByRole("button", { name: button, exact: true }).click();
      await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
      // The smooth scroll and the panel's reveal take a moment, longer on a
      // slow machine (CI): not a fixed wait then one look (it once found the
      // reply 397 px above the reader mid-scroll), but polled until the reply
      // is in view: its end (the Send button) always, all of it when it fits.
      // Reply with AI in a reader it doesn't fit (360px): the reply's top,
      // where the assistant is, rather than its end (owner, 2026-12-08).
      const inView = async () => {
        const { top, bottom, fits } = await replyInView(page);
        // The reply doesn't fit there with the assistant open, so this is the
        // new rule, not the end.
        if (button === "Reply with AI" && height === 360) return !fits && top >= -1 && top <= 2;
        return bottom >= -1 && (!fits || top >= -1);
      };
      await expect
        .poll(inView, {
          message: "the reply scrolls into view",
          timeout: 15_000,
        })
        .toBe(true);
      // And it stays there: a scroll that overshot or came back would show now.
      await page.waitForTimeout(600);
      expect(await inView()).toBe(true);
    });
  }

/**
 * A slow machine (CI) finished laying out the email and the assistant after
 * the reply had stopped being followed, and left it part way below the
 * reader. Slowed animations stand in for the slow machine here.
 *
 * Off from 2026-11-11 to 2026-11-16: in CI it sometimes found the reply
 * hundreds of pixels below the reader. A follow scroll cut short after the
 * reply stopped growing did that, and the follow was made to finish such a
 * scroll (docs/ROADMAP.md → 0.3.0 → Bugs); turned back on at the owner's
 * word. Since 2026-11-23 there's no follow: the reply sticks to the bottom.
 */
test("Reply with AI, 360px reader, slow machine: the reply still scrolls into view", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.addStyleTag({
    content: "*{animation-duration:2500ms!important;transition-duration:2500ms!important}",
  });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "360px";
  });
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
  // Past the slowed animations and the old second-and-a-half window.
  await page.waitForTimeout(4000);
  // It doesn't fit with the assistant open, so its top, where the
  // assistant is, comes into view (owner, 2026-12-08).
  await expect
    .poll(async () => Math.abs((await replyInView(page)).top), {
      message: "the reply's top (the assistant) is in view",
    })
    .toBeLessThanOrEqual(2);
});

/**
 * Reply with AI clicked while the conversation is still laying out
 * (docs/ROADMAP.md → Later / unscheduled → Open bugs): clicked as soon as
 * the email shows, without waiting for it to settle, and then the email
 * above grows in steps, as images arriving or a late measurement make it
 * taller: during the opening slide, as it arrives, and after. The reply
 * sticks to the bottom, so the email growing above it keeps the reader at
 * its end, and the reply's end (its Send button) stays in view. A failure
 * would show as the reply's end left below the reader. With slowed
 * animations too, standing in for a slow machine.
 */
for (const slow of [false, true])
  test(`Reply with AI while the conversation is still laying out${slow ? ", slow machine" : ""}: the reply stays in view`, async ({
    page,
  }) => {
    await page.goto("/tests/browser/harness.html?mode=inline");
    await expect(page.getByTitle("Message content")).toBeVisible();
    // The browser's scroll anchoring would keep the reply in place on its
    // own as the email above grows; off, so it's the reply's own sticking
    // that's tested (the reader turns anchoring off itself during an
    // arrow's scroll, `useReaderKeyboard`).
    await page.addStyleTag({ content: ".reader-scroll{overflow-anchor:none!important}" });
    if (slow)
      await page.addStyleTag({
        content: "*{animation-duration:2500ms!important;transition-duration:2500ms!important}",
      });
    await page.evaluate(() => {
      document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
    });
    await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
    await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
    // The email above grows four times, 160 px each: during the opening
    // slide, around its end (700 ms), and well after.
    await page.evaluate(async () => {
      const email = document.querySelector(".reader-scroll section[data-message-id]")!;
      for (const wait of [50, 350, 650, 1500]) {
        await new Promise((done) => setTimeout(done, wait));
        const late = document.createElement("div");
        late.style.height = "160px";
        email.append(late);
      }
    });
    await expect
      .poll(async () => (await replyInView(page)).bottom, {
        message: "the reply's end (its Send button) is in view",
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(-1);
    // And it stays there once everything has settled.
    await page.waitForTimeout(slow ? 3000 : 800);
    expect((await replyInView(page)).bottom).toBeGreaterThanOrEqual(-1);
  });

/** Grows the reply as a signature arriving would, then waits a moment. */
async function growReply(page: Page) {
  await page.evaluate(async () => {
    const extra = document.createElement("div");
    extra.style.height = "60px";
    document.querySelector('section[aria-label="Reply"] form')!.append(extra);
    await new Promise((done) => setTimeout(done, 800));
  });
}

/** How far the reader is from its end, in pixels. */
async function fromEnd(page: Page) {
  return page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
  });
}

/**
 * Waits for the stuck reply to be back at the reader's end after something
 * changed size. The app hears of a new size (a ResizeObserver) only when the
 * page draws a frame, and a busy CI runner drew none for 400 ms, so one look
 * after a set wait found the reader still where it was (docs/ROADMAP.md →
 * Flaky tests). A reply that was let go never comes back, and still fails.
 */
async function backAtEnd(page: Page) {
  await expect
    .poll(() => fromEnd(page), { message: "the reply is back at the reader's end" })
    .toBeLessThanOrEqual(2);
}

/**
 * Opens Reply with AI in a 600px reader, where the reply fits with the
 * assistant open (so it sticks to the end), and waits for it to lay out.
 */
async function openReplyWithAi(page: Page) {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
}

/**
 * Scrolling up over the email itself (a sandboxed frame, whose input never
 * reaches the app's window: the reader just scrolls) lets the reply go, so
 * the reader doesn't snap back to it while the person reads.
 */
test("Reply with AI: scrolling up to read lets the reply go", async ({ page }) => {
  await openReplyWithAi(page);
  await page.evaluate(() => {
    // By hand: a wheel, as the person scrolling sends.
    window.dispatchEvent(new WheelEvent("wheel"));
    document.querySelector<HTMLElement>(".reader-scroll")!.scrollTop = 0;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(0);
});

/** Scrolling up slowly, a pixel at a time, lets it go too (found in review). */
test("Reply with AI: scrolling up slowly lets the reply go", async ({ page }) => {
  await openReplyWithAi(page);
  const before = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    // A pixel at a time (each step used to be put back at the end).
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new WheelEvent("wheel"));
      reader.scrollTop -= 1;
      await frame();
      await frame();
    }
    return reader.scrollTop;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/**
 * Scrolled back down to the end, where the Send bar joins the reply again,
 * it sticks again (owner, 2026-11-23).
 */
test("Reply with AI: scrolling back to the end sticks the reply again", async ({ page }) => {
  await openReplyWithAi(page);
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop = 0;
    await new Promise((done) => setTimeout(done, 100));
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop = reader.scrollHeight;
    await new Promise((done) => setTimeout(done, 100));
  });
  await growReply(page);
  await backAtEnd(page);
});

/**
 * Typing doesn't let go (the old follow stopped on any key): the reply
 * still sticks to the bottom as it grows afterwards.
 */
test("Reply: typing keeps the reply stuck to the bottom", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "360px";
  });
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
  await page.keyboard.type("Thanks, see you then.");
  await growReply(page);
  await backAtEnd(page);
});

/**
 * A click in the conversation above (opening an email) lets go, so the
 * email opens downward where it was clicked instead of growing up out of
 * sight.
 */
test("Reply with AI: a click above the reply lets it go", async ({ page }) => {
  await openReplyWithAi(page);
  const before = await page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    reader
      .querySelector("section[data-message-id] [data-email-header]")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    return reader.scrollTop;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/** A key pressed on an email above (Enter on its header) lets go as a click does. */
test("Reply with AI: a key on an email above the reply lets it go", async ({ page }) => {
  await openReplyWithAi(page);
  const before = await page.evaluate(() => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    reader
      .querySelector("section[data-message-id] [data-email-header]")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    return reader.scrollTop;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/**
 * A press on the reader itself (its scroll bar) that doesn't scroll keeps
 * the reply stuck: only moving up lets go.
 */
test("Reply with AI: a press on the scroll bar alone keeps the reply stuck", async ({ page }) => {
  await openReplyWithAi(page);
  await page.evaluate(() => {
    document
      .querySelector(".reader-scroll")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  await growReply(page);
  await backAtEnd(page);
});

/** The window made shorter: the stuck reply stays at the bottom. */
test("Reply with AI: a shorter reader keeps the reply at the bottom", async ({ page }) => {
  await openReplyWithAi(page);
  await page.evaluate(() => {
    // Still tall enough for the reply to fit: one that no longer fits
    // brings the assistant into view instead (the tests at the end).
    document.querySelector<HTMLElement>("#root > div")!.style.height = "500px";
  });
  await backAtEnd(page);
});

/**
 * Opening a reply below the fold slides to it rather than jumping, even
 * as the assistant grows while it opens. (A ResizeObserver reports every
 * box once when it starts watching, and acting on that report, or on the
 * growth, jumped straight to the end.) Reply with AI: plain Reply puts the
 * cursor in the text, which scrolls most of the way at once by itself.
 *
 * Told apart by how each move is made, not by sampling where the reader is
 * each frame: on a busy machine frames come late, and WebKit's smooth
 * scroll can cross most of the way between two of them, which looked like
 * a jump (docs/ROADMAP.md → Flaky tests). A move made at once (an instant
 * scroll, `scrollTop`, `scrollIntoView` or `focus` without smooth) has
 * happened by the time the call returns, so it is measured around the call.
 */
test("Reply with AI: opening slides to the reply rather than jumping", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  const seen = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const clicked = performance.now();
    // Moves made at once, with when (ms after the click) and how far, and
    // how many smooth scrolls of the reader were asked for.
    const atOnce: { at: number; by: number }[] = [];
    let smooth = 0;
    const measured = <A extends unknown[], R>(call: (...args: A) => R) =>
      function (this: unknown, ...args: A): R {
        const before = reader.scrollTop;
        const result = call.apply(this, args);
        const by = Math.abs(reader.scrollTop - before);
        if (by > 0) atOnce.push({ at: Math.round(performance.now() - clicked), by });
        return result;
      };
    for (const name of ["scrollTo", "scroll", "scrollBy"] as const) {
      const call = reader[name].bind(reader) as (...args: unknown[]) => void;
      reader[name] = measured((...args: unknown[]) => {
        const options = args[0];
        if (typeof options === "object" && options && "behavior" in options)
          if (options.behavior === "smooth") smooth++;
        call(...args);
      }) as never;
    }
    const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    Object.defineProperty(reader, "scrollTop", {
      configurable: true,
      get: () => scrollTop.get!.call(reader),
      set: measured((top: number) => scrollTop.set!.call(reader, top)),
    });
    Element.prototype.scrollIntoView = measured(Element.prototype.scrollIntoView);
    HTMLElement.prototype.focus = measured(HTMLElement.prototype.focus);
    const start = reader.scrollTop;
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Reply with AI")!
      .click();
    // Until the 0.7 s fallback, which goes the rest at once (and may come
    // inside this wait on a slow machine, so it's left out below by time).
    await new Promise((done) => setTimeout(done, 600));
    return { start, end: reader.scrollHeight - reader.clientHeight, atOnce, smooth };
  });
  // Far enough below that a jump would show.
  expect(seen.end - seen.start).toBeGreaterThan(200);
  // A slide: smooth scrolls, and nothing at once beyond the last 40 px
  // (REPLY_AT_ONCE_PX) before the fallback. A jump goes most of the way at
  // once (and chases the assistant's growth from there).
  expect(seen.smooth).toBeGreaterThan(0);
  expect(seen.atOnce.filter(({ at, by }) => at < 600 && by > 40)).toEqual([]);
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
});

/**
 * The smooth scroll that opens a reply can be cut short or left undone (in
 * CI the reply was left hundreds of pixels below the reader: docs/ROADMAP.md
 * → Flaky tests). Here every smooth scroll of the reader is dropped, so the
 * opening one never happens, and nothing growing gets to put the reader at
 * its end (the page's ResizeObservers are turned off): only the 0.7 s
 * fallback is left, and the reply still ends up at the bottom.
 *
 * The fallback is held until the test lets it go, so that the check that
 * the reply isn't at the end yet comes before it. In real time a busy CI
 * runner reached that check after the 0.7 s, when the fallback had already
 * moved the reader (docs/ROADMAP.md → Flaky tests).
 */
test("Reply with AI: a smooth scroll left undone still ends at the reply", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
    const scrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (this: Element, ...args: unknown[]) {
      const options = args[0] as ScrollToOptions | undefined;
      if (this.classList.contains("reader-scroll") && options?.behavior === "smooth") return;
      return (scrollTo as (...a: unknown[]) => void).apply(this, args);
    };
  });
  await contentSettled(page);
  await page.evaluate(() => {
    const quiet = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = quiet;
    // The 0.7 s fallback (REPLY_ARRIVE_MS) waits for `__releaseArrive()`.
    // A held one that is cleared (React runs the effect twice in
    // development) is dropped, as a cleared timer is.
    const held = new Map<number, () => void>();
    let next = -1;
    const { setTimeout, clearTimeout } = window;
    window.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== 700) return setTimeout(run, ms, ...rest);
      held.set(next, run);
      return next--;
    }) as typeof window.setTimeout;
    window.clearTimeout = ((id?: number) => {
      if (id !== undefined && held.delete(id)) return;
      clearTimeout(id);
    }) as typeof window.clearTimeout;
    (window as unknown as { __releaseArrive: () => number }).__releaseArrive = () => {
      window.setTimeout = setTimeout;
      window.clearTimeout = clearTimeout;
      const due = [...held.values()];
      held.clear();
      for (const run of due) run();
      return due.length;
    };
  });
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await fromEnd(page)).toBeGreaterThan(2);
  // Exactly one: the fallback was held, not some other timer.
  expect(
    await page.evaluate(() =>
      (window as unknown as { __releaseArrive: () => number }).__releaseArrive(),
    ),
  ).toBe(1);
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
});

/**
 * A key while the reply is still sliding into view (on the reader, which
 * has the keyboard once it's been clicked or entered) lets go there: the
 * slide stops, and nothing finishes it.
 */
test("Reply with AI: a key during the opening slide stops it there", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  const stopped = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Reply with AI")!
      .click();
    await frame();
    await frame();
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    const at = reader.scrollTop;
    await new Promise((done) => setTimeout(done, 1200));
    return {
      moved: reader.scrollTop - at,
      left: reader.scrollHeight - reader.clientHeight - reader.scrollTop,
    };
  });
  expect(stopped.moved).toBe(0);
  expect(stopped.left).toBeGreaterThan(2);
});

/**
 * Let go, then content shrinking back so the reader is clamped to its end
 * (an email closed, the assistant closed), then growing: still let go
 * (found in review).
 */
test("Reply with AI: a released reply clamped to the end stays released", async ({ page }) => {
  await openReplyWithAi(page);
  const before = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    reader
      .querySelector("section[data-message-id] [data-email-header]")!
      .dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    // Something above grows, then goes away again.
    const extra = document.createElement("div");
    extra.style.height = "120px";
    reader.querySelector("section[data-message-id]")!.append(extra);
    await wait(300);
    extra.remove();
    await wait(300);
    return reader.scrollTop;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/**
 * Let go during the opening slide (a key on an email above), then back to
 * the end: opening is over, so growth from then on is instant, not another
 * slide (found in review: opening stayed on, and growth slid without the
 * fallback behind it).
 */
test("Reply with AI: after letting go of the slide, growth at the end is instant", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  const behaviors = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Reply with AI")!
      .click();
    await frame();
    await frame();
    // A key that doesn't scroll: under load the arrow's own smooth scroll
    // started late, after the test was back at the end, and let go again
    // (CI, 2026-12-06).
    reader.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    await frame();
    // Up, and back down to the end, by hand.
    reader.scrollTop = Math.max(0, reader.scrollTop - 200);
    await frame();
    await frame();
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop = reader.scrollHeight;
    await frame();
    await frame();
    const asked: string[] = [];
    const scrollTo = reader.scrollTo.bind(reader);
    reader.scrollTo = ((options: ScrollToOptions) => {
      asked.push(options.behavior ?? "auto");
      scrollTo(options);
    }) as typeof reader.scrollTo;
    const extra = document.createElement("div");
    extra.style.height = "120px";
    document.querySelector('section[aria-label="Reply"] form')!.append(extra);
    // Until the growth is answered, at most 120 frames.
    for (let n = 0; n < 120 && asked.length === 0; n++) await frame();
    await frame();
    return asked;
  });
  expect(behaviors.length).toBeGreaterThan(0);
  expect(behaviors.every((b) => b === "instant")).toBe(true);
  expect(await fromEnd(page)).toBeLessThanOrEqual(2);
});

/**
 * Clicking one of the assistant's ideas (owner report, 2026-11-23): the
 * panel shrank for a moment as the ideas went, the browser pulled the
 * reader up to the shorter end, and that read as the person scrolling up,
 * so the reply let go and its answer grew out of sight. Only a scroll by
 * hand lets go now.
 */
test("Reply with AI: clicking one of its ideas keeps the reply stuck", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  await page.getByRole("button", { name: "Say yes" }).click();
  // The made-up answer arrives after a moment, under its Insert button.
  await expect(page.getByRole("button", { name: "Insert" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  expect(await fromEnd(page)).toBeLessThanOrEqual(2);
});

/** Opens Reply with AI in a reader of the given height and waits for it to lay out. */
async function openReplyWithAiAt(page: Page, height: number) {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate((h) => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = `${h}px`;
  }, height);
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
}

/**
 * Space on one of the assistant's ideas presses it; it isn't the person
 * scrolling, so the panel shrinking for a moment doesn't let the reply go
 * (found in review: Space counted as a scrolling key).
 */
test("Reply with AI: Space on one of its ideas keeps the reply stuck", async ({ page }) => {
  await openReplyWithAiAt(page, 600);
  await page.getByRole("button", { name: "Say yes" }).focus();
  await page.keyboard.press(" ");
  await expect(page.getByRole("button", { name: "Insert" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  expect(await fromEnd(page)).toBeLessThanOrEqual(2);
});

/**
 * The pointer resting on an email while the layout moves the reader isn't a
 * hand on the scroll (found in review); a scroll over the email with
 * nothing resized is (its wheel never reaches the app).
 */
test("Reply with AI: a pointer resting on an email counts only for a real scroll", async ({
  page,
}) => {
  await openReplyWithAiAt(page, 900);
  // The part of the email showing in the reader, above the reply.
  const spot = await page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
    const frame = document
      .querySelector('iframe[title="Message content"]')!
      .getBoundingClientRect();
    return {
      x: frame.left + frame.width / 2,
      y: Math.max(frame.top, reader.top) + 20,
    };
  });
  await page.mouse.move(spot.x, spot.y);
  expect(await page.evaluate(() => document.querySelector("iframe:hover") !== null)).toBe(true);
  // The layout pulls the reader up as content shrinks and regrows: stuck.
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const form = document.querySelector('section[aria-label="Reply"] form')!;
    const extra = document.createElement("div");
    extra.style.height = "200px";
    form.append(extra);
    await new Promise((done) => setTimeout(done, 300));
    extra.remove();
    // Read, so the browser lays it out and pulls the reader up to the
    // shorter end now, before the content grows back.
    if (reader.scrollTop < 0) throw new Error("unreachable");
    const back = document.createElement("div");
    back.style.height = "150px";
    form.append(back);
    await new Promise((done) => setTimeout(done, 500));
  });
  await backAtEnd(page);
  // A scroll over the email, as its wheel shows (no event reaches the app):
  // let go.
  const before = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    reader.scrollTop -= 80;
    await new Promise((done) => setTimeout(done, 200));
    return reader.scrollTop;
  });
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/**
 * A press on the scroll bar whose release the window never hears (it ended
 * outside, or the window lost focus) doesn't leave every later scroll
 * counted as by hand (found in review).
 */
test("Reply with AI: a scroll bar press that never ended doesn't count later", async ({ page }) => {
  await openReplyWithAiAt(page, 600);
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    reader.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    window.dispatchEvent(new Event("blur"));
    await new Promise((done) => setTimeout(done, 700));
    // The layout moves it up, with no hand on it.
    reader.scrollTop -= 80;
  });
  // The reply goes back to the end: at once once it has opened, or when its
  // opening is over (a slow runner can still be opening; CI, 2026-12-06).
  // A press still counted would leave it 80 px up for good.
  await expect.poll(() => fromEnd(page), { timeout: 5_000 }).toBeLessThanOrEqual(2);
});

/**
 * Focus moving out of the reply to the conversation above (⇧Tab, a click in
 * an email) lets go: the browser scrolls it into view, with no hand on the
 * scroll (found in review).
 */
test("Reply with AI: focus moving to the conversation above lets the reply go", async ({
  page,
}) => {
  await openReplyWithAiAt(page, 600);
  const before = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    reader.querySelector<HTMLElement>("section[data-message-id] [data-email-header]")!.focus();
    // Wherever the browser scrolled it to show the focused header.
    await new Promise((done) => setTimeout(done, 300));
    return reader.scrollTop;
  });
  expect(await fromEnd(page)).toBeGreaterThan(2);
  await growReply(page);
  expect(await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop)).toBe(
    before,
  );
});

/**
 * Scrolling up by hand during the opening slide ends the opening too (found
 * in review: only a click or key did), so back at the end, growth is
 * instant rather than another slide.
 */
test("Reply with AI: scrolling up during the slide ends the opening", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = "600px";
  });
  await contentSettled(page);
  const behaviors = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    // The reader's next scroll event, after the reply's own handler has seen
    // it (a fixed wait read too early on a stalled runner: docs/ROADMAP.md →
    // Flaky tests). At most 120 frames, so a scroll with nowhere to go
    // fails here rather than at the test's timeout.
    const scrolled = (what: string) => {
      const event = { seen: false };
      reader.addEventListener("scroll", () => (event.seen = true), { once: true });
      return async () => {
        for (let n = 0; !event.seen; n++) {
          if (n >= 120) throw new Error(`no scroll after ${what}: ${reader.scrollTop}`);
          await frame();
        }
      };
    };
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Reply with AI")!
      .click();
    // Well into the slide (before its 0.7 s fallback), then up by hand. At
    // least 100 px into it, however long that takes: a slide that started
    // late on a stalled runner was still at the top after 500 ms, so the
    // scroll up didn't move, and the slide went on to the end and stuck
    // there (docs/ROADMAP.md → Flaky tests). At most 600 frames.
    const clicked = performance.now();
    for (let n = 0; ; n++) {
      const top = reader.scrollTop;
      if (top >= 300 || (top >= 100 && performance.now() - clicked >= 500)) break;
      if (n >= 600) throw new Error(`the slide didn't start in 600 frames: ${top}`);
      await frame();
    }
    reader.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
    let moved = scrolled("the scroll up");
    reader.scrollTo({ top: reader.scrollTop - 100, behavior: "instant" });
    await moved();
    // The reply goes on growing for a moment (the assistant showing
    // itself). Back to the end only once it has stopped: a scroll that
    // lands short of an end still moving doesn't stick, and a fixed wait
    // here was too short on a busy runner. At most 600 frames.
    let height = reader.scrollHeight;
    for (let n = 0, still = 0; still < 10; n++) {
      if (n >= 600) throw new Error(`the reply kept growing for 600 frames: ${height}`);
      await frame();
      still = reader.scrollHeight === height ? still + 1 : 0;
      height = reader.scrollHeight;
    }
    // Back down by the scroll bar, held until the scroll has been seen: a
    // wheel counts as a hand for only 600 ms, and a runner stalled longer
    // before the scroll event left the reply let go (docs/ROADMAP.md →
    // Flaky tests).
    reader.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    moved = scrolled("the scroll back to the end");
    reader.scrollTop = reader.scrollHeight;
    await moved();
    window.dispatchEvent(new PointerEvent("pointerup"));
    const asked: string[] = [];
    const scrollTo = reader.scrollTo.bind(reader);
    reader.scrollTo = ((options: ScrollToOptions) => {
      asked.push(options.behavior ?? "auto");
      scrollTo(options);
    }) as typeof reader.scrollTo;
    const extra = document.createElement("div");
    extra.style.height = "120px";
    document.querySelector('section[aria-label="Reply"] form')!.append(extra);
    // Until the growth has been followed (the reader's resize observer runs
    // with a rendering update, which a stalled runner held back past a
    // fixed wait), at most 120 frames.
    for (let n = 0; n < 120 && asked.length === 0; n++) await frame();
    return asked;
  });
  expect(behaviors.length).toBeGreaterThan(0);
  expect(behaviors.every((b) => b === "instant")).toBe(true);
});

/**
 * The writing assistant opens at the top of the reply. A reply too tall
 * for the reader (a long list of recipients), stuck to the end, left the
 * assistant out of sight above the reader, so opening it seemed to do
 * nothing (owner report, 2026-12-08). The reply's top goes to the
 * reader's top instead, with Send still pinned to the bottom.
 */
async function tallReplyReader(page: Page, { height = 480, tall = true } = {}) {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  // Standing in for a long list of recipients above the text.
  if (tall)
    await page.addStyleTag({
      content: 'section[aria-label="Reply"] form > :first-child{padding-bottom:300px}',
    });
  await page.evaluate((h) => {
    document.querySelector<HTMLElement>("#root > div")!.style.height = `${h}px`;
  }, height);
  await contentSettled(page);
}

/** Where the reply's top and its Send button are against the reader, in pixels. */
async function tallReplyPlaces(page: Page) {
  return page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
    const reply = document.querySelector('section[aria-label="Reply"]')!;
    const send = [...reply.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Send")!
      .getBoundingClientRect();
    return {
      top: reply.getBoundingClientRect().top - reader.top,
      sendShown: send.top >= reader.top && send.bottom <= reader.bottom + 1,
    };
  });
}

test("Reply with AI, a reply taller than the reader: the assistant opens in view", async ({
  page,
}) => {
  await tallReplyReader(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect
    .poll(async () => Math.abs((await tallReplyPlaces(page)).top), { timeout: 15_000 })
    .toBeLessThanOrEqual(2);
  expect((await tallReplyPlaces(page)).sendShown).toBe(true);
  // It stays there as the reply grows (it let go of the end).
  await growReply(page);
  expect(Math.abs((await tallReplyPlaces(page)).top)).toBeLessThanOrEqual(2);
});

test("Reply with AI, a reply taller than the reader: scrolled back to the end, it sticks there", async ({
  page,
}) => {
  await tallReplyReader(page);
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect
    .poll(async () => Math.abs((await tallReplyPlaces(page)).top), { timeout: 15_000 })
    .toBeLessThanOrEqual(2);
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop = reader.scrollHeight;
    await new Promise((done) => reader.addEventListener("scroll", done, { once: true }));
  });
  await growReply(page);
  await backAtEnd(page);
});

test("Writing a reply taller than the reader: opening the assistant brings it into view", async ({
  page,
}) => {
  await tallReplyReader(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  expect((await tallReplyPlaces(page)).top).toBeLessThan(-1);
  await page.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect
    .poll(async () => Math.abs((await tallReplyPlaces(page)).top), { timeout: 15_000 })
    .toBeLessThanOrEqual(2);
  expect((await tallReplyPlaces(page)).sendShown).toBe(true);
});

/**
 * The same with the reply's text still in view: the panel grows above it,
 * and the reader holds the text where it was (InlineReveal) only until
 * the assistant's top would go above the reader.
 */
test("Writing a reply: an assistant that can't fit above the text still opens in view", async ({
  page,
}) => {
  // Without the assistant the reply fits; with it, it's a little too tall.
  await tallReplyReader(page, { height: 400, tall: false });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  await page.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect
    .poll(async () => Math.abs((await tallReplyPlaces(page)).top), { timeout: 15_000 })
    .toBeLessThanOrEqual(2);
  expect((await tallReplyPlaces(page)).sendShown).toBe(true);
});

/**
 * An assistant that would need more room than the reader leaves above Send
 * (found in review: a narrow reader with the chat at full height) is made
 * shorter, so its top, its box and Send all show.
 */
test("Reply with AI, a reader with little room above Send: the assistant shrinks to fit", async ({
  page,
}) => {
  await tallReplyReader(page, { height: 400 });
  // Standing in for a chat at full height: as tall as it's allowed to be.
  await page.addStyleTag({ content: 'aside[aria-label="Write with AI"]{height:420px}' });
  await page.getByRole("button", { name: "Reply with AI", exact: true }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect
    .poll(async () => Math.abs((await tallReplyPlaces(page)).top), { timeout: 15_000 })
    .toBeLessThanOrEqual(2);
  expect((await tallReplyPlaces(page)).sendShown).toBe(true);
  const ask = await page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
    const box = document.querySelector('[aria-label="Ask the AI"]')!.getBoundingClientRect();
    return box.top >= reader.top && box.bottom <= reader.bottom;
  });
  expect(ask).toBe(true);
});

/**
 * A reply scrolled by hand so its top is just above the reader: opening
 * the assistant never pulls the reader up past where it was (found in
 * review). The panel's reveal holds the text in place and only takes back
 * its own moves down.
 */
test("Writing a reply scrolled part way: opening the assistant doesn't pull the reader up", async ({
  page,
}) => {
  await tallReplyReader(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  const start = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const reply = document.querySelector('section[aria-label="Reply"]')!;
    // By hand, to 20px past the reply's top.
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop += reply.getBoundingClientRect().top - reader.getBoundingClientRect().top + 20;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return reader.scrollTop;
  });
  // Past the wheel's hand window, so the press below isn't read as a scroll.
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.getByRole("button", { name: "Say yes" })).toBeVisible();
  await contentSettled(page, 'section[aria-label="Reply"]');
  expect(
    await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop),
  ).toBeGreaterThanOrEqual(start - 1);
  // And the assistant is in view, not pushed above the reader.
  expect(
    await page.evaluate(() => {
      const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
      const panel = document.querySelector('aside[aria-label="Write with AI"]')!;
      return panel.getBoundingClientRect().top - reader.top;
    }),
  ).toBeGreaterThanOrEqual(-1);
});

/**
 * Reply with AI, then the assistant closed until its panel is gone, then
 * opened again (found in review): only the opening that came with the
 * reply leaves the reply to its form; this one holds the reply's text
 * where it was, as opening the assistant on any reply does. The reply is
 * scrolled up from the end by hand first, so it doesn't stick to the end,
 * which would keep the text in place without the hold.
 */
test("Reply with AI, assistant closed and opened again: the reply's text stays put", async ({
  page,
}) => {
  await openReplyWithAi(page);
  await page.getByRole("button", { name: "Write with AI" }).click();
  // Gone from the page, not just closing (removed a moment after it closes).
  await expect(page.locator(".inline-reveal")).toHaveCount(0);
  await contentSettled(page, 'section[aria-label="Reply"]');
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    // By hand, a little way up from the end, the reply's text still in view.
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop -= 80;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  // The pointer away from the reply, and the reader still off its end: a
  // reply stuck to the end would keep its text in place without the hold.
  await page.mouse.move(0, 0);
  expect(await fromEnd(page)).toBeGreaterThan(40);
  const form = page.locator('section[aria-label="Reply"] form[aria-label="Reply"]');
  const before = (await form.boundingBox())!.y;
  await page.getByRole("button", { name: "Write with AI" }).click();
  await expect(page.locator(".inline-reveal[data-open]")).toHaveCount(1);
  await contentSettled(page, 'section[aria-label="Reply"]');
  expect(Math.abs((await form.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
});

/**
 * Settings and back while writing a reply, scrolled up a little from it
 * (owner report, 2026-12-09). In a window whose sidebar is folded, Settings
 * shows its sections where the sidebar goes, so the hidden reader is
 * narrower until Back. Each email measures itself again at the new width,
 * with its frame collapsed for a moment, and WebKit pulled the reader up
 * to the shorter end there and then: Back left it far above the reply.
 */
test("Writing a reply: Settings and back leaves the reader where it was", async ({ page }) => {
  // Folds the sidebar (narrow-window.spec.ts).
  await page.setViewportSize({ width: 700, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all");
  await page.getByRole("option").first().click();
  await expect(page.getByTitle("Message content").first()).toBeVisible();
  await contentSettled(page);
  await page.getByRole("button", { name: "Reply", exact: true }).last().click();
  await contentSettled(page, 'section[aria-label="Reply"]');
  await expect.poll(() => fromEnd(page), { timeout: 15_000 }).toBeLessThanOrEqual(2);
  await page.keyboard.insertText("A few words.");
  const readerWidth = () =>
    page.evaluate(() => document.querySelector(".reader-scroll")!.getBoundingClientRect().width);
  const width = await readerWidth();
  const start = await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    // By hand, a little way up: the reply lets go of the end.
    window.dispatchEvent(new WheelEvent("wheel"));
    reader.scrollTop -= 150;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return reader.scrollTop;
  });
  expect(start).toBeGreaterThan(0);
  // Still let go, short of the end: a reply stuck there finds its way back
  // on its own, which isn't the case this test is about (found in review).
  expect(await fromEnd(page)).toBeGreaterThan(100);
  // The folded sidebar floats over the list; its Settings button.
  await page.locator("[data-toolbar-start] button").first().click();
  await page.locator(".sidebar-peek").getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("[aria-label^='Settings: ']")).toBeVisible();
  // The hidden reader narrowed, and its emails measured again.
  await expect.poll(readerWidth).toBeLessThan(width - 50);
  await contentSettled(page);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect.poll(readerWidth).toBe(width);
  await contentSettled(page);
  expect(
    await page.evaluate(() => document.querySelector(".reader-scroll")!.scrollTop),
  ).toBeCloseTo(start, 0);
});
