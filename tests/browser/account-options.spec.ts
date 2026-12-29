import { expect, type Page, test } from "@playwright/test";

/**
 * Settings → Accounts: each account's own switches. What Rust does with
 * them is tested there (`mail::notify::allowed`).
 */
test("notifications turn off for one account, and dim when they're off for all", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&accounts=2");
  await page.getByRole("button", { name: "Settings" }).click();
  const section = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await section("Accounts");
  const work = page.getByRole("switch", { name: "Notifications for alex@northwind.example" });
  const other = page.getByRole("switch", { name: /^Notifications for (?!alex@northwind)/ });
  await expect(work).toBeChecked();
  await work.click();
  await expect(work).not.toBeChecked();
  await expect(other).toBeChecked();
  expect(
    await page.evaluate(() =>
      ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
        c.startsWith("account_set_notifications"),
      ),
    ),
  ).toEqual(["account_set_notifications:2:false"]);

  await section("Notifications");
  await page.getByRole("switch", { name: "Notify me about new mail" }).click();
  await section("Accounts");
  await expect(work).toBeDisabled();
  await expect(other).toBeDisabled();
  await expect(page.getByText("Off for all accounts in Settings → Notifications.")).toHaveCount(2);
});

/**
 * What an account left out does to the lists and the Dock badge is tested
 * in Rust (`an_account_left_out_of_all_accounts`); the sidebar adds its
 * counts up itself.
 */
test("an account left out of All accounts keeps its own folders", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&accounts=2&nudges=1&syncEvents=1");
  const nav = page.getByRole("navigation").first();
  const toReply = nav.getByRole("button", { name: /^To Reply/ });
  await expect(toReply).toHaveCount(2);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const work = page.getByRole("switch", { name: "Show alex@northwind.example in All accounts" });
  const own = page.getByRole("switch", { name: /^Show (?!alex@northwind).* in All accounts$/ });
  await expect(work).toBeEnabled();
  await own.click();
  await expect(own).not.toBeChecked();
  // The only one left there can't be taken out too.
  await expect(work).toBeDisabled();
  await expect(page.getByText("All accounts needs at least one account.")).toHaveCount(1);

  // A clicked notification of its mail opens its own Inbox, not All Inboxes.
  await page.evaluate(() =>
    (window as unknown as { __openNotified: (id: number) => Promise<void> }).__openNotified(98_765),
  );
  await expect(own).toHaveCount(0);
  await expect(toReply).toHaveCount(1);
  const inboxes = nav.getByRole("button", { name: /^(All Inboxes|Inbox)/ });
  await expect(inboxes.first()).not.toHaveAttribute("aria-current");
  await expect(nav.locator("[aria-current]")).toHaveText(/^Inbox/);
});

/**
 * What an account that's off is left out of is tested in Rust
 * (`an_account_turned_off`), and that nothing is asked of Google for it
 * (`an_account_that_is_off_reaches_google_with_nothing`).
 */
test("an account turned off is only in Settings, after what was being sent", async ({ page }) => {
  await page.clock.install();
  // `&nudges=1` answers with every setting, which the Privacy page reads.
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&accounts=2&nudges=1");
  const calls = () =>
    page.evaluate(() =>
      ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
        /^(message_send|account_set_active)/.test(c),
      ),
    );
  const nav = page.getByRole("navigation").first();
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  await expect(nav.getByText("All accounts")).toBeVisible();

  // One of its own folders is open, with a reply still in Undo send's wait.
  await nav.getByRole("button", { name: /^Sent/ }).nth(1).click();
  await expect(rows.first()).toBeVisible();
  await rows.first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Sounds good.");
  await expect(editor).toContainText("Sounds good.");
  // Stopped, so Undo send's wait can't run out before it's looked at. A
  // minute on, as a slow runner can take longer than a moment to stop it.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("status").filter({ hasText: "Sending…" })).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const own = page.getByRole("switch", { name: /^Use (?!alex@northwind)/ });
  const work = page.getByRole("switch", { name: "Use alex@northwind.example" });
  await own.click();
  // Enough for the page to show it, well short of the wait.
  await page.clock.runFor(200);
  await expect(page.getByText("Finishing what’s still being sent or changed…")).toBeVisible();
  expect(await calls()).toEqual([]);
  await page.clock.fastForward(5000);
  await page.clock.resume();
  await expect(own).not.toBeChecked();
  expect(await calls()).toEqual(["message_send", "account_set_active:1:false"]);

  // Still here, with its other switches dimmed; the other one has to stay on.
  await expect(
    page.getByRole("switch", { name: /^Notifications for (?!alex@northwind)/ }),
  ).toBeDisabled();
  await expect(
    page.getByRole("switch", { name: /^Show (?!alex@northwind).* in All/ }),
  ).toBeDisabled();
  await expect(work).toBeDisabled();
  await page.getByRole("button", { name: "Privacy", exact: true }).click();
  await expect(page.getByText("An account that’s off isn’t synced")).toBeVisible();

  // And nowhere else: one account is left, with no All accounts.
  await page.keyboard.press("Escape");
  await expect(nav.getByRole("button", { name: /^Inbox/ })).toHaveCount(1);
  await expect(nav.getByText("All accounts")).toHaveCount(0);
  await expect(nav.locator("[aria-current]")).toHaveText(/^Inbox/);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  await own.click();
  await expect(own).toBeChecked();
  await expect(work).toBeEnabled();
});

const TWO = "/tests/browser/harness.html?mode=shell&rows=3&accounts=2";
const ownSwitch = (page: Page) => page.getByRole("switch", { name: /^Use (?!alex@northwind)/ });
const turnedOff = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
      c.startsWith("account_set_active"),
    ),
  );

async function openAccounts(page: Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(ownSwitch(page)).toBeVisible();
}

/** Opens the first conversation of the first account's own Sent folder. */
async function openOwn(page: Page) {
  const nav = page.getByRole("navigation").first();
  await nav.getByRole("button", { name: /^Sent/ }).nth(1).click();
  const row = page.getByRole("option").first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
}

async function writeReply(page: Page) {
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Sounds good.");
  await expect(editor).toContainText("Sounds good.");
  return editor;
}

test("an account stays on while a change made offline waits", async ({ page, context }) => {
  await page.goto(`${TWO}&network=app`);
  // Settings loads its code the first time, which needs the connection here.
  await openAccounts(page);
  await page.keyboard.press("Escape");
  await openOwn(page);
  await context.setOffline(true);
  await page.keyboard.press("s");
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(page.getByText(/^Still on: Changes to its mail/)).toBeVisible();
  await expect(ownSwitch(page)).toBeChecked();
  expect(await turnedOff(page)).toEqual([]);

  await context.setOffline(false);
  await expect(async () => {
    await ownSwitch(page).click();
    await expect(ownSwitch(page)).not.toBeChecked({ timeout: 1000 });
  }).toPass();
  expect(await turnedOff(page)).toEqual(["account_set_active:1:false"]);
});

test("an account stays on when a draft of its can't be saved", async ({ page }) => {
  await page.goto(`${TWO}&draftsave=fail`);
  await openOwn(page);
  const editor = await writeReply(page);
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(page.getByText(/^Still on: A draft couldn’t be saved/)).toBeVisible();
  await expect(ownSwitch(page)).toBeChecked();
  expect(await turnedOff(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(editor).toContainText("Sounds good.");
});

test("turning an account off closes its conversation and its saved reply", async ({ page }) => {
  await page.goto(TWO);
  await openOwn(page);
  const editor = await writeReply(page);
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(ownSwitch(page)).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("option").first()).toBeVisible();
  // The reader slides closed, its last conversation still drawn.
  const reader = page.locator(".panel-slide-content.from-right");
  await expect(reader).toHaveAttribute("data-open", "false");
  await expect(page.getByRole("option", { selected: true })).toHaveCount(0);
  await expect(editor).toHaveCount(0);
});

test("the last notification clicked is the one that opens", async ({ page }) => {
  await page.goto(`${TWO}&syncEvents=1`);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const own = page.getByRole("switch", { name: /^Show (?!alex@northwind).* in All accounts$/ });
  await own.click();
  await expect(own).not.toBeChecked();
  type W = {
    __holdThreads?: boolean;
    __releaseThreads?: () => void;
    __askedThreads?: number[];
    __openNotified: (id: number) => Promise<void>;
  };
  const asked = (id: number) =>
    page.evaluate(
      (t) => ((window as unknown as W).__askedThreads ?? []).filter((a) => a === t).length,
      id,
    );
  // The first one's account is looked up slowly; the second comes meanwhile.
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__holdThreads = true;
    return w.__openNotified(98_765);
  });
  await expect.poll(() => asked(98_765)).toBe(1);
  await page.evaluate(() => (window as unknown as W).__openNotified(98_766));
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await expect.poll(() => asked(98_766)).toBeGreaterThan(1);
  const again = await page.evaluate(async () => {
    const w = window as unknown as W;
    w.__releaseThreads!();
    const before = w.__askedThreads!.length;
    // A few frames for the late answer to act, if it were going to.
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    return w.__askedThreads!.slice(before);
  });
  // Opened, it would be asked for again by the reader.
  expect(again).toEqual([]);
});

test("what's written while an account is turning off is saved first", async ({ page }) => {
  await page.goto(TWO);
  await openOwn(page);
  type W = { __holdChanges: () => void; __releaseChanges: () => void; __order?: string[] };
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  await page.keyboard.press("s");
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(page.getByText("Finishing what’s still being sent or changed…")).toBeVisible();
  await page.keyboard.press("Escape");
  const editor = await writeReply(page);
  await page.evaluate(() => (window as unknown as W).__releaseChanges());
  await expect(editor).toHaveCount(0);
  const order = await page.evaluate(() =>
    ((window as unknown as W).__order ?? []).filter((c) =>
      /^(draft_save|account_set_active)/.test(c),
    ),
  );
  expect(order).toEqual(["draft_save", "account_set_active:1:false"]);
});

test("a refused switch leaves the reply open", async ({ page }) => {
  await page.goto(TWO);
  await openOwn(page);
  const editor = await writeReply(page);
  await page.evaluate(() => {
    (window as unknown as { __failSwitch: boolean }).__failSwitch = true;
  });
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(page.getByText(/^Still on: /)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toContainText("Sounds good.");
});

test("a notification from an account that's off changes nothing", async ({ page }) => {
  await page.goto(`${TWO}&syncEvents=1`);
  await openAccounts(page);
  await ownSwitch(page).click();
  await expect(ownSwitch(page)).not.toBeChecked();
  type W = { __askedThreads?: number[]; __openNotified: (id: number) => Promise<void> };
  await page.evaluate(() => (window as unknown as W).__openNotified(98_765));
  await expect
    .poll(() => page.evaluate(() => (window as unknown as W).__askedThreads ?? []))
    .toContain(98_765);
  await page.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
  await expect(ownSwitch(page)).toBeVisible();
});
