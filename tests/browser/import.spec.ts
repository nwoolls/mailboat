import { expect, type Page, test } from "@playwright/test";

/**
 * File → Import Mail… (`features/import`): choosing an export's mailboxes
 * and how they're labeled, the import minimized to a tab that keeps going,
 * and its report with Save… for an email that wasn't imported. The import
 * itself is Rust's (`mail_core::import`); the harness answers for it and a
 * test moves it on with `window.__importProgress`.
 */

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

const progress = (page: Page, patch: Record<string, unknown>) =>
  page.evaluate(
    (p) =>
      (
        window as unknown as { __importProgress: (p: Record<string, unknown>) => Promise<void> }
      ).__importProgress(p),
    patch,
  );

async function openImport(page: Page, extra = "") {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&importEvents${extra}`);
  await expect(page.getByRole("button", { name: "New message" })).toBeEnabled();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await page.keyboard.press("Meta+k");
  await expect(palette).toBeVisible();
  await page.keyboard.type("Import Mail");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  const sheet = page.getByRole("dialog", { name: "Import mail into Gmail" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("chooses mailboxes and labels, then imports in the background", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const mailboxes = sheet.getByRole("group", { name: "Mailboxes" });
  await expect(mailboxes.getByText("Fernhill", { exact: true })).toBeVisible();
  // The top Inbox goes to Gmail's Inbox; the rest get labels, nested.
  await expect(mailboxes.getByText("Clients/Fernhill")).toBeVisible();
  await expect(mailboxes.getByText("1 too large")).toBeVisible();
  await expect(sheet.getByText("61 emails · ")).toBeVisible();
  await expect(sheet.getByText("1 over 150 MB, will be skipped")).toBeVisible();

  await sheet.getByRole("radio", { name: "Flat" }).click();
  await expect(mailboxes.getByText("Clients/Fernhill")).toBeHidden();
  await mailboxes.getByRole("checkbox").nth(3).uncheck();
  await sheet.getByRole("button", { name: "Import 57 emails" }).click();

  const started = (await order(page)).find((o) => o.startsWith("import_start "));
  expect(JSON.parse(started!.slice("import_start ".length))).toEqual({
    accountId: 1,
    mailboxes: [["Inbox"], ["Inbox", "Receipts"], ["Inbox", "Clients"]],
    options: { labels: "flat", topToInbox: true, markRead: true },
  });
  const going = page.getByRole("dialog", { name: /Importing into/ });
  await expect(going.getByText("Your order is on its way")).toBeVisible();

  // Escape minimizes: the import goes on, as a tab at the bottom right,
  // which takes the focus.
  await page.keyboard.press("Escape");
  await expect(going).toBeHidden();
  const tab = page.locator("[data-import-tab]");
  await expect(tab.getByTitle("Show the import")).toBeFocused();
  await expect(tab).toContainText("Importing · 0%");
  await progress(page, { bytesDone: 57_000_000, done: 30 });
  await expect(tab).toContainText("Importing · 57%");
  await expect(tab).toContainText("30 of 58 emails");

  await tab.getByRole("button", { name: "Pause import" }).click();
  await expect(tab).toContainText("Import paused");
  expect(await order(page)).toContain("import_pause");
  await tab.getByRole("button", { name: "Resume import" }).click();
  await expect(tab).toContainText("Importing · 57%");
});

test("the report lists an email that wasn't imported, and saves it", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  await page.getByRole("button", { name: "Minimize", exact: true }).first().click();
  const tab = page.locator("[data-import-tab]");
  await expect(tab).toBeVisible();

  await progress(page, {
    state: "done",
    done: 60,
    skipped: 1,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  // An email wasn't imported: no Close on the tab, the report waits.
  await expect(tab).toContainText("Import finished");
  await expect(tab).toContainText("1 email not imported");
  await expect(tab.getByRole("button", { name: "Close" })).toHaveCount(0);

  await tab.getByTitle("Show the import").click();
  const report = page.getByRole("dialog", { name: /60 of 61 emails imported/ });
  await expect(report).toBeVisible();
  await expect(report.getByText("Too large: ")).toBeVisible();
  // In the narrowest window the table scrolls sideways: Save stays in reach.
  await page.setViewportSize({ width: 420, height: 700 });
  const save = report.getByRole("button", { name: /Save “Scans from the open house”/ });
  const table = report.getByRole("table", { name: "Emails not imported" });
  await table.hover();
  await page.mouse.wheel(600, 0);
  await expect(save).toBeInViewport();
  await save.click();
  await expect(
    page.getByText("Saved to Downloads as “Scans from the open house.eml”"),
  ).toBeVisible();
  expect(await order(page)).toContain("import_save_email 7");

  await report.getByRole("button", { name: "Done" }).click();
  await expect(report).toBeHidden();
  await expect(tab).toBeHidden();
  expect(await order(page)).toContain("import_dismiss");
});

test("stopping a paused import shows its report", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  await going.getByRole("button", { name: "Pause" }).click();
  await expect(going.getByRole("button", { name: "Resume" })).toBeVisible();

  await going.getByRole("button", { name: "Stop import…" }).click();
  const confirm = page.getByRole("dialog", { name: "Stop the import?" });
  await expect(confirm).toBeVisible();
  // Escape closes the question only, not the sheet under it.
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(going).toBeVisible();

  await going.getByRole("button", { name: "Stop import…" }).click();
  await confirm.getByRole("button", { name: "Stop import" }).click();
  // Rust sends no event for a paused import: the sheet reads it again.
  await expect(
    page.getByRole("dialog", { name: /^Import stopped: 0 of 61 emails imported/ }),
  ).toBeVisible();
});

test("an event that comes before Import's answer isn't undone by it", async ({ page }) => {
  const sheet = await openImport(page, "&importEarly");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  await expect(going.getByText("9 MB of 100 MB done")).toBeVisible();
  await expect(going).toContainText("3 of 61 emails");
});

test("picking the same export again reads it again", async ({ page }) => {
  const sheet = await openImport(page);
  const reads = async () => (await order(page)).filter((o) => o === "import_preview").length;
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await expect(sheet.getByText("Fernhill", { exact: true })).toBeVisible();
  expect(await reads()).toBe(1);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await expect.poll(reads).toBe(2);
});

test("an event after Done doesn't bring the import back", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  await progress(page, {
    state: "done",
    done: 61,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  const report = page.getByRole("dialog", { name: /61 of 61 emails imported/ });
  await report.getByRole("button", { name: "Done" }).click();
  await expect(report).toBeHidden();
  // The harness still holds the import: a late event about it.
  await progress(page, { done: 61 });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(page.locator("[data-import-tab]")).toHaveCount(0);
});

/** Two frames: React has drawn what the last answer or event changed. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const ENDED = { state: "done", done: 61, bytesDone: 100_000_000, current: null };

test("a status read answered after the import ended doesn't undo its end", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(
    "/tests/browser/harness.html?mode=shell&importEvents&importRunning&importHeld=status",
  );
  await expect(page.getByRole("button", { name: "New message" })).toBeEnabled();
  // The read at start is held, as it stood (running); the end comes first.
  const tab = page.locator("[data-import-tab]");
  await expect(async () => {
    await progress(page, { ...ENDED, finishedAt: Date.now() });
    await expect(tab).toContainText("Import finished", { timeout: 500 });
  }).toPass();
  await page.evaluate(() =>
    (window as unknown as { __releaseImport: () => void }).__releaseImport(),
  );
  await expect.poll(() => order(page)).toContain("import_status answered");
  await frames(page);
  await expect(tab).toContainText("Import finished");
});

test("Import's answer after Done doesn't bring the import back", async ({ page }) => {
  const sheet = await openImport(page, "&importHeld=start");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  // The answer waits; the import's end comes first, and Done closes it.
  await progress(page, { ...ENDED, finishedAt: Date.now() });
  const report = page.getByRole("dialog", { name: /61 of 61 emails imported/ });
  await report.getByRole("button", { name: "Done" }).click();
  await expect(report).toBeHidden();
  await page.evaluate(() =>
    (window as unknown as { __releaseImport: () => void }).__releaseImport(),
  );
  await expect.poll(() => order(page)).toContain("import_start answered");
  await frames(page);
  await expect(page.locator("[data-import-tab]")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a mailbox of only emails too large for Gmail can still go on, to the report", async ({
  page,
}) => {
  const sheet = await openImport(page, "&importTooLarge");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await expect(sheet.getByText("2 over 150 MB, will be skipped")).toBeVisible();
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect
    .poll(async () => (await order(page)).some((o) => o.startsWith("import_start ")))
    .toBe(true);
});
