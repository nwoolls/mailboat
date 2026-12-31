import { expect, test } from "@playwright/test";

/**
 * Tab from To goes on to the subject (a new message) or the text (a
 * reply), as in Gmail: the closed Cc and Bcc buttons and the reply-kind
 * menu are out of the Tab order. Cmd+Shift+C and Cmd+Shift+B (Ctrl
 * elsewhere) open Cc and Bcc and put the focus there, and block quote
 * moved to Cmd+Shift+9 to free the Bcc key in the text.
 */
// The page is the Mac's, whatever the tests run on.
const mod = "Meta";

test("Tab from To goes to the subject; the shortcuts open Cc and Bcc", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const card = page.locator("section.compose-card");
  const to = card.getByRole("combobox", { name: "To" });
  await expect(to).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(card.getByRole("textbox", { name: "Subject" })).toBeFocused();
  // Shift+Tab comes straight back.
  await page.keyboard.press("Shift+Tab");
  await expect(to).toBeFocused();

  // The buttons still work with the mouse, and name their shortcut.
  await expect(card.getByRole("button", { name: "Cc", exact: true })).toHaveAttribute(
    "aria-keyshortcuts",
    /\+Shift\+C$/,
  );

  await page.keyboard.press(`${mod}+Shift+C`);
  const cc = card.getByRole("combobox", { name: "Cc", exact: true });
  await expect(cc).toBeFocused();
  await expect(card.getByRole("button", { name: "Cc", exact: true })).toHaveCount(0);

  // From the text, too: Bcc opens rather than the text turning into a quote.
  const text = card.getByRole("textbox", { name: "Message" });
  await text.click();
  await expect(text).toBeFocused();
  await page.keyboard.press(`${mod}+Shift+B`);
  const bcc = card.getByRole("combobox", { name: "Bcc" });
  await expect(bcc).toBeFocused();
  await expect(text.locator("blockquote")).toHaveCount(0);

  // An open line is in the Tab order: To, Cc, Bcc, then the subject.
  await to.focus();
  await page.keyboard.press("Tab");
  await expect(cc).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(bcc).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(card.getByRole("textbox", { name: "Subject" })).toBeFocused();

  // Pressed again with the line open, the shortcut goes back to it.
  await page.keyboard.press(`${mod}+Shift+C`);
  await expect(cc).toBeFocused();
});

test("Cmd+Shift+9 quotes in the text", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const text = page.locator("section.compose-card").getByRole("textbox", { name: "Message" });
  await text.click();
  await expect(text).toBeFocused();
  await page.keyboard.insertText("Quoted line");
  await page.keyboard.press(`${mod}+Shift+Digit9`);
  await expect(text.locator("blockquote")).toContainText("Quoted line");
});

test("in a reply, Tab from To goes to the text", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=inline");
  await expect(page.getByTitle("Message content")).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  const reply = page.locator('section[aria-label="Reply"]');
  const text = reply.getByRole("textbox", { name: "Message" });
  await expect(text).toBeFocused();
  await reply.getByRole("combobox", { name: "To" }).focus();
  await page.keyboard.press("Tab");
  await expect(text).toBeFocused();
});

test("clicking Cc opens the line with the focus in it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const card = page.locator("section.compose-card");
  await card.getByRole("button", { name: "Cc", exact: true }).click();
  await expect(card.getByRole("combobox", { name: "Cc", exact: true })).toBeFocused();
});

test("the shortcuts do nothing from Discard's confirmation or the link editor", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const card = page.locator("section.compose-card");
  const text = card.getByRole("textbox", { name: "Message" });
  await text.click();
  await expect(text).toBeFocused();
  await page.keyboard.insertText("Something to keep");

  // The link editor: still open, still typing, no Bcc behind it.
  await page.keyboard.press(`${mod}+k`);
  const link = page.getByRole("textbox", { name: "Link address" });
  await expect(link).toBeFocused();
  await page.keyboard.press(`${mod}+Shift+B`);
  await expect(link).toBeFocused();
  await page.keyboard.press("Escape");

  // Discard's confirmation: no Cc opens behind it.
  await card.getByRole("button", { name: "Discard", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Discard this message?" });
  await expect(confirm).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+C`);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);

  await expect(card.getByRole("combobox", { name: "Cc", exact: true })).toHaveCount(0);
  await expect(card.getByRole("combobox", { name: "Bcc" })).toHaveCount(0);
});

test("the template editor: Tab skips Cc and Bcc, and the shortcuts open them", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=templates");
  await page.getByRole("button", { name: "New template" }).click();
  const editor = page.getByRole("dialog", { name: "New template" });
  const to = editor.getByRole("combobox", { name: "To" });
  await to.focus();
  await page.keyboard.press("Tab");
  await expect(editor.getByRole("textbox", { name: "Subject" })).toBeFocused();
  await page.keyboard.press(`${mod}+Shift+B`);
  await expect(editor.getByRole("combobox", { name: "Bcc" })).toBeFocused();
  await page.keyboard.press(`${mod}+Shift+C`);
  await expect(editor.getByRole("combobox", { name: "Cc", exact: true })).toBeFocused();
});
