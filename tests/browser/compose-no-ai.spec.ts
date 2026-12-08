import { expect, type Page, test } from "@playwright/test";

/**
 * Until the AI status and the settings, which decide the AI button, have
 * been asked for, and a few frames more for the answers (given at once) to
 * be drawn: the button must stay away, not just be late. A set 800 ms
 * stood in for this before (docs/ROADMAP.md → Flaky tests, 2026-12-06).
 */
async function aiAnswered(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const asked = (window as unknown as { __asked?: string[] }).__asked ?? [];
        return asked.includes("ai_status") && asked.includes("settings_get");
      }),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        let left = 3;
        const tick = () => (--left === 0 ? done() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
  );
}

/**
 * Windows with no AI set up (owner report, 2026-10-29): "Reply with AI" was
 * hidden but a new message's AI button still showed, and opened a panel with
 * an Apple Intelligence error and an empty list. The button now follows the
 * same rule: only while a writing provider is ready.
 */
test("a new message has an AI button while a writing provider is ready", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  await expect(page.getByRole("button", { name: "Write with AI" })).toBeVisible();
});

test("a new message has no AI button when no AI is set up", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&ai=none");
  await expect(
    page.getByRole("button", { name: "Attach files" }).or(page.getByText("New message")),
  ).toBeVisible();
  await aiAnswered(page);
  await expect(page.getByRole("button", { name: "Write with AI" })).toHaveCount(0);
});

test("the inline reply has an AI button while a writing provider is ready", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content").first()).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Write with AI" })).toBeVisible();
});

test("the inline reply has no AI button when no AI is set up", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline&ai=none");
  await expect(page.getByTitle("Message content").first()).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator('section[aria-label="Reply"]')).toBeVisible();
  await aiAnswered(page);
  await expect(page.getByRole("button", { name: "Write with AI" })).toHaveCount(0);
});
