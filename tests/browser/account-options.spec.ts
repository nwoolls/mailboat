import { expect, test } from "@playwright/test";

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
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("status").filter({ hasText: "Sending…" })).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  const own = page.getByRole("switch", { name: /^Use (?!alex@northwind)/ });
  const work = page.getByRole("switch", { name: "Use alex@northwind.example" });
  await own.click();
  await expect(page.getByText("Finishing what’s still being sent or changed…")).toBeVisible();
  expect(await calls()).toEqual([]);
  await page.clock.fastForward(5000);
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
  await expect(page.getByText("Nothing for an account that’s off.")).toBeVisible();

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
