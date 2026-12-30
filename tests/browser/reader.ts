import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Waits until the reader has stopped scrolling: ↑ / ↓ scroll smoothly, and
 * a key pressed meanwhile goes on from where that scroll is heading, so a
 * position read mid-scroll isn't where the next key starts from (on a busy
 * runner the test read it before the scroll had moved: docs/ROADMAP.md →
 * Flaky tests). At most 600 frames, so a reader that never stands still
 * fails here with where it was, not at the test's time limit.
 */
export async function scrollSettled(page: Page) {
  await page.evaluate(async () => {
    const reader = document.querySelector<HTMLElement>(".reader-scroll")!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    let top = reader.scrollTop;
    let still = 0;
    const seen: number[] = [];
    for (let n = 0; still < 10; n++) {
      if (n >= 600)
        throw new Error(`the reader kept moving for 600 frames: ${seen.slice(-20).join(", ")}`);
      await frame();
      still = reader.scrollTop === top ? still + 1 : 0;
      top = reader.scrollTop;
      seen.push(top);
    }
  });
}

/**
 * Waits until every open email's text has loaded and shows: its frame
 * fades in once it has measured its height.
 */
export async function openTextShown(page: Page) {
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
 * Waits until an email's buttons show and stand still: its header hovered,
 * they come after a short wait and grow, in CSS, which `page.clock` doesn't
 * move on. A click while they grow is tried again by Playwright, which first
 * scrolls the button to the reader's bottom edge: under the reply bar, with
 * the header gone from under the pointer, so the buttons hide for good
 * (docs/ROADMAP.md → Flaky tests, `send-reaction.spec.ts`).
 */
export async function buttonsGrown(card: Locator) {
  const buttons = card.locator(".email-buttons");
  await expect(buttons).toBeVisible();
  await expect
    .poll(() =>
      buttons.evaluate(
        (el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length,
      ),
    )
    .toBe(0);
}
