import { expect, type Page, test } from "@playwright/test";

/**
 * Settings → Viewing → Mark as read "On open": opening a conversation marks
 * it read once, `u` keeps it unread for that visit, and the next visit
 * marks it read again (closing the reader keeps the conversation drawn
 * while it slides away, so the visit is counted, not the drawing). Without
 * StrictMode (`&strict=0`), so each mark is sent once, as in a release build.
 */

const readButton = (page: Page) => page.locator("[data-toolbar-end] button[aria-label^='Mark as']");
const reads = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
      c.startsWith("threads_set_read:"),
    ),
  );

test("reopening a conversation left unread with u marks it read again", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&threads=distinct&strict=0");
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  const unread = await rows.evaluateAll((els) =>
    els.findIndex((el) => !!el.querySelector(".font-semibold")),
  );
  const row = rows.nth(unread);
  const id = await row.getAttribute("data-thread-id");
  await row.click();
  await expect.poll(() => reads(page)).toEqual([`threads_set_read:${id}:true`]);

  // u keeps it unread; the visit doesn't mark it read again.
  await page.keyboard.press("u");
  await expect
    .poll(() => reads(page))
    .toEqual([`threads_set_read:${id}:true`, `threads_set_read:${id}:false`]);

  // Esc hides the reader; opening the same conversation again is a new visit.
  await page.keyboard.press("Escape");
  await expect(page.locator(".panel-slide-content.from-right")).toHaveAttribute(
    "data-open",
    "false",
  );
  await row.click();
  await expect
    .poll(() => reads(page))
    .toEqual([
      `threads_set_read:${id}:true`,
      `threads_set_read:${id}:false`,
      `threads_set_read:${id}:true`,
    ]);
  // The read button says what it will do for the conversation just opened.
  await expect(readButton(page)).toHaveAttribute("aria-label", /Mark as unread/);

  // Without u, a later visit sends nothing more: it's read already.
  await page.keyboard.press("Escape");
  await expect(page.locator(".panel-slide-content.from-right")).toHaveAttribute(
    "data-open",
    "false",
  );
  await row.click();
  await expect(page.locator(".panel-slide-content.from-right")).toHaveAttribute(
    "data-open",
    "true",
  );
  // A mark would have gone out by now: it's sent as the reader is drawn.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await reads(page)).toHaveLength(3);
});
