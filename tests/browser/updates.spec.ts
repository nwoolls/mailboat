import { expect, test } from "@playwright/test";
import brand from "../../brand.json" with { type: "json" };

/**
 * Updating the app (Milestone 15): Settings → About says where it stands, a
 * check finds a version, and a notice at the top right offers it. "Later" puts
 * the notice off but not the About row; installing shows its progress; a
 * failure says why and keeps the update on offer. What's new shows a
 * version's page in a sheet (the notice's, or Settings → About's).
 */
const open = (query: string) => `/tests/browser/harness.html?mode=updates&${query}`;

type Order = { __order?: string[] };
const order = (page: import("@playwright/test").Page) =>
  page.evaluate(() => (window as unknown as Order).__order ?? []);

test("a check finds an update, the notice offers it, and Later puts the notice off", async ({
  page,
}) => {
  await page.goto(open("update=found"));
  const row = page.getByText("Not checked yet in this session.");
  await expect(row).toBeVisible();
  await expect(page.getByText("Version 0.1.0")).toBeVisible();
  await expect(page.getByRole("status", { name: "Update available" })).toHaveCount(0);

  await page.getByRole("button", { name: "Check for updates" }).click();

  // About says so, and its button becomes the install button.
  await expect(page.getByText("Version 0.2.0 is available.")).toBeVisible();
  const notice = page.getByRole("status", { name: "Update available" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("0.2.0");

  // Later hides the notice, not the About row.
  await notice.getByRole("button", { name: "Later" }).click();
  await expect(notice).toBeHidden();
  await expect(page.getByText("Version 0.2.0 is available.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Install and restart" })).toBeVisible();
});

test("the notice's What's new shows the offered version's page, with Later", async ({ page }) => {
  await page.goto(open("update=found"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  const notice = page.getByRole("status", { name: "Update available" });
  await notice.getByRole("button", { name: "What’s new" }).click();

  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.2.0` });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Ready to install. You have 0.1.0.");
  const frame = sheet.locator("iframe");
  await expect(frame).toHaveAttribute("src", "/tests/browser/fixtures/whats-new.html");
  // No scripts and no same-origin access; links may open (in the browser).
  await expect(frame).toHaveAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
  await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(
    page.frameLocator("dialog iframe").getByRole("heading", { name: /What's new/ }),
  ).toBeVisible();
  const calls = await order(page);
  expect(calls).toContain("whats_new_page 0.2.0");
  expect(calls).not.toContain("update_install");

  // Later closes the sheet and puts the notice off, as the notice's own does.
  await sheet.getByRole("button", { name: "Later" }).click();
  await expect(sheet).toBeHidden();
  await expect(notice).toBeHidden();
  await expect(page.getByText("Version 0.2.0 is available.")).toBeVisible();
});

test("Install and restart in the sheet installs, with the progress in the notice", async ({
  page,
}) => {
  await page.goto(open("update=found"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  const notice = page.getByRole("status", { name: "Update available" });
  await notice.getByRole("button", { name: "What’s new" }).click();
  const sheet = page.getByRole("dialog", { name: /What’s new in/ });
  await sheet.getByRole("button", { name: "Install and restart" }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => order(page)).toContain("update_install");
  await expect(notice.getByRole("progressbar")).toBeVisible();
});

test("Settings → About shows what's new in the running version", async ({ page }) => {
  await page.goto(open("update=none"));
  await page.getByRole("button", { name: "What’s new in 0.1.0" }).click();
  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.1.0` });
  await expect(sheet).toContainText("You have 0.1.0.");
  await expect(sheet.locator("iframe")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Install and restart" })).toHaveCount(0);
  expect(await order(page)).toContain("whats_new_page 0.1.0");

  // Open in browser hands the page's address to the browser.
  await sheet.getByRole("button", { name: "Open in browser" }).click();
  await expect
    .poll(() => order(page))
    .toContain("link_open /tests/browser/fixtures/whats-new.html");

  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(sheet).toBeHidden();

  // Esc closes it too.
  await page.getByRole("button", { name: "What’s new in 0.1.0" }).click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("the first start after an update opens the running version's page by itself", async ({
  page,
}) => {
  await page.goto(open("update=none&start=page"));
  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.1.0` });
  await expect(sheet).toBeVisible();
  // The page the app already found, not asked for again.
  await expect(sheet.locator("iframe")).toHaveAttribute(
    "src",
    "/tests/browser/fixtures/whats-new.html",
  );
  await expect(sheet.getByRole("button", { name: "Install and restart" })).toHaveCount(0);
  // Shown, so the app records it.
  // Said once the sheet is on screen, not before.
  await expect.poll(() => order(page)).toContain("whats_new_shown open");
  const calls = await order(page);
  expect(calls).not.toContain("whats_new_shown closed");
  expect(calls.indexOf("whats_new_at_start")).toBeLessThan(calls.indexOf("whats_new_shown open"));
  expect(calls.filter((c) => c.startsWith("whats_new_page"))).toEqual([]);
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(sheet).toBeHidden();
});

test("the start's page keeps its frame when the running version arrives after it", async ({
  page,
}) => {
  await page.goto(open("update=none&start=page&appInfo=held"));
  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name}` });
  await expect(sheet).toBeVisible();
  const frame = await sheet.locator("iframe").elementHandle();
  await page.waitForFunction(
    () =>
      typeof (window as unknown as { __releaseAppInfo?: unknown }).__releaseAppInfo === "function",
  );
  await page.evaluate(() =>
    (window as unknown as { __releaseAppInfo: () => void }).__releaseAppInfo(),
  );
  await expect(
    page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.1.0` }),
  ).toBeVisible();
  // The same frame, not a new one loading the page again.
  expect(await frame!.evaluate((el) => el.isConnected)).toBe(true);
});

test("a start that owes no page opens nothing", async ({ page }) => {
  await page.goto(open("update=none"));
  await expect.poll(() => order(page)).toContain("whats_new_at_start");
  await expect(page.getByText("Version 0.1.0")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await order(page)).filter((c) => c.startsWith("whats_new_shown"))).toEqual([]);
});

test("the first start's page never replaces a sheet already open", async ({ page }) => {
  await page.goto(open("update=found&start=held"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page
    .getByRole("status", { name: "Update available" })
    .getByRole("button", { name: "What’s new" })
    .click();
  const offered = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.2.0` });
  await expect(offered).toBeVisible();
  await expect.poll(() => order(page)).toContain("whats_new_at_start");
  await page.evaluate(() => (window as unknown as { __releaseStart: () => void }).__releaseStart());
  // The start's answer has been handled once the next frame has painted.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(offered).toBeVisible();
  await expect(offered.getByRole("button", { name: "Install and restart" })).toBeVisible();
  // It still counts as shown: the person is reading What's new.
  await expect.poll(() => order(page)).toContain("whats_new_shown open");
});

test("a page that isn't there says so, with the release notes on GitHub", async ({ page }) => {
  await page.goto(open("update=none&page=missing"));
  await page.getByRole("button", { name: "What’s new in 0.1.0" }).click();
  const sheet = page.getByRole("dialog", { name: /What’s new in/ });
  await expect(sheet.getByRole("alert")).toHaveText("Couldn’t load what’s new");
  await expect(sheet.locator("iframe")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Open in browser" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Release notes in browser" }).click();
  await expect
    .poll(() => order(page))
    .toContain(`link_open ${brand.repository}/releases/tag/v0.1.0`);
});

test("Try again asks for the page again after it couldn't be reached", async ({ page }) => {
  await page.goto(open("update=none&page=failonce"));
  await page.getByRole("button", { name: "What’s new in 0.1.0" }).click();
  const sheet = page.getByRole("dialog", { name: /What’s new in/ });
  await expect(sheet).toContainText("Couldn’t load what’s new");
  await sheet.getByRole("button", { name: "Try again" }).click();
  await expect(sheet.locator("iframe")).toBeVisible();
  await expect(sheet).not.toContainText("Couldn’t load what’s new");
});

test("Open in browser says so when the browser can't be opened", async ({ page }) => {
  await page.goto(open("update=none&link=fail"));
  await page.getByRole("button", { name: "What’s new in 0.1.0" }).click();
  const sheet = page.getByRole("dialog", { name: /What’s new in/ });
  await sheet.getByRole("button", { name: "Open in browser" }).click();
  // In the sheet: a toast would sit behind the modal.
  await expect(sheet.getByRole("alert")).toContainText("Couldn’t open the page in your browser");
  await expect(sheet).toBeVisible();
});

test("a newer version offered while the sheet is open moves the sheet to it", async ({ page }) => {
  await page.goto(open("update=found&offerEvents=1"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page
    .getByRole("status", { name: "Update available" })
    .getByRole("button", { name: "What’s new" })
    .click();
  await expect(
    page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.2.0` }),
  ).toBeVisible();

  await page.evaluate(() =>
    (window as unknown as { __offerUpdate: (v: string) => Promise<void> }).__offerUpdate("0.3.0"),
  );
  // The sheet shows the version on offer now, so its buttons act on what's shown.
  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.3.0` });
  await expect(sheet).toBeVisible();
  await expect.poll(() => order(page)).toContain("whats_new_page 0.3.0");
  await sheet.getByRole("button", { name: "Later" }).click();
  await expect(sheet).toBeHidden();
  // Later put off the version shown: the notice is gone.
  await expect(page.getByRole("status", { name: "Update available" })).toHaveCount(0);
});

test("installing shows its progress in the notice", async ({ page }) => {
  await page.goto(open("update=found"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByRole("status", { name: "Update available" })).toBeVisible();
  await page.getByRole("button", { name: "Install and restart" }).first().click();

  // Even after Later, an install in progress stays on screen.
  const notice = page.getByRole("status", { name: "Update available" });
  await expect(notice.getByRole("progressbar")).toBeVisible();
  await expect(notice).toContainText("The app restarts when it’s done.");
  await expect(notice.getByRole("button", { name: "Install and restart" })).toHaveCount(0);
  // Nothing else can start meanwhile.
  await expect(page.getByRole("button", { name: "Check for updates" })).toBeDisabled();
});

test("a failed install says why and keeps the update on offer", async ({ page }) => {
  await page.goto(open("update=found&install=fail"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByRole("button", { name: "Install and restart" }).first().click();

  const notice = page.getByRole("status", { name: "Update available" });
  await expect(notice).toContainText("The update failed.");
  await expect(notice.getByRole("button", { name: "Install and restart" })).toBeVisible();
  await expect(
    page.getByText("Version 0.2.0 is available, but it couldn’t be installed: The update failed."),
  ).toBeVisible();
});

test("no update, and a check that fails, say so in About without a notice", async ({ page }) => {
  await page.goto(open("update=none"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByText("You have the latest version.")).toBeVisible();
  await expect(page.getByRole("status", { name: "Update available" })).toHaveCount(0);

  await page.goto(open("update=error"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByText(/Couldn’t reach the update server/)).toBeVisible();
  await expect(page.getByRole("status", { name: "Update available" })).toHaveCount(0);
});

test("installing first saves the message being written", async ({ page }) => {
  await page.goto(open("update=found&draft=1"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByRole("button", { name: "Install and restart" }).first().click();

  // The draft was saved (without waiting for its 2.5 seconds) before the install began.
  await expect.poll(async () => (await order(page)).includes("update_install")).toBe(true);
  const calls = await order(page);
  expect(calls.indexOf("draft_save")).toBeGreaterThanOrEqual(0);
  expect(calls.indexOf("draft_save")).toBeLessThan(calls.indexOf("update_install"));
});

test("a message that can't be saved stops the install and says why", async ({ page }) => {
  await page.goto(open("update=found&draft=1&draftsave=fail"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page.getByRole("button", { name: "Install and restart" }).first().click();

  const notice = page.getByRole("status", { name: "Update available" });
  await expect(notice).toContainText("Couldn’t save a message you’re writing");
  await expect(notice.getByRole("button", { name: "Install and restart" })).toBeVisible();
  // Nothing was installed.
  expect(await order(page)).not.toContain("update_install");
});

test("a look started after the sheet moved keeps its version, and Install waits", async ({
  page,
}) => {
  await page.goto(open("update=found&offerEvents=1"));
  await page.getByRole("button", { name: "Check for updates" }).click();
  await page
    .getByRole("status", { name: "Update available" })
    .getByRole("button", { name: "What’s new" })
    .click();
  await page.evaluate(() =>
    (window as unknown as { __offerUpdate: (v: string) => Promise<void> }).__offerUpdate("0.3.0"),
  );
  const sheet = page.getByRole("dialog", { name: `What’s new in ${brand.name} 0.3.0` });
  await expect(sheet).toContainText("Ready to install.");

  // A look starts and is held: the offer is no longer "available".
  await page.evaluate(() => {
    const w = window as unknown as { __holdCheck: boolean; __checkForUpdates: () => void };
    w.__holdCheck = true;
    void w.__checkForUpdates();
  });
  await expect(sheet.getByRole("button", { name: "Install and restart" })).toBeDisabled();
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toContainText("Ready to install.");
  await expect(page.getByRole("dialog", { name: /0\.2\.0/ })).toHaveCount(0);
});
