import { expect, type Page, test } from "@playwright/test";

/**
 * A conversation in a window of its own (owner, 2027-01-02): the reader
 * alone, for reading. The emails are `?mode=unread`'s: five, the last two
 * unread and open.
 */
type Harness = {
  __asked?: string[];
  __windowCommands?: [string, Record<string, unknown>][];
  __emit: (event: string, payload: unknown) => Promise<void>;
  __goneThreads?: number[];
  __holdThreads?: boolean;
  __releaseThreads?: () => void;
  __newReply?: boolean;
  __savedReply?: boolean;
};

const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");

async function openWindow(page: Page) {
  await page.setViewportSize({ width: 760, height: 720 });
  await page.goto("/tests/browser/harness.html?mode=window");
  await expect(page.locator(".reader-scroll iframe")).toHaveCount(2);
  await expect(page.locator("[data-email-loading]")).toHaveCount(0);
}

/** What was asked of the windows by commands named `name`: their arguments. */
const asked = (page: Page, name: string) =>
  page.evaluate(
    (n) =>
      ((window as unknown as Harness).__windowCommands ?? [])
        .filter(([cmd]) => cmd === n)
        .map(([, args]) => args),
    name,
  );

const emit = (page: Page, event: string, payload: unknown) =>
  page.evaluate(([e, p]) => (window as unknown as Harness).__emit(e as string, p), [
    event,
    payload,
  ] as const);

const mailChanged = (page: Page) =>
  emit(page, "mail-changed-event", { accountId: 1, draftsOnly: false });

test("shows the conversation with nothing that changes mail", async ({ page }) => {
  await openWindow(page);
  await expect(cards(page)).toHaveCount(5);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lisbon in May?");
  // A closed email opens, as in the main window.
  await cards(page).first().getByRole("button").first().click();
  await expect(page.locator(".reader-scroll iframe")).toHaveCount(3);
  await expect(page.locator("[data-email-loading]")).toHaveCount(0);
  await cards(page).first().hover();
  for (const name of [/^React/, /^More for/, /^Archive/, /Move to Trash/, /^Star/])
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  await expect(page.locator("[data-email-actions]")).toHaveCount(0);
  await page.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    /^Find in this conversation/,
    /^Show original/,
    /^Print/,
  ]);
  await page.keyboard.press("Escape");
  // Nor do the main window's keys for it.
  for (const key of ["e", "u", "s", "#", "!", "m", "j", "k"]) await page.keyboard.press(key);
  const changes = await page.evaluate(() =>
    (window as unknown as Harness).__asked!.filter((c) =>
      /^(threads|messages)_(set|change|move|undo|trash)|^ai_summar/.test(c),
    ),
  );
  expect(changes).toEqual([]);
});

test("a new email appears", async ({ page }) => {
  await openWindow(page);
  await page.evaluate(() => void ((window as unknown as Harness).__newReply = true));
  await mailChanged(page);
  await expect(cards(page)).toHaveCount(6);
});

test("says so when the conversation is gone, and can be closed", async ({ page }) => {
  await openWindow(page);
  await page.evaluate(() => {
    const id = Number(
      document.querySelector<HTMLElement>("[data-conversation-id]")!.dataset.conversationId,
    );
    (window as unknown as Harness).__goneThreads = [id];
  });
  // As removing its account says.
  await emit(page, "accounts-changed-event", null);
  await expect(page.getByText("This conversation is no longer here.")).toBeVisible();
  await expect(page.getByText("Lisbon in May?")).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);
  await page.getByRole("button", { name: "Close window" }).click();
  await expect.poll(() => asked(page, "conversation_window_close")).toHaveLength(1);
});

// The answer on its way was read before the account went.
test("an account removed while the conversation is loading is noticed", async ({ page }) => {
  await page.addInitScript(() => void ((window as unknown as Harness).__holdThreads = true));
  await page.goto("/tests/browser/harness.html?mode=window");
  await page.waitForFunction(() => !!(window as unknown as Harness).__releaseThreads);
  await emit(page, "accounts-changed-event", null);
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    w.__releaseThreads!();
    w.__goneThreads = Array.from({ length: 100 }, (_, i) => i);
  });
  await expect(page.getByText("This conversation is no longer here.")).toBeVisible();
});

test("a sender's card has the notification bell", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=window&notify=1");
  const email = cards(page).last();
  await email.getByRole("button", { name: "Details" }).press("Enter");
  await email.getByRole("button", { name: "Maya Chen <" }).press("Enter");
  const card = page.getByRole("menu", { name: "Maya Chen" });
  await expect(card).toBeVisible();
  // Its account notifies about the Inbox, until Settings says People.
  await expect(card.getByRole("menuitemcheckbox")).toHaveCount(0);
  await page.evaluate(() =>
    (
      window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => unknown } }
    ).__TAURI_INTERNALS__.invoke("account_set_notify_about", { accountId: 1, about: "people" }),
  );
  await emit(page, "accounts-changed-event", null);
  const bell = card.getByRole("menuitemcheckbox");
  await expect(bell).toBeVisible();
  const was = await bell.getAttribute("aria-checked");
  expect(was).toBe("false");
  await bell.click();
  await expect(bell).toHaveAttribute("aria-checked", "true");
  await expect(card.getByRole("menuitem")).toHaveText([""]);
});

test("replies and the rest go to the main window", async ({ page }) => {
  await openWindow(page);
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  for (const key of ["r", "f", "c", "/", "?", "Meta+k"]) await page.keyboard.press(key);
  await page.keyboard.press("g");
  await page.keyboard.press("i");
  const about = (command: string, aboutConversation: boolean) => ({ command, aboutConversation });
  await expect
    .poll(() => asked(page, "main_window_command"))
    .toEqual([
      about("reply", true),
      about("reply", true),
      about("forward", true),
      about("new", false),
      about("search", false),
      about("shortcuts", false),
      about("palette", false),
      about("go:i", false),
    ]);
});

// One reply, wherever it's looked at from (owner, 2027-01-02).
test("a reply started in the main window shows, until it's gone", async ({ page }) => {
  await openWindow(page);
  const savedReply = (on: boolean) =>
    page.evaluate((v) => void ((window as unknown as Harness).__savedReply = v), on);
  await savedReply(true);
  await emit(page, "mail-changed-event", { accountId: 1, draftsOnly: true });
  await expect(page.getByText("A draft is saved in this conversation.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Show it" }).click();
  await expect
    .poll(() => asked(page, "main_window_command"))
    .toEqual([{ command: "reply", aboutConversation: true }]);
  // Sent, or discarded.
  await savedReply(false);
  await emit(page, "mail-changed-event", { accountId: 1, draftsOnly: true });
  await expect(page.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
});

test("the menu bar's commands work here, or hand over", async ({ page }) => {
  await openWindow(page);
  const states = (await asked(page, "menu_bar_update")).at(-1)!.items as {
    id: string;
    enabled: boolean;
  }[];
  const on = new Set(states.filter((s) => s.enabled).map((s) => s.id));
  for (const id of ["find", "print", "original", "reply", "new"]) expect(on).toContain(id);
  for (const id of ["archive", "trash", "openWindow", "sidebar", "reader"])
    expect(on).not.toContain(id);
  await emit(page, "menu-command-event", "archive");
  await emit(page, "menu-command-event", "new");
  await emit(page, "menu-command-event", "find");
  await expect(page.getByRole("search", { name: "Find in this conversation" })).toBeVisible();
  expect(await asked(page, "main_window_command")).toEqual([
    { command: "new", aboutConversation: false },
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("search")).toHaveCount(0);
});

test("the text size follows the main window's", async ({ page }) => {
  await openWindow(page);
  const zoom = () =>
    page.locator(".reader-scroll header").evaluate((h) => getComputedStyle(h).zoom);
  expect(await zoom()).toBe("1");
  await emit(page, "page-setting-event", {
    window: "main",
    key: "prefs.textSize",
    value: '"large"',
  });
  await expect.poll(zoom).toBe("1.15");
});

test.describe("from the main window", () => {
  const shell = async (page: Page, width = 1200) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(
      "/tests/browser/harness.html?mode=shell&rows=1&conversation=all&windowEvents=1",
    );
    await expect(page.getByRole("option").first()).toBeVisible();
  };
  const opened = (page: Page) => asked(page, "conversation_window_open");

  for (const width of [1200, 620])
    test(`a double-click opens it, one click doesn't (${width}px wide)`, async ({ page }) => {
      await shell(page, width);
      await page.getByRole("option").nth(1).click();
      await expect(page.locator(".reader-scroll")).toBeVisible();
      expect(await opened(page)).toEqual([]);
      await shell(page, width);
      const row = page.getByRole("option").first();
      const id = Number(await row.evaluate((r) => r.id.replace(/\D/g, "")));
      await row.dblclick();
      await expect.poll(() => opened(page)).toEqual([{ threadId: id }]);
    });

  test("the right-click menu and the menu bar open it", async ({ page }) => {
    await shell(page);
    await page.getByRole("option").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Open in new window/ }).click();
    await expect.poll(() => opened(page)).toHaveLength(1);
    await page.getByRole("option").first().click();
    await emit(page, "menu-command-event", "openWindow");
    await expect.poll(() => opened(page)).toHaveLength(2);
  });

  test("Search from its window leaves Settings", async ({ page }) => {
    await shell(page);
    const hand = (command: string) =>
      emit(page, "main-window-command-event", { command, threadId: null });
    const box = page.locator("#title-search");
    await hand("settings");
    await expect(box).toHaveCount(0);
    await hand("search");
    await expect(box).toBeFocused();
    await hand("settings");
    await expect(box).toHaveCount(0);
    await hand("searchOptions");
    await expect(page.getByRole("dialog", { name: "Search options" })).toBeVisible();
  });

  test("a reply asked for in its window is written here", async ({ page }) => {
    await shell(page);
    const row = page.getByRole("option").first();
    const id = Number(await row.evaluate((r) => r.id.replace(/\D/g, "")));
    await emit(page, "main-window-command-event", { command: "reply", threadId: id });
    await expect(page.locator("[data-inline-reply]")).toBeVisible();
    await expect(row).toHaveAttribute("aria-selected", "true");
  });

  test("Reply from its window goes on with the reply being written", async ({ page }) => {
    await shell(page);
    const row = page.getByRole("option").first();
    const id = Number(await row.evaluate((r) => r.id.replace(/\D/g, "")));
    await emit(page, "main-window-command-event", { command: "reply", threadId: id });
    const text = page.locator("[data-inline-reply] .ProseMirror");
    await expect(text).toBeFocused();
    await page.keyboard.insertText("See you there");
    // Off to another conversation, then asked for again from the window.
    await page.getByRole("option").nth(1).click();
    await expect(text).toHaveCount(0);
    await emit(page, "main-window-command-event", { command: "reply", threadId: id });
    await expect(page.locator("[data-inline-reply]")).toHaveCount(1);
    await expect(text).toContainText("See you there");
  });
});
