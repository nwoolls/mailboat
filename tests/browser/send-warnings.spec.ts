import { expect, type Page, test } from "@playwright/test";

/**
 * The line above Send (0.7.0): Send asks first about no subject, a file
 * the text mentions that isn't there, and a Reply all to an email you
 * were Bcc'd on. Its first button fixes it, "Send anyway" sends.
 */
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).includes("message_send"),
  );

async function write(page: Page, text: string) {
  const editor = page.getByRole("textbox", { name: "Message" });
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText(text);
}

/** The shell's new message, to Maya. */
async function newMessage(page: Page) {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await expect(page.getByRole("option").first()).toBeVisible();
  await page.keyboard.press("c");
  const card = page.getByRole("form", { name: "New message" });
  await card.getByRole("combobox", { name: "To" }).click();
  await page.keyboard.type("maya@x.example,");
  return card;
}

test("no subject and no file: one line, each fixed in turn, then it sends", async ({ page }) => {
  const card = await newMessage(page);
  await write(page, "I’ve attached the floor plan.");
  const line = card.getByRole("alert");
  const send = card.getByRole("button", { name: "Send", exact: true });
  await expect(line).toHaveCount(0);
  await send.click();
  await expect(line).toContainText("No subject, and the attachment you mention isn’t here.");
  await line.getByRole("button", { name: "Add a subject" }).click();
  await expect(card.getByRole("textbox", { name: "Subject" })).toBeFocused();
  // Nothing's fixed until it's typed, and then only that.
  await expect(line).toContainText("No subject, and the attachment you mention isn’t here.");
  await page.keyboard.insertText("Floor plan");
  await expect(line).toContainText("You mention an attachment, but there isn’t one.");
  const picker = page.waitForEvent("filechooser");
  await line.getByRole("button", { name: "Attach a file" }).click();
  await (
    await picker
  ).setFiles({
    name: "plan.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4"),
  });
  await expect(card.getByRole("list", { name: "Attachments" })).toContainText("plan.pdf");
  await expect(line).toHaveCount(0);
  expect(await sent(page)).toBe(false);
  await send.click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("Send anyway sends without a subject", async ({ page }) => {
  const card = await newMessage(page);
  await write(page, "See you at noon.");
  await page.keyboard.press("ControlOrMeta+Enter");
  const line = card.getByRole("alert");
  await expect(line).toContainText("This message has no subject.");
  expect(await sent(page)).toBe(false);
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("Send anyway sends at once after one of two is fixed", async ({ page }) => {
  const card = await newMessage(page);
  await write(page, "I’ve attached the floor plan.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  const line = card.getByRole("alert");
  await line.getByRole("button", { name: "Add a subject" }).click();
  await expect(card.getByRole("textbox", { name: "Subject" })).toBeFocused();
  await page.keyboard.insertText("Floor plan");
  await expect(line).toHaveText(/^You mention an attachment, but there isn’t one\./);
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("Send anyway asks again once someone was added in Bcc", async ({ page }) => {
  const card = await newMessage(page);
  await write(page, "See you at noon.");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  const line = card.getByRole("alert");
  await expect(line).toBeVisible();
  await card.getByRole("button", { name: "Bcc", exact: true }).click();
  await card.getByRole("combobox", { name: "Bcc" }).click();
  await page.keyboard.type("jordan@x.example,");
  await expect(card.locator("[data-address-line=bcc]")).toContainText("jordan@x.example");
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect(line).toBeVisible();
  expect(await sent(page)).toBe(false);
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("Reply to the sender only, then Send anyway sends at once", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&bccd");
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("a");
  await expect(page.locator("[data-address-line=cc]")).toContainText("Jordan Park");
  await write(page, "I’ve attached the floor plan.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const line = page.getByRole("alert").filter({ hasText: "You mention an attachment" });
  await expect(line).toContainText("You were Bcc’d.");
  await line.getByRole("button", { name: "Reply to Maya only" }).click();
  await expect(line).not.toContainText("You were Bcc’d.");
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect.poll(() => sent(page)).toBe(true);
});

test("Reply all when you were Bcc'd: reply to the sender only", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&bccd");
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("a");
  const to = page.locator("[data-address-line=to]");
  const cc = page.locator("[data-address-line=cc]");
  await expect(cc).toContainText("Jordan Park");
  await write(page, "Thanks for keeping me posted.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const line = page.getByRole("alert").filter({ hasText: "You were Bcc’d" });
  await expect(line).toContainText("Everyone here will see that you got this email.");
  await line.getByRole("button", { name: "Reply to Maya only" }).click();
  await expect(line).toHaveCount(0);
  await expect(to).toContainText("Maya Chen");
  await expect(page.getByText("Jordan Park", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Message" })).toContainText("keeping me posted");
  expect(await sent(page)).toBe(false);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => sent(page)).toBe(true);
});
