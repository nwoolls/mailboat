import type { Locator, Page } from "@playwright/test";

/**
 * Moves the pointer onto `target` as a hand does, in more than one step: a
 * list ignores the first pointer event it gets, which can be WebKit's own
 * (`isRealMove`).
 */
export async function pointAt(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 3, y);
  await page.mouse.move(box.x + box.width / 2, y, { steps: 3 });
}

/**
 * Waits long enough for WebKit's own pointer event, sent a moment after a
 * list scrolls under a still pointer, to have come. Nothing on the page
 * shows it when the list rightly ignores it, so this counts frames.
 */
export const stillPointerTold = (page: Page) =>
  page.evaluate(async () => {
    for (let n = 0; n < 30; n++) await new Promise(requestAnimationFrame);
  });
