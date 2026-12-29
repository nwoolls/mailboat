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
