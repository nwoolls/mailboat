import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Send and archive (0.7.0): the arrow beside a reply's Send, and ⇧⌘↩. The
 * conversation leaves the list at once; Gmail is told to archive it only
 * once the reply is sent, so Undo and a failed send leave it in the Inbox.
 */
type Win = {
  __order?: string[];
  __failSend?: string;
  __newReply?: boolean;
  __refuseThreadChange?: boolean;
  __goneThreads?: number[];
  __holdChanges?: () => void;
  __releaseChanges?: () => void;
  __changesWaiting?: string[];
};
const calls = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as Win).__order ?? []).filter((c) =>
      /^(message_send|threads_set_archived)/.test(c),
    ),
  );
const toast = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const arrow = (page: Page) => page.getByRole("button", { name: "More ways to send" });
const item = (page: Page) => page.getByRole("menuitem", { name: "Send and archive" });

/** Undo send's wait goes by at once. */
async function waitOver(page: Page) {
  await expect(toast(page, "Sending…")).toBeVisible();
  await page.clock.fastForward(5000);
}

/**
 * The message's text has the keyboard for good: it takes it as it opens and
 * again a frame later (TipTap's focus, in WebKit), which on a slow machine
 * came after the next step and took the keyboard back from the menu.
 */
async function textFocused(editor: Locator) {
  await expect(editor).toBeFocused();
  await editor.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

/** The Inbox's first conversation open, with a reply written in it. */
async function replying(page: Page) {
  await page.clock.install();
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&inboxRows");
  const rows = page.getByRole("option");
  await expect(rows.nth(1)).toBeVisible();
  const id = (await rows.first().getAttribute("data-thread-id"))!;
  await rows.first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  await page.keyboard.press("r");
  const editor = page.getByRole("textbox", { name: "Message" });
  await textFocused(editor);
  await editor.click();
  await page.keyboard.insertText("The second option, please.");
  return { row: page.locator(`[role=option][data-thread-id="${id}"]`), id, editor };
}

test("the arrow's menu sends, then archives", async ({ page }) => {
  const { row, id } = await replying(page);
  await arrow(page).click();
  // Above the button at the window's bottom, not over it.
  const [menu, button] = await Promise.all([
    page.locator("[data-menu=send]").boundingBox(),
    arrow(page).boundingBox(),
  ]);
  const apart = menu!.y + menu!.height <= button!.y || menu!.y >= button!.y + button!.height;
  expect(apart).toBe(true);
  await item(page).click();
  await expect(row).toHaveCount(0);
  // Nothing has gone to Gmail while Undo can still stop it.
  expect(await calls(page)).toEqual([]);
  await waitOver(page);
  await expect(toast(page, "Message sent and conversation archived")).toBeVisible();
  await expect.poll(() => calls(page)).toEqual(["message_send", `threads_set_archived:${id}:true`]);
  await expect(row).toHaveCount(0);
});

test("Shift with the Send key does the same, and Undo brings both back", async ({ page }) => {
  const { row, editor } = await replying(page);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await toast(page, "Sending…").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(editor).toContainText("The second option, please.");
  expect(await calls(page)).toEqual([]);
});

test("a send that fails keeps it in the Inbox, and Open shows the reply", async ({ page }) => {
  const { row, editor } = await replying(page);
  await page.evaluate(() => {
    (window as unknown as Win).__failSend = "No connection";
  });
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  await waitOver(page);
  const failed = toast(page, "Couldn’t send: No connection");
  await expect(row).toBeVisible();
  await failed.getByRole("button", { name: "Open", exact: true }).click();
  await expect(editor).toContainText("The second option, please.");
  expect(await calls(page)).toEqual(["message_send"]);
});

test("a reply that comes in meanwhile keeps it in the Inbox", async ({ page }) => {
  const { row } = await replying(page);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as Win).__newReply = true;
  });
  await waitOver(page);
  await expect(
    toast(page, "A new email came in, so the conversation stays in the Inbox."),
  ).toBeVisible();
  await expect(row).toBeVisible();
  expect(await calls(page)).toEqual(["message_send"]);
});

test("an archive Gmail refuses says only that, and it's back in the Inbox", async ({ page }) => {
  const { row } = await replying(page);
  await page.evaluate(() => {
    const w = window as unknown as Win;
    w.__refuseThreadChange = true;
    w.__holdChanges!();
  });
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await waitOver(page);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).__changesWaiting!.length))
    .toBe(1);
  // Not said before Gmail has done it.
  await expect(page.getByText("conversation archived")).toHaveCount(0);
  await page.evaluate(() => (window as unknown as Win).__releaseChanges!());
  await expect(toast(page, "Message sent, but couldn’t archive the conversation")).toBeVisible();
  await expect(row).toBeVisible();
});

test("one that comes in while the archive waits its turn keeps it too", async ({ page }) => {
  const { row, editor } = await replying(page);
  const waiting = () =>
    page.evaluate(() => (window as unknown as Win).__changesWaiting!.map((c) => c.split(":")[0]));
  await page.evaluate(() => (window as unknown as Win).__holdChanges!());
  // An earlier change in the account, which Gmail hasn't answered.
  await page.locator("[role=listbox][aria-label=Conversations]").focus();
  await page.keyboard.press("s");
  await expect.poll(waiting).toEqual(["threads_set_starred"]);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await waitOver(page);
  await expect.poll(() => calls(page)).toEqual(["message_send"]);
  await page.clock.fastForward(3000);
  await expect(page.getByRole("status").getByText("Message sent", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as Win;
    w.__newReply = true;
    w.__releaseChanges!();
  });
  await expect(
    toast(page, "A new email came in, so the conversation stays in the Inbox."),
  ).toBeVisible();
  await expect(row).toBeVisible();
  expect(await calls(page)).toEqual(["message_send"]);
});

test("an archive that takes long says the reply was sent", async ({ page }) => {
  const { row } = await replying(page);
  await page.evaluate(() => (window as unknown as Win).__holdChanges!());
  // The clock stands still, so the wait below is over only when it's moved.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await waitOver(page);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Win).__changesWaiting!.length))
    .toBe(1);
  const sent = page.getByRole("status").getByText("Message sent", { exact: true });
  await expect(sent).toHaveCount(0);
  await page.clock.fastForward(3000);
  await expect(page.getByRole("status").getByText("Message sent", { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("a conversation that can't be read again isn't archived", async ({ page }) => {
  const { row, id } = await replying(page);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await page.evaluate((gone) => {
    (window as unknown as Win).__goneThreads = [Number(gone)];
  }, id);
  await waitOver(page);
  await expect(toast(page, "Message sent, but couldn’t archive the conversation")).toBeVisible();
  await expect(row).toBeVisible();
  expect(await calls(page)).toEqual(["message_send"]);
});

test("Undo of a popped-out reply opens the reader only if it was open", async ({ page }) => {
  const { row } = await replying(page);
  await page.getByRole("button", { name: "Pop out" }).click();
  const card = page.locator("section.compose-card");
  const text = card.getByRole("textbox", { name: "Message" });
  await textFocused(text);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  const undo = toast(page, "Sending…").getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect(text).toContainText("The second option, please.");
  await expect(row).toHaveAttribute("aria-selected", "true");

  await page.getByRole("button", { name: "Hide reader" }).click();
  await expect(page.getByRole("button", { name: "Show reader" })).toBeVisible();
  await text.click();
  await textFocused(text);
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(row).toHaveCount(0);
  await undo.click();
  await expect(text).toContainText("The second option, please.");
  await expect(row).toBeVisible();
  await expect(page.getByRole("button", { name: "Show reader" })).toBeVisible();
});

test("a forward has it too, and a new message only sends with the same keys", async ({ page }) => {
  const { row, id } = await replying(page);
  await page.getByRole("button", { name: "Pop out" }).click();
  await page.locator("section.compose-card").getByRole("button", { name: "Discard" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Forward", exact: true }).click();
  const to = page.getByRole("combobox", { name: "To" });
  await to.click();
  await page.keyboard.type("maya@x.example,");
  await arrow(page).click();
  await item(page).click();
  await expect(row).toHaveCount(0);
  await waitOver(page);
  const both = ["message_send", `threads_set_archived:${id}:true`];
  await expect.poll(() => calls(page)).toEqual(both);

  await page.locator("[role=listbox][aria-label=Conversations]").focus();
  await page.keyboard.press("c");
  await to.click();
  await page.keyboard.type("maya@x.example,");
  await page.getByRole("textbox", { name: "Subject" }).click();
  await page.keyboard.insertText("Plans");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await waitOver(page);
  await expect.poll(() => calls(page)).toEqual([...both, "message_send"]);
});

test("Send anyway goes on with Send and archive", async ({ page }) => {
  const { row, id } = await replying(page);
  await page.keyboard.insertText(" I’ve attached the plan.");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  const line = page.getByRole("alert").filter({ hasText: "You mention an attachment" });
  await expect(line).toBeVisible();
  await expect(row).toBeVisible();
  await line.getByRole("button", { name: "Send anyway" }).click();
  await expect(row).toHaveCount(0);
  await waitOver(page);
  await expect.poll(() => calls(page)).toEqual(["message_send", `threads_set_archived:${id}:true`]);
});

test("Send alone never archives, and a new message has no arrow", async ({ page }) => {
  const { row } = await replying(page);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await waitOver(page);
  await expect(toast(page, "Message sent")).toBeVisible();
  await expect(row).toBeVisible();
  expect(await calls(page)).toEqual(["message_send"]);
  await page.locator("[role=listbox][aria-label=Conversations]").focus();
  await page.keyboard.press("c");
  const card = page.getByRole("form", { name: "New message" });
  await expect(card.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await expect(arrow(page)).toHaveCount(0);
});

test("Esc closes only the menu, in a popped-out reply too", async ({ page }) => {
  await replying(page);
  await arrow(page).click();
  await expect(page.locator("[data-menu=send]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(item(page)).toHaveCount(0);
  await expect(arrow(page)).toBeFocused();
  await page.getByRole("button", { name: "Pop out" }).click();
  const card = page.locator("section.compose-card");
  await textFocused(card.getByRole("textbox", { name: "Message" }));
  await card.getByRole("button", { name: "More ways to send" }).click();
  await expect(page.locator("[data-menu=send]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(item(page)).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "More ways to send" })).toBeFocused();
});
