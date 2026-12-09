import { expect, type Page, test } from "@playwright/test";

/**
 * Settings → General → Open-source licenses: the row opens a sheet with
 * every package's license (`LicensesDialog`), from made-up notices
 * (`notices.ts`). Search, a package with two texts, "Same text" bringing a
 * package far down the list into view and opening it on the text being
 * read, keyboard and focus, and a build
 * without the file or one that can't read it.
 */
const open = async (page: Page, query = "") => {
  await page.goto(`/tests/browser/harness.html?mode=settings&section=general${query}`);
  const row = page.locator("[data-settings-row]", { hasText: "Open-source licenses" });
  await expect(row).toContainText("is built with open-source packages");
  await row.getByRole("button", { name: "Show licenses" }).click();
  return page.getByRole("dialog", { name: "Open-source licenses" });
};

test("search finds a package, and its two license texts are tabs", async ({ page }) => {
  const sheet = await open(page);
  await expect(sheet).toContainText("is built with 47 open-source packages");
  // Before a choice: what the list holds.
  await expect(sheet.getByRole("heading", { name: "About these licenses" })).toBeVisible();
  await expect(sheet).toContainText("45Rust crates");
  // The search box has focus, so typing searches.
  await page.keyboard.type("alpha");
  const list = sheet.getByRole("list", { name: "Packages" });
  await expect(list.getByRole("button")).toHaveCount(1);
  await expect(sheet.getByText("1 package", { exact: true })).toBeVisible();

  await list.getByRole("button", { name: /alpha-crate/ }).click();
  await expect(sheet.getByRole("heading", { name: /alpha-crate/ })).toBeVisible();
  await expect(sheet).toContainText("MIT OR Apache-2.0");
  await expect(sheet).toContainText("https://example.com/alpha-crate");
  const tabs = sheet.getByRole("radiogroup", { name: "License text" });
  await expect(tabs.getByRole("radio", { name: "MIT License" })).toBeChecked();
  await expect(sheet.locator("pre")).toContainText("Copyright (c) 2026 Example Authors");
  await tabs.getByRole("radio", { name: "Apache License 2.0" }).click();
  await expect(sheet.locator("pre")).toContainText("Version 2.0, January 2004");

  // A search that finds nothing says so.
  await sheet.getByRole("searchbox").fill("nothing-like-it");
  await expect(sheet).toContainText("Nothing matches “nothing-like-it”.");

  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // Esc closed the sheet, not Settings.
  expect(await closes(page)).toEqual([]);
});

/** Settings' close requests, as the harness records them. */
const closes = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter(
      (c) => c === "settings_close",
    ),
  );

test("Same text shows a package far down the list, clearing a search that hides it", async ({
  page,
}) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  await expect(sheet).toContainText("Same text: 5 other packages");
  await sheet.getByRole("button", { name: "zz-last-crate", exact: true }).click();

  await expect(sheet.getByRole("heading", { name: /zz-last-crate/ })).toBeVisible();
  await expect(sheet.getByRole("searchbox")).toHaveValue("");
  const list = sheet.getByRole("list", { name: "Packages" });
  const chosen = list.getByRole("button", { pressed: true });
  await expect(chosen).toContainText("zz-last-crate");
  // In view inside the list, not left below its bottom edge.
  await expect
    .poll(async () => {
      const [l, c] = await Promise.all([list.boundingBox(), chosen.boundingBox()]);
      return !!l && !!c && c.y >= l.y - 1 && c.y + c.height <= l.y + l.height + 1;
    })
    .toBe(true);
});

test("Same text opens a package on the text being read", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  const tabs = sheet.getByRole("radiogroup", { name: "License text" });
  await tabs.getByRole("radio", { name: "Apache License 2.0" }).click();
  // omega-dual has MIT first, then Apache: it opens on Apache, the text on screen.
  await sheet.getByRole("button", { name: "omega-dual", exact: true }).click();
  await expect(sheet.getByRole("heading", { name: /omega-dual/ })).toBeVisible();
  await expect(tabs.getByRole("radio", { name: "Apache License 2.0" })).toBeChecked();
  await expect(sheet.locator("pre")).toContainText("Version 2.0, January 2004");
});

test("the sheet lists packages only, and the intro says to choose one", async ({ page }) => {
  const sheet = await open(page);
  await expect(sheet).toContainText("Choose a package to read its license.");
  await expect(sheet.getByRole("radiogroup", { name: "Show" })).toHaveCount(0);
  await expect(sheet.getByRole("list", { name: "Packages" }).getByRole("button")).toHaveCount(47);
});

test("opened again, the search box has focus", async ({ page }) => {
  let sheet = await open(page);
  await expect(sheet.getByRole("searchbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // The list is loaded now, so the search box is there from the first render.
  await page.getByRole("button", { name: "Show licenses" }).click();
  sheet = page.getByRole("dialog", { name: "Open-source licenses" });
  await expect(sheet.getByRole("searchbox")).toBeFocused();
  await page.keyboard.type("alpha");
  await expect(sheet.getByRole("list", { name: "Packages" }).getByRole("button")).toHaveCount(1);
});

test("the list is one Tab stop that the arrow keys move through", async ({ page }) => {
  const sheet = await open(page);
  const list = sheet.getByRole("list", { name: "Packages" });
  // Only one row takes Tab: the first, until one is chosen.
  await expect(list.locator("button[tabindex='0']")).toHaveCount(1);
  await list.getByRole("button", { name: /@example\/icons/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(sheet.getByRole("heading", { name: /alpha-crate/ })).toBeVisible();
  await expect(list.getByRole("button", { name: /alpha-crate/ })).toBeFocused();
  await page.keyboard.press("End");
  await expect(sheet.getByRole("heading", { name: /zz-last-crate/ })).toBeVisible();
  await expect(list.locator("button[tabindex='0']")).toContainText("zz-last-crate");
});

test("a jump by keyboard puts focus on the package, and Esc then closes only the sheet", async ({
  page,
}) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  await sheet.getByRole("button", { name: "zz-last-crate", exact: true }).focus();
  await page.keyboard.press("Enter");
  const row = sheet.getByRole("list", { name: "Packages" }).getByRole("button", { pressed: true });
  await expect(row).toContainText("zz-last-crate");
  await expect(row).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(await closes(page)).toEqual([]);
});

test("a package without a license file shows whose text stands in", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("zeta");
  await sheet.getByRole("button", { name: /zeta-js/ }).click();
  await expect(sheet).toContainText("JavaScript package");
  await expect(sheet).toContainText("No license file in the package");
  await expect(sheet.getByRole("radiogroup", { name: "License text" })).toHaveCount(0);
});

test("a build without the file says so, and Close closes", async ({ page }) => {
  const sheet = await open(page, "&notices=missing");
  await expect(sheet).toContainText("The license list isn’t in this build");
  await expect(sheet.getByRole("searchbox")).toHaveCount(0);
  // The button under the message, not the one in the header.
  await sheet.getByText("Close", { exact: true }).click();
  await expect(sheet).toBeHidden();
});

test("Esc with focus left on the page closes only the sheet", async ({ page }) => {
  const sheet = await open(page);
  await expect(sheet.getByRole("searchbox")).toBeFocused();
  // As when a focused button goes away: nothing in the sheet has focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(await closes(page)).toEqual([]);
});

test("Esc in the search box closes the sheet even when no cancel comes", async ({ page }) => {
  const sheet = await open(page);
  const search = sheet.getByRole("searchbox");
  await expect(search).toBeFocused();
  const escape = (isComposing: boolean) =>
    search.evaluate(
      (el, composing) =>
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            isComposing: composing,
            bubbles: true,
            cancelable: true,
          }),
        ),
      isComposing,
    );
  // Esc that ends an IME composition is the input method's: the sheet stays.
  expect(await escape(true)).toBe(true);
  await expect(sheet).toBeVisible();
  // The app's web view keeps Esc in a search box: the key arrives, the
  // dialog's cancel doesn't. A key sent from the page does the same here.
  // The sheet takes the key (false: its default is stopped) and closes.
  expect(await escape(false)).toBe(false);
  await expect(sheet).toBeHidden();
  expect(await closes(page)).toEqual([]);
});

test("a switched tab starts at the top of its text", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  const tabs = sheet.getByRole("radiogroup", { name: "License text" });
  await tabs.getByRole("radio", { name: "Apache License 2.0" }).click();
  const pane = sheet
    .locator("pre")
    .locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
  await pane.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // A click without scrolling first, as a person's would be (the tabs are
  // at the top: Playwright's click would scroll the pane up itself).
  await tabs.getByRole("radio", { name: "MIT License" }).dispatchEvent("click");
  await expect(tabs.getByRole("radio", { name: "MIT License" })).toBeChecked();
  await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
});

test("an arrow key on the only row keeps its text", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  const row = sheet
    .getByRole("list", { name: "Packages" })
    .getByRole("button", { name: /alpha-crate/ });
  await row.click();
  const tabs = sheet.getByRole("radiogroup", { name: "License text" });
  await tabs.getByRole("radio", { name: "Apache License 2.0" }).click();
  await row.focus();
  await page.keyboard.press("ArrowDown");
  await expect(row).toBeFocused();
  await expect(tabs.getByRole("radio", { name: "Apache License 2.0" })).toBeChecked();
});

test("a file that can't be read says why", async ({ page }) => {
  const sheet = await open(page, "&notices=fail");
  await expect(sheet).toContainText(
    "Couldn’t read the license list: Permission denied (os error 13)",
  );
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
});

test("Same text names the version when two versions share the text", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  await expect(sheet.getByRole("button", { name: "twin-crate 1.0.0", exact: true })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "twin-crate 2.0.0", exact: true })).toBeVisible();
  // A name that appears once keeps its plain label.
  await expect(sheet.getByRole("button", { name: "zz-last-crate", exact: true })).toBeVisible();
});
