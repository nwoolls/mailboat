import { expect, type Page, test } from "@playwright/test";

/**
 * Settings → General → Open-source licenses: the row opens a sheet with
 * every package's license (`LicensesDialog`), from made-up notices
 * (`notices.ts`). Search, a package with two texts, "Same text" bringing a
 * package far down the list into view, the license texts view, and a build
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
  await expect(sheet).toContainText("is built with 44 open-source packages");
  // Before a choice: what the list holds.
  await expect(sheet.getByRole("heading", { name: "About these licenses" })).toBeVisible();
  await expect(sheet).toContainText("42Rust crates");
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
  await expect(page.getByRole("heading", { level: 1, name: "General" })).toBeVisible();
});

test("Same text shows a package far down the list, clearing a search that hides it", async ({
  page,
}) => {
  const sheet = await open(page);
  await sheet.getByRole("searchbox").fill("alpha");
  await sheet.getByRole("button", { name: /alpha-crate/ }).click();
  await expect(sheet).toContainText("Same text: 2 other packages");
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

test("License texts lists each text with its packages", async ({ page }) => {
  const sheet = await open(page);
  await sheet.getByRole("radio", { name: "License texts" }).click();
  const list = sheet.getByRole("list", { name: "License texts" });
  await expect(list.getByRole("button")).toHaveCount(3);
  await expect(sheet.getByText("3 license texts", { exact: true })).toBeVisible();

  await list.getByRole("button", { name: /Apache License 2\.0/ }).click();
  await expect(sheet).toContainText("Comes with 41 packages");
  // A package there opens it in the packages view.
  await sheet.getByRole("button", { name: "alpha-crate 0.4.1" }).click();
  await expect(sheet.getByRole("radio", { name: "Packages" })).toBeChecked();
  await expect(sheet.getByRole("heading", { name: /alpha-crate/ })).toBeVisible();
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
  await sheet.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(sheet).toBeHidden();
});

test("a file that can't be read says why", async ({ page }) => {
  const sheet = await open(page, "&notices=fail");
  await expect(sheet).toContainText(
    "Couldn’t read the license list: Permission denied (os error 13)",
  );
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeHidden();
});
