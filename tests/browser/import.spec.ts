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
  // Fernhill (after the header's checkbox for all of them).
  await mailboxes.getByRole("checkbox").nth(4).uncheck();
  await sheet.getByRole("button", { name: "Import 57 emails" }).click();

  const started = (await order(page)).find((o) => o.startsWith("import_start "));
  expect(JSON.parse(started!.slice("import_start ".length))).toEqual({
    accountId: 1,
    mailboxes: [["Inbox"], ["Inbox", "Receipts"], ["Inbox", "Clients"]],
    options: { labels: "flat", topToInbox: true, markRead: false },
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

test("a mailbox in parts goes to one place; exports beside it and still running are offered", async ({
  page,
}) => {
  const sheet = await openImport(page, "&importParts");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const mailboxes = sheet.getByRole("group", { name: "Mailboxes" });
  // Mark as read starts off.
  await expect(
    sheet.getByRole("checkbox", { name: "Mark imported emails as read" }),
  ).not.toBeChecked();
  // Mail's second part of the Inbox shows as the Inbox, part 2, and goes
  // to Gmail's Inbox too.
  await expect(mailboxes.getByText("part 2", { exact: true })).toBeVisible();
  await expect(mailboxes.getByText("Inbox 2")).toBeHidden();
  await expect(mailboxes.getByText("Inbox", { exact: true })).toHaveCount(4);
  await expect(
    sheet.getByText(
      "Mail is still exporting 1 mailbox. Choose the folder again when it’s done to include it.",
    ),
  ).toBeVisible();
  await expect(sheet.getByText("2 more mailboxes are in the same folder.")).toBeVisible();

  const previews = async () => (await order(page)).filter((o) => o.startsWith("import_preview"));
  const picked = "import_preview /Users/x/Desktop/Exported Mail/Inbox.mbox";
  // Check again reads the same pick.
  await sheet.getByRole("button", { name: "Check again" }).click();
  await expect.poll(previews).toEqual([picked, picked]);
  await expect(mailboxes.getByText("part 2", { exact: true })).toBeVisible();
  // Add all reads the folder it's in, and lists that folder's mailboxes.
  await sheet.getByRole("button", { name: "Add all" }).click();
  await expect
    .poll(previews)
    .toEqual([picked, picked, "import_preview /Users/x/Desktop/Exported Mail"]);
  await expect(mailboxes.getByText("Fernhill", { exact: true })).toBeVisible();
  await expect(mailboxes.getByText("part 2", { exact: true })).toHaveCount(0);
  await expect(sheet.getByText("2 more mailboxes are in the same folder.")).toHaveCount(0);
});

test("Check again keeps the mailboxes left out, and Import leaves them out", async ({ page }) => {
  const sheet = await openImport(page, "&importParts");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const mailboxes = sheet.getByRole("group", { name: "Mailboxes" });
  // The header's checkbox, then the Inbox and its part 2.
  const part = mailboxes.getByRole("checkbox").nth(2);
  await part.uncheck();
  await sheet.getByRole("button", { name: "Check again" }).click();
  await expect
    .poll(async () => (await order(page)).filter((o) => o.startsWith("import_preview")).length)
    .toBe(2);
  await expect(part).not.toBeChecked();
  await expect(mailboxes.getByRole("checkbox").nth(1)).toBeChecked();
  await sheet.getByRole("button", { name: /^Import \d/ }).click();
  const started = (await order(page)).find((o) => o.startsWith("import_start "));
  expect(JSON.parse(started!.slice("import_start ".length)).mailboxes).toEqual([["Inbox"]]);
});

test("counting an export's emails shows a bar that keeps still with less motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const sheet = await openImport(page, "&importHeld=preview");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const bar = sheet.getByRole("progressbar", { name: "Counting the emails" });
  await expect(bar).toBeVisible();
  expect(
    await bar.evaluate((el) => (el as HTMLElement).getAnimations({ subtree: true }).length),
  ).toBe(0);
  await page.evaluate(() =>
    (window as unknown as { __releaseImport: () => void }).__releaseImport(),
  );
  await expect(bar).toHaveCount(0);
  await expect(sheet.getByText("Fernhill", { exact: true })).toBeVisible();
});

test("the header's checkbox chooses all mailboxes or none", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const mailboxes = sheet.getByRole("group", { name: "Mailboxes" });
  const all = mailboxes.getByRole("checkbox", { name: "All mailboxes" });
  await expect(all).toBeChecked();

  // One left out: the header shows a dash, and choosing it again takes all.
  await mailboxes.getByRole("checkbox").nth(2).uncheck();
  await expect(all).not.toBeChecked();
  expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(true);
  await all.click();
  await expect(all).toBeChecked();
  expect(await all.evaluate((el) => (el as HTMLInputElement).indeterminate)).toBe(false);
  await expect(sheet.getByRole("button", { name: "Import 60 emails" })).toBeVisible();

  // All chosen: it leaves every one out, and there's nothing to import.
  await all.click();
  for (const box of await mailboxes.getByRole("checkbox").all())
    await expect(box).not.toBeChecked();
  await expect(sheet.getByRole("button", { name: /^Import/ })).toBeDisabled();
});

test("a long list scrolls on its own, with the controls around it in view", async ({ page }) => {
  const sheet = await openImport(page, "&importMany");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  const mailboxes = sheet.getByRole("group", { name: "Mailboxes" });
  const last = mailboxes.getByText("Folder 60", { exact: true }).first();
  await expect(mailboxes.getByText("Folder 1", { exact: true }).first()).toBeVisible();
  const choose = sheet.getByRole("button", { name: "Choose…" });
  const all = mailboxes.getByRole("checkbox", { name: "All mailboxes" });
  const flat = sheet.getByRole("radio", { name: "Flat" });
  const importButton = sheet.getByRole("button", { name: /^Import \d/ });
  for (const control of [choose, all, flat, importButton]) await expect(control).toBeInViewport();
  await expect(last).not.toBeInViewport();

  // Scrolled to its end, the list's last row shows and nothing else moved.
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  for (const control of [choose, all, flat, importButton]) await expect(control).toBeInViewport();
});

test("a test run says so on the sheet, and a real one doesn't", async ({ page }) => {
  const line = "Test run: emails are read and counted, but nothing is sent to Gmail.";
  const sheet = await openImport(page, "&importTestRun");
  await expect(sheet.getByRole("status").filter({ hasText: line })).toBeVisible();
  // And while it runs.
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d/ }).click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  await expect(going.getByRole("status").filter({ hasText: line })).toBeVisible();

  const real = await openImport(page);
  await expect(real.getByRole("button", { name: "Choose…" })).toBeVisible();
  await expect(real.getByText(line)).toHaveCount(0);
});

test("an import kept as a test run says so, though the app wasn't started for one", async ({
  page,
}) => {
  await page.goto(
    "/tests/browser/harness.html?mode=shell&importEvents&importRunning&importStoredTestRun",
  );
  const tab = page.locator("[data-import-tab]");
  await expect(tab).toContainText("Test run · Importing");
  await tab.locator("button").first().click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  await expect(
    going
      .getByRole("status")
      .filter({ hasText: "Test run: emails are read and counted, but nothing is sent to Gmail." }),
  ).toBeVisible();
  // The mailbox under way reads as in a real import; the banner says
  // nothing is sent.
  await expect(going.getByText("Uploading", { exact: true }).first()).toBeVisible();
  await going.getByRole("button", { name: "Stop import…" }).click();
  const confirm = page.getByRole("dialog", { name: "Stop the import?" });
  await expect(confirm).toContainText(
    "This is a test run: nothing has been sent to Gmail, and nothing will be.",
  );
  await confirm.getByRole("button", { name: "Cancel" }).click();

  // Its report says what was checked, and nothing about Gmail retrying.
  await progress(page, {
    state: "done",
    done: 60,
    skipped: 0,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  const report = page.getByRole("dialog", { name: "60 of 61 emails checked" });
  await expect(report).toBeVisible();
  await expect(report).toContainText("nothing was sent");
  await expect(report.getByText(/retried until they were imported/)).toHaveCount(0);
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
  const reads = async () =>
    (await order(page)).filter((o) => o.startsWith("import_preview")).length;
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

test("the steps for exporting from Mail open in place", async ({ page }) => {
  const sheet = await openImport(page);
  // With one account there's none to pick: the sheet starts on Choose…,
  // not on the link before it.
  await expect(sheet.getByRole("button", { name: "Choose…" })).toBeFocused();
  // It says what it reads: Apple Mail's exports, for now.
  await expect(sheet.getByText("Apple Mail (.mbox)", { exact: true })).toBeVisible();
  const how = sheet.getByRole("button", { name: "How to export" });
  await expect(how).toHaveAttribute("aria-expanded", "false");
  // It names the steps only while they're there.
  await expect(how).not.toHaveAttribute("aria-controls");
  await expect(sheet.getByRole("list")).toHaveCount(0);
  await how.click();
  const hide = sheet.getByRole("button", { name: "Hide steps" });
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  await expect(hide).toHaveAttribute("aria-controls", "import-steps");
  await expect(sheet.locator("#import-steps li")).toHaveCount(3);
  await hide.click();
  await expect(sheet.locator("#import-steps")).toHaveCount(0);
});

test("Hide done hides finished mailboxes, and one finishing after it leaves on its own", async ({
  page,
}) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  const list = going.getByRole("list", { name: "Mailboxes" });
  await expect(list.getByRole("listitem")).toHaveCount(4);
  // Nothing done yet: nothing to hide.
  await expect(going.getByRole("button", { name: "Hide done" })).toHaveCount(0);

  const mailboxes = (done: number[]) =>
    [40, 12, 6, 3].map((emails, i) => ({
      path: [
        ["Inbox"],
        ["Inbox", "Receipts"],
        ["Inbox", "Clients"],
        ["Inbox", "Clients", "Fernhill"],
      ][i],
      label: null,
      emails,
      done: done.includes(i) ? emails : 0,
      skipped: 0,
    }));
  await progress(page, { done: 40, mailboxes: mailboxes([0]) });
  await expect(going.getByText("1 of 4 done")).toBeVisible();
  await going.getByRole("button", { name: "Hide done" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByText("Inbox", { exact: true })).toHaveCount(0);
  const show = going.getByRole("button", { name: "Show 1 done" });
  await expect(show).toBeVisible();

  // Receipts finishes while done ones are hidden: it stays a moment, marked
  // to leave, rather than vanishing under the pointer.
  await progress(page, { done: 52, mailboxes: mailboxes([0, 1]) });
  const receipts = list.getByRole("listitem").filter({ hasText: "Receipts" });
  await expect(receipts).toHaveClass(/import-row-leaving/);
  // Then it goes by itself.
  await expect(receipts).toBeHidden();

  // Minimized and opened again, done ones are still hidden. Clients
  // finishes while the sheet is closed.
  await page.getByRole("button", { name: "Minimize", exact: true }).first().click();
  await expect(going).toBeHidden();
  await progress(page, { done: 58, mailboxes: mailboxes([0, 1, 2]) });
  // Every mailbox row the list shows, recorded from the page's changes,
  // rows taken out again too: in development React runs the sheet's
  // closing cleanup once as it opens, which takes a row shown by mistake
  // out again before anything else can look.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __rowsSeen: string[] }).__rowsSeen = seen;
    const note = (node: Node) => {
      if (!(node instanceof Element)) return;
      const rows = node.matches("li") ? [node] : [...node.querySelectorAll("li")];
      for (const li of rows)
        if (li.closest('[aria-label="Mailboxes"]') || node.matches("li"))
          seen.push(li.textContent ?? "");
    };
    new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach(note);
        r.removedNodes.forEach(note);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator("[data-import-tab]").getByTitle("Show the import").click();
  await expect(going).toBeVisible();
  const rowsSeen = await page.evaluate(
    () => (window as unknown as { __rowsSeen: string[] }).__rowsSeen,
  );
  expect(rowsSeen.length).toBeGreaterThan(0);
  expect(rowsSeen.filter((text) => text.includes("Clients"))).toEqual([]);
  await expect(list.getByText("Inbox", { exact: true })).toHaveCount(0);
  // Receipts, which left while it was open, doesn't come back to leave
  // again, and Clients, which finished while it was closed, never showed.
  // (Counted in the page, hidden rows too: a row that left again would stay
  // there, hidden.)
  await expect(list.locator("li").filter({ hasText: "Receipts" })).toHaveCount(0);
  await going.getByRole("button", { name: "Show 3 done" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list.locator(".import-row-leaving")).toHaveCount(0);
  await expect(going.getByRole("button", { name: "Hide done" })).toBeVisible();
});

test("the report says how many emails are in Gmail when some were copies", async ({ page }) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  await progress(page, {
    state: "done",
    done: 61,
    inGmail: 59,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  const report = page.getByRole("dialog", { name: /61 of 61 emails imported/ });
  await expect(report).toContainText("In Gmail as 59 emails: 2 were copies of another.");
  await expect(report).toContainText(
    "Gmail groups emails into conversations by default, so its list shows fewer.",
  );
});

test("an email with no sender can be imported anyway, after a confirm", async ({ page }) => {
  const sheet = await openImport(page, "&importNoSender");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  await progress(page, {
    state: "done",
    done: 59,
    skipped: 2,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  const report = page.getByRole("dialog", { name: /59 of 61 emails imported/ });
  await expect(report.getByText("No sender", { exact: true })).toBeVisible();
  // Only the email with no sender offers it; the one too large doesn't.
  await expect(report.getByRole("button", { name: /anyway$/ })).toHaveCount(1);
  await report.getByRole("button", { name: "Import “Minutes from Tuesday” anyway" }).click();
  const confirm = page.getByRole("dialog", { name: "Import with an unknown sender?" });
  await expect(confirm).toContainText("“Unknown sender”");
  await confirm.getByRole("button", { name: "Import", exact: true }).click();
  await expect.poll(() => order(page)).toContain("import_with_stand_in 8");
  // The import runs again for that email, then its report comes back
  // with only the email still not imported.
  await expect(page.getByRole("dialog", { name: /Importing into/ })).toBeVisible();
  await progress(page, { state: "done", done: 60, skipped: 1, finishedAt: Date.now() });
  const after = page.getByRole("dialog", { name: /60 of 61 emails imported/ });
  await expect(after.getByText("Too large: ")).toBeVisible();
  await expect(after.getByText("No sender", { exact: true })).toHaveCount(0);
  await expect(after.getByRole("button", { name: /anyway$/ })).toHaveCount(0);
});

test("a test run's report doesn't offer to import an email anyway", async ({ page }) => {
  const sheet = await openImport(page, "&importNoSender&importTestRun");
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  await progress(page, {
    state: "done",
    done: 59,
    skipped: 2,
    bytesDone: 100_000_000,
    current: null,
    finishedAt: Date.now(),
  });
  const report = page.getByRole("dialog", { name: /59 of 61 emails checked/ });
  await expect(report.getByText("No sender", { exact: true })).toBeVisible();
  await expect(report.getByRole("button", { name: /anyway$/ })).toHaveCount(0);
});

test("no mailbox shows as done until the export has been read through, paused too", async ({
  page,
}) => {
  const sheet = await openImport(page);
  await sheet.getByRole("button", { name: "Choose…" }).click();
  await sheet.getByRole("button", { name: /^Import \d+ emails$/ }).click();
  const going = page.getByRole("dialog", { name: /Importing into/ });
  const list = going.getByRole("list", { name: "Mailboxes" });
  // Paused while reading: the first mailbox counted so far, the others
  // not reached (no emails yet).
  const counted = (emails: number[]) =>
    [["Inbox"], ["Inbox", "Receipts"], ["Inbox", "Clients"], ["Inbox", "Clients", "Fernhill"]].map(
      (path, i) => ({ path, label: null, emails: emails[i] ?? 0, done: 0, skipped: 0 }),
    );
  for (const state of ["preparing", "paused"]) {
    await progress(page, {
      state,
      prepared: false,
      pauseReason: state === "paused" ? "asked" : null,
      current: null,
      mailboxes: counted([40]),
    });
    await expect(going.getByText("0 of 4 done")).toBeVisible();
    await expect(list.getByText("Done", { exact: true })).toHaveCount(0);
    await expect(going.getByRole("button", { name: "Hide done" })).toHaveCount(0);
  }
  // Read through: an empty mailbox is done.
  await progress(page, { state: "paused", prepared: true, mailboxes: counted([40, 12, 6, 0]) });
  await expect(going.getByText("1 of 4 done")).toBeVisible();
});

test("with several accounts the sheet starts on the account to import into", async ({ page }) => {
  const sheet = await openImport(page, "&accounts=2");
  await expect(sheet.getByRole("combobox", { name: "Account" })).toBeFocused();
});
