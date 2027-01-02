import { expect, type Page, test } from "@playwright/test";

/**
 * Settings → Notifications → "Notify about": a choice for each account, the
 * people shared by the accounts on People, and the bell on a person's card.
 * What notifies is tested in Rust (`crates/core/tests/notify_about.rs`).
 */

const SHELL = "/tests/browser/harness.html?mode=shell&rows=1&contacts=demo&notify=1";
const DEMO = SHELL.replace("notify=1", "notify=people&accounts=2");

const openNotifications = async (page: Page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
};
const choice = (page: Page, group: string, name: string) =>
  page.getByRole("radiogroup", { name: group, exact: true }).getByRole("radio", { name });
const peopleHeading = (page: Page) => page.getByRole("heading", { name: "People", exact: true });
const addBox = (page: Page) => page.getByRole("combobox", { name: "Add a person" });
const removeButton = (page: Page, email: string) =>
  page.getByRole("button", { name: `Remove ${email}`, exact: true });
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("one account: People brings its section, and leaving it takes it away", async ({ page }) => {
  await page.goto(SHELL);
  await openNotifications(page);
  await expect(choice(page, "Notify about", "Inbox")).toBeChecked();
  await expect(peopleHeading(page)).toHaveCount(0);

  await choice(page, "Notify about", "People").click();
  await expect(choice(page, "Notify about", "People")).toBeChecked();
  await expect(peopleHeading(page)).toBeVisible();
  expect(await order(page)).toContain("account_set_notify_about:1:people");

  // On to begin with, so there's no warning that no one will notify.
  const written = page.getByRole("switch", { name: "People you’ve written to" });
  const warning = page.getByText("Until you add someone, only sign-in codes notify you.");
  await expect(written).toBeChecked();
  await expect(warning).toHaveCount(0);
  await written.click();
  await expect(warning).toBeVisible();

  await choice(page, "Notify about", "All new mail").click();
  await expect(peopleHeading(page)).toHaveCount(0);
});

test("someone is added from the suggestions or by their address, and removed", async ({ page }) => {
  await page.goto(SHELL);
  await openNotifications(page);
  await choice(page, "Notify about", "People").click();

  await addBox(page).fill("jor");
  const jordan = page.getByRole("option", { name: /Jordan Park/ });
  await expect(jordan).toBeVisible();
  await addBox(page).press("Enter");
  await expect(removeButton(page, "jordan@x.example")).toBeVisible();
  await expect(addBox(page)).toHaveValue("");
  // Already there, so not suggested again.
  await addBox(page).fill("jor");
  await expect(addBox(page)).toHaveAttribute("aria-expanded", "false");

  // Not an address: kept, to finish.
  await addBox(page).press("Enter");
  await expect(addBox(page)).toHaveValue("jor");
  await addBox(page).fill("New Person <new@someone.example>");
  await addBox(page).press("Enter");
  await expect(removeButton(page, "new@someone.example")).toBeVisible();
  await expect(page.getByText("New Person", { exact: true })).toBeVisible();

  await removeButton(page, "jordan@x.example").click();
  await expect(removeButton(page, "jordan@x.example")).toHaveCount(0);
  await expect(removeButton(page, "new@someone.example")).toBeVisible();
});

test("several accounts each have a row, with the demo's work account on People", async ({
  page,
}) => {
  await page.goto(DEMO);
  await openNotifications(page);
  const own = "Notify about, alex@rivera.example";
  const work = "Notify about, alex@northwind.example";
  await expect(choice(page, own, "Inbox")).toBeChecked();
  await expect(choice(page, work, "People")).toBeChecked();
  await expect(removeButton(page, "priya@northwind.example")).toBeVisible();
  await expect(removeButton(page, "lena@fernhill.example")).toBeVisible();

  // Both use it, then only one: the section stays until no account does.
  await choice(page, own, "People").click();
  await expect(choice(page, own, "People")).toBeChecked();
  await choice(page, work, "Inbox").click();
  await expect(choice(page, work, "Inbox")).toBeChecked();
  await expect(peopleHeading(page)).toBeVisible();
  await choice(page, own, "All new mail").click();
  await expect(peopleHeading(page)).toHaveCount(0);

  // An account whose notifications are off keeps its row, dimmed.
  await page.getByRole("button", { name: "Accounts", exact: true }).click();
  await page.getByRole("switch", { name: "Notifications for alex@northwind.example" }).click();
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(choice(page, work, "Inbox")).toBeDisabled();
  await expect(choice(page, own, "Inbox")).toBeEnabled();
  await expect(page.getByText("Off in Settings → Accounts.")).toHaveCount(1);
});

/** Opens Maya's conversation and its Details, where everyone on it is. */
async function openDetails(page: Page) {
  await page.getByRole("option").filter({ hasText: /Maya/ }).first().click();
  const details = page
    .locator("section[data-message-id]")
    .first()
    .getByRole("button", { name: "Details" });
  // Still open when coming back from Settings.
  await expect(details).toBeVisible();
  if ((await details.getAttribute("aria-expanded")) === "false") await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
}
/** From the keyboard: a click on a name still unfolding can miss it. */
async function openCard(page: Page, name: string) {
  const person = page
    .locator("section[data-message-id]")
    .first()
    .getByRole("button", { name: new RegExp(`^${name} <`) });
  await person.press("Enter");
  const card = page.getByRole("menu", { name });
  await expect(card).toBeVisible();
  return card;
}

test("a person's card adds and removes them, only on an account on People", async ({ page }) => {
  await page.goto(SHELL);
  await openDetails(page);
  await expect((await openCard(page, "Maya Chen")).getByRole("menuitem")).toHaveCount(3);
  await expect(page.getByRole("menuitemcheckbox")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openNotifications(page);
  await choice(page, "Notify about", "People").click();
  await expect(peopleHeading(page)).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();

  await openDetails(page);
  const maya = await openCard(page, "Maya Chen");
  const off = maya.getByRole("menuitemcheckbox", { name: "Notify me about them" });
  const on = maya.getByRole("menuitemcheckbox", { name: "Stop notifying me about them" });
  await expect(off).not.toBeChecked();
  await off.click();
  await expect(on).toBeChecked();
  await page.keyboard.press("Escape");

  // Never for yourself.
  const me = await openCard(page, "Alex Rivera");
  await expect(me.getByRole("menuitemcheckbox")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openNotifications(page);
  await expect(removeButton(page, "maya@chen.example")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await openDetails(page);
  await openCard(page, "Maya Chen");
  await on.click();
  await expect(off).not.toBeChecked();
});

test("the bell of someone you've written to is on, and says why", async ({ page }) => {
  await page.goto(`${SHELL}&wrote=maya`);
  await openNotifications(page);
  await choice(page, "Notify about", "People").click();
  const written = page.getByRole("switch", { name: "People you’ve written to" });
  await expect(written).toBeChecked();
  await page.getByRole("button", { name: "Back" }).click();
  await openDetails(page);
  // Every state the bell is in, from its first frame.
  await page.evaluate(() => {
    const seen = ((window as unknown as { __bells: (string | null)[] }).__bells = []) as (
      | string
      | null
    )[];
    new MutationObserver(() => {
      const bell = document.querySelector('[role="menuitemcheckbox"]');
      if (bell) seen.push(bell.getAttribute("aria-label"));
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  const maya = await openCard(page, "Maya Chen");
  const bell = maya.getByRole("menuitemcheckbox");
  await expect(bell).toHaveAccessibleName("Notifies you: you’ve written to them");
  const seen = await page.evaluate(
    () => (window as unknown as { __bells: (string | null)[] }).__bells,
  );
  expect([...new Set(seen)], "never off while it loads").toEqual([
    "Notifies you: you’ve written to them",
  ]);
  await expect(bell).toBeChecked();
  await expect(bell).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  // With the switch off, it's the list that counts.
  await openNotifications(page);
  await written.click();
  await expect(written).not.toBeChecked();
  await page.getByRole("button", { name: "Back" }).click();
  await openDetails(page);
  await openCard(page, "Maya Chen");
  await expect(bell).toHaveAccessibleName("Notify me about them");
  await expect(bell).not.toBeChecked();
});

test("restoring the default settings puts the choices back and keeps the list", async ({
  page,
}) => {
  await page.goto(DEMO);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: /^Restore/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Restore/ })
    .click();
  await expect.poll(() => order(page)).toContain("notify_about_defaults");
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(choice(page, "Notify about, alex@northwind.example", "Inbox")).toBeChecked();
  await choice(page, "Notify about, alex@northwind.example", "People").click();
  await expect(removeButton(page, "priya@northwind.example")).toBeVisible();
});

test("first-time setup offers two choices, for every account", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=onboarding&stage=yours&accounts=1");
  const setup = page.getByRole("radiogroup", { name: "Notify me about" });
  await expect(setup.getByRole("radio")).toHaveCount(2);
  await setup.getByRole("radio", { name: "All new mail" }).click();
  await expect.poll(() => order(page)).toContain("accounts_set_notify_about:allNew");
});
