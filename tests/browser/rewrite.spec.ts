import { expect, test } from "@playwright/test";

/**
 * Rewrite in the composer's formatting bar (AI Spike 2): off until text
 * is selected; a choice sends only the selection and puts the answer in
 * its place, inside the same paragraph; one ⌘Z puts it back. (The harness
 * has no toast, so its Undo isn't clicked here.)
 * The fake `ai_rewrite` answers with the text in capitals.
 */
test("rewrites only the selected words, in place, and undoes", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Hi Sam, send the report by fri. Thanks");

  const button = page.getByRole("button", { name: /^Rewrite/ });
  await expect(button).toBeDisabled();

  // Select "send the report by fri" (22 characters, before ". Thanks").
  await page.keyboard.press("End");
  // One key after another, on purpose.
  for (let i = 0; i < ". Thanks".length; i++) await page.keyboard.press("ArrowLeft");
  for (let i = 0; i < "send the report by fri".length; i++)
    await page.keyboard.press("Shift+ArrowLeft");
  await expect(button).toBeEnabled();

  await button.click();
  await page.getByRole("menuitem", { name: "Shorter" }).click();
  await expect(editor).toHaveText("Hi Sam, SEND THE REPORT BY FRI. Thanks");
  // Still one paragraph: the words went back inside it.
  await expect(editor.locator("p")).toHaveCount(1);

  await page.keyboard.press("Meta+z");
  await expect(editor).toHaveText("Hi Sam, send the report by fri. Thanks");
});

test("translates the selection into a chosen language", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("See you soon");
  await page.keyboard.press("Meta+a");

  await page.getByRole("button", { name: /^Rewrite or translate/ }).click();
  await page.getByRole("menuitem", { name: "Translate into…" }).click();
  // Apple's list, one entry per language (fr and fr-CA are one).
  const languages = page.getByRole("menu", { name: "Translate into" });
  await expect(languages.getByRole("menuitem")).toHaveText(["French", "German"]);
  await languages.getByRole("menuitem", { name: "French" }).click();
  await expect(editor).toHaveText("[fr] See you soon");
});

test("the arrow keys keep the highlighted language in view in a long list", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&languages=many");
  const editor = page.getByRole("textbox", { name: "Message" });
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("See you soon");
  await page.keyboard.press("Meta+a");
  await page.getByRole("button", { name: /^Rewrite or translate/ }).click();
  await page.getByRole("menuitem", { name: "Translate into…" }).click();
  const languages = page.getByRole("menu", { name: "Translate into" }).getByRole("menuitem");
  await expect(languages).toHaveCount(14);
  await expect(languages.last()).not.toBeInViewport();
  // Up from nothing highlighted is the last; Down wraps to the first.
  await page.keyboard.press("ArrowUp");
  await expect(languages.last()).toBeFocused();
  await expect(languages.last()).toBeInViewport({ ratio: 0.99 });
  await page.keyboard.press("ArrowDown");
  await expect(languages.first()).toBeFocused();
  await expect(languages.first()).toBeInViewport({ ratio: 0.99 });
});
