import { expect, type Page, test } from "@playwright/test";

/**
 * The search options under the search box (0.6.0, after Gmail's own): the
 * form writes the search into the box as it's filled in, text typed in the
 * box fills the form, and the account chips write the app's `account:`
 * term, which makes the search cover those accounts whatever the sidebar
 * picks.
 */
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("the form and the search box write each other", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  const box = page.getByRole("searchbox", { name: "Search mail" });
  const form = page.getByRole("dialog", { name: "Search options" });
  const options = page.getByRole("button", { name: "Search options" });

  await options.click();
  await expect(form).toBeVisible();
  await expect(options).toHaveAttribute("aria-expanded", "true");
  const from = form.getByLabel("From");
  await expect(from).toBeFocused();
  await page.keyboard.insertText("Maya Chen");
  await expect(box).toHaveValue("from:(Maya Chen)");
  await form.getByLabel("Has the words").fill("invoice");
  await form.getByLabel("Has an attachment").check();
  await expect(box).toHaveValue("from:(Maya Chen) invoice has:attachment");

  // One account of two: written as `account:`, and the list covers what
  // the text names, not the sidebar's pick.
  const rivera = form.getByRole("button", { name: "alex@rivera.example" });
  await expect(rivera).toHaveAttribute("aria-pressed", "true");
  await rivera.click();
  await expect(rivera).toHaveAttribute("aria-pressed", "false");
  const text = "account:alex@northwind.example from:(Maya Chen) invoice has:attachment";
  await expect(box).toHaveValue(text);
  await expect.poll(() => order(page)).toContain(`threads_list search:${text} all`);
  // The last account can't be turned off: a search of none finds nothing.
  const northwind = form.getByRole("button", { name: "alex@northwind.example" });
  await northwind.click();
  await expect(northwind).toHaveAttribute("aria-pressed", "true");

  // Text typed in the box fills the form again.
  await box.fill("subject:(board deck) label:travel -draft");
  await expect(form.getByLabel("Subject")).toHaveValue("board deck");
  await expect(form.getByLabel("Doesn’t have")).toHaveValue("draft");
  await expect(form.getByLabel("From")).toHaveValue("");
  await expect(rivera).toHaveAttribute("aria-pressed", "true");

  // Esc puts it away, back in the box.
  await form.getByLabel("Subject").focus();
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("subject:(board deck) label:travel -draft");

  // Search goes to the results and closes it.
  await options.click();
  await form.getByLabel("To").fill("priya");
  await form.getByRole("button", { name: "Search", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(box).toHaveValue("to:priya subject:(board deck) label:travel -draft");
});

test("a click outside closes it, and ⌘K opens it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  const form = page.getByRole("dialog", { name: "Search options" });
  await page.getByRole("button", { name: "Search options" }).click();
  await expect(form).toBeVisible();
  await page.mouse.click(5, 300);
  await expect(form).toBeHidden();

  await page.keyboard.press("Meta+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.keyboard.insertText("search with");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  await expect(form).toBeVisible();
  await expect(form.getByLabel("From")).toBeFocused();
});

test("it stays inside the window when the window narrows", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  const form = page.getByRole("dialog", { name: "Search options" });
  await page.getByRole("button", { name: "Search options" }).click();
  await expect(form).toBeVisible();
  for (const width of [760, 620, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => {
        const r = (await form.boundingBox())!;
        return r.x >= 0 && r.x + r.width <= width;
      })
      .toBe(true);
  }
});

test("⌘/ opens it from anywhere, not only from the search box", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  const form = page.getByRole("dialog", { name: "Search options" });
  const box = page.getByRole("searchbox", { name: "Search mail" });
  await page.locator("body").focus();
  await expect(box).not.toBeFocused();
  await page.keyboard.press("Meta+/");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("From")).toBeFocused();
  // `/` alone still goes to the search box.
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await page.locator("body").focus();
  await page.keyboard.press("/");
  await expect(box).toBeFocused();
  await expect(form).toBeHidden();
});

test("From and To suggest people, as compose does", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2&contacts=demo");
  const box = page.getByRole("searchbox", { name: "Search mail" });
  const form = page.getByRole("dialog", { name: "Search options" });
  await page.getByRole("button", { name: "Search options" }).click();
  await expect(form.getByLabel("From")).toBeFocused();
  await page.keyboard.insertText("pri");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option")).toHaveCount(2);
  // Esc puts the list away and leaves the form open.
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(form).toBeVisible();
  await page.keyboard.insertText("y");
  await expect(list.getByRole("option")).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(form.getByLabel("From")).toHaveValue("priya.r@y.example");
  await expect(list).toBeHidden();
  await expect(form).toBeVisible();
  await expect(box).toHaveValue("from:priya.r@y.example");

  // A click on a suggestion picks it and keeps the form open.
  await form.getByLabel("To").focus();
  await page.keyboard.insertText("jor");
  await list.getByRole("option").first().click();
  await expect(form.getByLabel("To")).toHaveValue("jordan@x.example");
  await expect(form).toBeVisible();
});

test("from one account's view, another account's chip searches that account", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  // The first account's Inbox (the first Inbox is every account's).
  await page.getByRole("button", { name: "Inbox", exact: true }).nth(1).click();
  const form = page.getByRole("dialog", { name: "Search options" });
  await page.getByRole("button", { name: "Search options" }).click();
  const rivera = form.getByRole("button", { name: "alex@rivera.example" });
  const northwind = form.getByRole("button", { name: "alex@northwind.example" });
  await expect(rivera).toHaveAttribute("aria-pressed", "true");
  await expect(northwind).toHaveAttribute("aria-pressed", "false");
  await northwind.click();
  await rivera.click();
  const box = page.getByRole("searchbox", { name: "Search mail" });
  await expect(box).toHaveValue("account:alex@northwind.example");
  // The text's account, not the sidebar's.
  await expect
    .poll(() => order(page))
    .toContain("threads_list search:account:alex@northwind.example all");
});

test("a click in the search box keeps the form open, and typing there fills it", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=shell&accounts=2");
  const form = page.getByRole("dialog", { name: "Search options" });
  const box = page.getByRole("searchbox", { name: "Search mail" });
  await page.getByRole("button", { name: "Search options" }).click();
  await form.getByLabel("From").fill("maya");
  await box.click();
  await expect(form).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" invoice");
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Has the words")).toHaveValue("invoice");
  await expect(form.getByLabel("From")).toHaveValue("maya");
  // Esc in the box puts the form away and keeps the text.
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(box).toHaveValue("from:maya invoice");
  await expect(box).toBeFocused();
});
