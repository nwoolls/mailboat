import type { Page } from "@playwright/test";

/**
 * Time the test drives, for tests that measure motion. A test that waits
 * real time (`waitForTimeout`) and then measures an animation depends on
 * how fast the machine is: on a busy CI runner frames come late, and the
 * measurement lands earlier or later in the motion than the test meant.
 * Those tests failed now and then on CI and passed when run again
 * (docs/ROADMAP.md → Flaky tests).
 *
 * `driveTime` fakes the page's clocks (Playwright's `page.clock`: timers,
 * `requestAnimationFrame`, `performance.now`, `Date`) and also runs CSS
 * and Web Animations on that clock, which `page.clock` leaves on real time:
 * on each frame every animation is paused and set to where the fake clock
 * says it is. Then `advance(page, ms)` moves time on by exactly `ms`, a
 * frame (16 ms) at a time, however long that takes for real, and nothing
 * moves between calls.
 *
 * Call `driveTime` before `page.goto`, and `holdTime` once the page has
 * loaded, before the part of the test that measures.
 */
export async function driveTime(page: Page): Promise<void> {
  await page.clock.install();
  await page.addInitScript(() => {
    // Where each running animation was, and the fake clock then, when
    // first seen. One the page itself paused is left alone.
    const seen = new WeakMap<Animation, { from: number; at: number } | null>();
    // One the page starts with `element.animate()` is held where it starts
    // at once, its clock starting on the next frame. Left to the next frame,
    // it ran on real time until then, and a busy page's gap between frames
    // could outlast the whole animation (docs/ROADMAP.md → Flaky tests,
    // `compose-minimize.spec.ts`). A CSS animation is still first held on
    // the frame after it starts.
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...args) {
      const a = animate.apply(this, args);
      if (a.playState === "running") {
        const from = Number(a.currentTime ?? 0);
        seen.set(a, { from, at: NaN });
        a.pause();
        a.currentTime = from;
      }
      return a;
    } as typeof animate;
    // A CSS transition is held at its start too, as it's created
    // (`transitionrun` comes before its delay). Left to the next frame, it
    // ran on real time until then, and with the clock held no frame comes
    // until `advance`: on a slow page a hover's transition had ended
    // before the test moved time on at all.
    document.addEventListener(
      "transitionrun",
      (e) => {
        for (const a of (e.target as Element).getAnimations()) {
          if (
            seen.has(a) ||
            a.playState !== "running" ||
            (a as CSSTransition).transitionProperty !== (e as TransitionEvent).propertyName
          )
            continue;
          seen.set(a, { from: 0, at: NaN });
          a.pause();
          a.currentTime = 0;
        }
      },
      true,
    );
    const step = (now: number) => {
      for (const a of document.getAnimations()) {
        if (!seen.has(a))
          seen.set(
            a,
            a.playState === "running" ? { from: Number(a.currentTime ?? 0), at: now } : null,
          );
        const s = seen.get(a);
        if (!s || a.playState === "finished") continue;
        if (Number.isNaN(s.at)) s.at = now;
        const t = s.from + (now - s.at) * a.playbackRate;
        // Finished for real, so its end events and `finished` still come.
        if (t >= Number(a.effect?.getComputedTiming().endTime ?? Infinity)) a.finish();
        else {
          a.pause();
          a.currentTime = t;
        }
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/**
 * The clock `page.clock.install()` put in the page's own frame.
 *
 * `page.clock`'s calls go to every frame of the page and wait for each to
 * answer, but WebKit never answers in a frame whose scripts are off, as
 * an email's frame in the reader is (`sandbox` without `allow-scripts`).
 * So once an email was open, `pauseAt` and `runFor` waited forever, and so
 * did a test that held the clock and then hovered an email. `holdTime` and
 * `advance` call the clock in the page's own frame only, as Playwright
 * does in each frame; an email's frame has no clock, as it runs no script.
 */
type WithClock = {
  __pwClock: {
    controller: { pauseAt(time: number): Promise<number>; runFor(ms: number): Promise<void> };
  };
};

/**
 * Stops the page's time; from here only `advance` moves it on. It stops a
 * second ahead (anything due meanwhile runs): Playwright refuses to stop at
 * a moment that has passed, and the page's clock runs on until it stops.
 * The moment is read from the page's own clock (its `Date`, which the
 * fake clock answers) as the call runs there. Read in the test, it could
 * pass before a busy page got to the call, and the pause failed with
 * "Cannot fast-forward to the past" (docs/ROADMAP.md → Flaky tests,
 * `ascii-glow.spec.ts`).
 */
export async function holdTime(page: Page): Promise<void> {
  await page.evaluate(() =>
    (globalThis as unknown as WithClock).__pwClock.controller.pauseAt(Date.now() + 1000),
  );
}

/** Moves the page's time on by `ms`, firing every frame on the way. */
export async function advance(page: Page, ms: number): Promise<void> {
  await page.evaluate(
    (n) => (globalThis as unknown as WithClock).__pwClock.controller.runFor(n),
    ms,
  );
}

/**
 * Holds the CSS animation `name` at its first frame as it starts, however
 * busy the machine is: a change to the page that starts it is seen before
 * the next frame. For a test about what happens during a short motion
 * (the floating sidebar's 120 ms slide out), where a step that takes longer
 * on a busy runner came after the motion had ended. `driveTime` leaves an
 * animation the page paused alone. Call before `page.goto`.
 */
export async function holdAtStart(page: Page, name: string): Promise<void> {
  await page.addInitScript((wanted) => {
    new MutationObserver(() => {
      for (const a of document.getAnimations()) {
        if ((a as CSSAnimation).animationName !== wanted || a.playState !== "running") continue;
        a.pause();
        a.currentTime = 0;
      }
    }).observe(document, { childList: true, subtree: true, attributes: true });
  }, name);
}
