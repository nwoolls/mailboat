import { expect, test } from "@playwright/test";

/**
 * The toast after an archive shows the undo key (⌘Z, Ctrl+Z on Windows) in
 * a key cap inside its Undo button, and the key still undoes.
 */
test("the Undo button shows the undo key, and z undoes the archive", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  // In All Mail an archived conversation stays listed, and its toolbar
  // button turns into Move to Inbox, so the undo shows on the same row.
  const nav = page.locator("nav").first();
  await nav.getByRole("button", { name: "More", exact: true }).click();
  await nav.getByRole("button", { name: "All Mail", exact: true }).click();
  await page.getByRole("option").first().click();
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await page.keyboard.press("e");
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);

  // Screen readers still hear "Undo"; the key cap is for the eye.
  const undo = page.getByRole("status").getByRole("button", { name: "Undo", exact: true });
  // The key shown and the one announced match the system the test runs on
  // (CI runs these on the Mac and on Windows).
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  await expect(undo.locator("kbd.keycap")).toHaveText(mac ? "⌘Z" : "Ctrl+Z");
  await expect(undo).toHaveAttribute("aria-keyshortcuts", mac ? "Meta+Z" : "Control+Z");

  await page.keyboard.press("z");
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await expect(undo).toHaveCount(0);
});

test("Undo waits for the archive it undoes to go through", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const first = page.getByRole("option").first();
  const id = await first.getAttribute("data-thread-id");
  await first.click();
  const g = () =>
    page.evaluate(() => (window as unknown as { __changesWaiting: string[] }).__changesWaiting);
  await page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
  await page.keyboard.press("e");
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  // Two frames for an undo sent at once to reach the faked Rust side: only
  // the archive is on its way, and the undo waits for it (code review).
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await g()).toEqual(["threads_set_archived:archived=true"]);
  await page.evaluate(() => (window as unknown as { __releaseChanges(): void }).__releaseChanges());
  await expect(page.locator(`[role=option][data-thread-id="${id}"]`)).toHaveCount(1);
});
