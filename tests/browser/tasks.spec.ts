import { expect, type Page, test } from "@playwright/test";
import { openMoreView } from "./sidebar";

/**
 * Tasks from emails: the form over the reader, filled in by AI without
 * replacing what was typed, one toast whose Undo takes back the task and
 * the archive, sent only once Undo is over, and the line on the email.
 * Designed with the owner, 2026-12-27.
 */

const SHELL = "/tests/browser/harness.html?mode=shell&rows=3";
/** Past Undo (`SEND_AFTER_MS`). */
const UNDO_OVER_MS = 7000;

type W = {
  __order?: string[];
  __fillTask?: (fields: { title: string | null; due: string | null; notes: string | null }) => void;
  __failTask?: { kind: string; message: string };
  __failConnect?: string;
  __refuseThreads?: number[];
  __holdChanges(): void;
  __releaseChanges(): void;
  __changesWaiting?: string[];
};
const asked = (page: Page, name: string) =>
  page.evaluate(
    (n) => ((window as unknown as W).__order ?? []).filter((o) => o.startsWith(n)),
    name,
  );
/** What the form sent, without the email's ID. */
const added = async (page: Page) => {
  const last = (await asked(page, "email_task_add ")).at(-1)!;
  const { messageId, ...task } = JSON.parse(last.slice("email_task_add ".length));
  expect(messageId).toEqual(expect.any(Number));
  return task;
};
const form = (page: Page) => page.getByRole("dialog", { name: "New task" });
const notesTop = (page: Page) =>
  form(page)
    .getByLabel("Notes")
    .evaluate((el: HTMLElement) => el.offsetTop);
const card = (page: Page) => page.getByText(/^Task in Todoist/);
const undo = (page: Page) =>
  page.getByRole("status").getByRole("button", { name: "Undo", exact: true });

/** The shell in All Mail, where an archived conversation stays open, on a
 *  clock the test moves (Undo's seconds). */
async function open(page: Page, extra = "&todoist=1") {
  await page.clock.install({ time: new Date(2026, 11, 27, 9, 0) });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(SHELL + extra);
  await openMoreView(page, "All Mail");
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
}

test("⇧T opens the form at once with the defaults, and Return adds and archives", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("Shift+T");
  const title = form(page).getByLabel("Title");
  await expect(title).toBeFocused();
  await expect(title).not.toHaveValue("");
  await expect(form(page).getByLabel("Due", { exact: true })).toHaveValue("2026-12-27");
  await expect(form(page).getByLabel("Archive the email")).toBeChecked();
  // No AI chosen here: nothing is asked, and nothing says it was.
  await expect(form(page).getByRole("status")).toHaveCount(0);
  expect(await asked(page, "ai_task_fields")).toEqual([]);

  await title.fill("Send Priya the form");
  await page.keyboard.press("Enter");
  await expect(form(page)).toHaveCount(0);
  await expect(page.getByRole("status").getByText("Task added and email archived")).toBeVisible();
  expect(await added(page)).toEqual({
    title: "Send Priya the form",
    due: "2026-12-27",
    notes: "",
    link: true,
  });

  // Saved and shown at once, but sent, and opened, only after Undo.
  await expect(card(page)).toHaveText("Task in Todoist · Due today");
  await expect(page.getByRole("button", { name: "Open task" })).toHaveCount(0);
  expect(await asked(page, "email_task_send")).toEqual([]);
  await page.clock.fastForward(UNDO_OVER_MS);
  await page.getByRole("button", { name: "Open task" }).click();
  await expect.poll(() => asked(page, "email_task_open")).toEqual(["email_task_open 1"]);
  expect(await asked(page, "email_task_send")).toEqual(["email_task_send 1"]);
});

test("Undo takes back the task and brings back the email", async ({ page }) => {
  await open(page);
  const archive = page.locator("[data-toolbar-end] button").first();
  await page.keyboard.press("Shift+T");
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("z");
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => asked(page, "email_task_undo")).toEqual(["email_task_undo 1"]);
  await page.clock.fastForward(UNDO_OVER_MS);
  expect(await asked(page, "email_task_send")).toEqual([]);
});

test("without archiving, the email stays, and the choice is remembered", async ({ page }) => {
  await open(page);
  const archive = page.locator("[data-toolbar-end] button").first();
  await page.keyboard.press("Shift+T");
  await form(page).getByLabel("Archive the email").uncheck();
  await form(page).getByRole("button", { name: "Clear the due date" }).click();
  await expect(form(page).getByRole("button", { name: "Add a due date" })).toBeFocused();
  await form(page).getByRole("button", { name: "Leave out the link" }).click();
  await expect(form(page).getByLabel("Notes")).toBeFocused();
  await page.keyboard.insertText("Two copies");
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await expect(page.getByRole("status").getByText("Task added", { exact: true })).toBeVisible();
  expect(await added(page)).toMatchObject({ due: null, notes: "Two copies", link: false });
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await undo(page).click();
  await expect(card(page)).toHaveCount(0);
  await page.keyboard.press("Shift+T");
  await expect(form(page).getByLabel("Archive the email")).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
});

test("AI fills in what the email says, never what was typed", async ({ page }) => {
  await open(page, "&todoist=1&fill=apple");
  await page.keyboard.press("Shift+T");
  const status = form(page).getByRole("status");
  await expect(status).toHaveText("Filling in with Apple Intelligence…");
  await expect.poll(() => asked(page, "ai_task_fields")).not.toEqual([]);
  // The fields wait empty, and nothing unseen can be added.
  await expect(form(page).getByLabel("Title")).toBeFocused();
  await expect(form(page).getByLabel("Title")).toHaveValue("");
  await expect(form(page).getByLabel("Due", { exact: true })).toHaveCount(0);
  await expect(form(page).getByRole("button", { name: "Add to Todoist" })).toBeDisabled();
  // Typed while it reads.
  await form(page).getByLabel("Title").fill("My own words");
  await expect(form(page).getByLabel("Title")).toHaveValue("My own words");
  // Its place in the form, which is still growing in.
  const top = await notesTop(page);
  await page.evaluate(() =>
    (window as unknown as W).__fillTask!({
      title: "Send Priya the signed form",
      due: "2026-12-31",
      notes: "The office closes early",
    }),
  );
  await expect(status).toHaveText("Filled in with Apple Intelligence");
  await expect(form(page).getByLabel("Title")).toHaveValue("My own words");
  await expect(form(page).getByLabel("Due", { exact: true })).toHaveValue("2026-12-31");
  await expect(form(page).getByLabel("Notes")).toHaveValue("The office closes early");
  // The answer moves nothing.
  expect(await notesTop(page)).toBe(top);
});

test("Skip, or an answer with nothing in it, shows the defaults", async ({ page }) => {
  await open(page, "&todoist=1&fill=apple");
  const title = form(page).getByLabel("Title");
  const defaults = async () => {
    await expect(title).not.toHaveValue("");
    await expect(form(page).getByLabel("Due", { exact: true })).toHaveValue("2026-12-27");
    await expect(form(page).getByRole("status")).toHaveText("");
    await expect(form(page).getByRole("button", { name: "Add to Todoist" })).toBeEnabled();
  };
  const answer = (words: string | null) =>
    page.evaluate(
      (w) => (window as unknown as W).__fillTask!({ title: w, due: null, notes: null }),
      words,
    );
  const requests = async () => (await asked(page, "ai_task_fields")).length;
  await page.keyboard.press("Shift+T");
  await expect.poll(requests).toBeGreaterThan(0);
  const stopped = (await asked(page, "ai_cancel")).length;
  await form(page).getByRole("button", { name: "Skip" }).click();
  await defaults();
  // The provider is told to stop, too.
  await expect.poll(async () => (await asked(page, "ai_cancel")).length).toBe(stopped + 1);
  await expect(title).toBeFocused();
  // Its late answer changes nothing.
  await answer("Too late");
  await defaults();
  await expect(title).not.toHaveValue("Too late");
  await page.keyboard.press("Escape");

  // React's strict mode asks twice in development, so more, not one more.
  const before = await requests();
  await page.keyboard.press("Shift+T");
  await expect.poll(requests).toBeGreaterThan(before);
  await answer(null);
  await defaults();
});

test("a task that couldn't be added comes back with what was typed", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+T");
  await form(page).getByLabel("Title").fill("Call Priya");
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await expect(form(page)).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as W).__failTask = {
      kind: "task_app_signed_out",
      message: "Todoist signed the app out.",
    };
  });
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(form(page).getByRole("alert")).toHaveText("Todoist signed the app out.");
  await expect(form(page).getByLabel("Title")).toHaveValue("Call Priya");
  // No field takes what's being typed somewhere else as it opens.
  await expect(form(page)).toBeFocused();
  await expect(card(page)).toHaveCount(0);
  // Archived already, so that isn't offered again.
  await expect(form(page).getByLabel("Archive the email")).toHaveCount(0);
  // Why connecting failed is said in the form, not under it.
  await page.evaluate(() => {
    (window as unknown as W).__failConnect = "Couldn’t reach Todoist.";
  });
  await form(page).getByRole("button", { name: "Connect Todoist…" }).click();
  await expect(form(page).getByRole("alert")).toHaveText("Couldn’t reach Todoist.");
  // Connected again from here, which adds nothing by itself.
  await form(page).getByRole("button", { name: "Connect Todoist…" }).click();
  await expect(form(page).getByRole("button", { name: "Add to Todoist" })).toBeEnabled();
  expect(await asked(page, "email_task_add")).toHaveLength(1);
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await expect(form(page)).toHaveCount(0);
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(page.getByRole("button", { name: "Open task" })).toBeVisible();
});

test("what an earlier run left is sent, or asked about if it may have arrived", async ({
  page,
}) => {
  await open(page, "&todoist=1&unsent=waiting");
  await expect.poll(() => asked(page, "email_task_send")).toEqual(["email_task_send 90"]);
  await expect(form(page)).toHaveCount(0);

  await page.goto(`${SHELL}&todoist=1&unsent=maybe`);
  await expect(form(page).getByRole("alert")).toContainText("may already be in Todoist");
  await expect(form(page).getByLabel("Title")).toHaveValue("Call Priya");
  // Rust keeps it until the form is closed.
  expect(await asked(page, "email_task_")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect.poll(() => asked(page, "email_task_")).toEqual(["email_task_forget 90"]);
});

test("a second press doesn't add a second task", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+T");
  // Both before React draws the button off, as a double click can be.
  await form(page)
    .getByRole("button", { name: "Add to Todoist" })
    .evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await expect(form(page)).toHaveCount(0);
  expect(await asked(page, "email_task_add")).toHaveLength(1);
});

test("when the archive is refused, its toast's Undo still takes back the task", async ({
  page,
}) => {
  await open(page);
  await page.keyboard.press("Shift+T");
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__refuseThreads = Array.from({ length: 50 }, (_, i) => i);
    w.__holdChanges();
  });
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await page.waitForFunction(() => (window as unknown as W).__changesWaiting?.length === 1);
  // Refused late in the task's wait, which starts again with this toast.
  await page.clock.fastForward(5000);
  await page.evaluate(() => (window as unknown as W).__releaseChanges());
  await expect(page.getByText(/^Task added, but couldn’t archive the email/)).toBeVisible();
  await expect(card(page)).toBeVisible();
  await page.clock.fastForward(3000);
  expect(await asked(page, "email_task_send")).toEqual([]);
  await undo(page).click();
  await expect(card(page)).toHaveCount(0);
  await page.clock.fastForward(UNDO_OVER_MS);
  expect(await asked(page, "email_task_undo")).toEqual(["email_task_undo 1"]);
  expect(await asked(page, "email_task_send")).toEqual([]);
});

test("the menus have it once Todoist is connected, and ⌘K shows where to connect it", async ({
  page,
}) => {
  await open(page, "");
  const row = page.getByRole("option").first();
  await row.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Reply all/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^Create a task/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.keyboard.press("ControlOrMeta+K");
  await page.keyboard.insertText("create a task");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Integrations" })).toBeVisible();
  await page.getByRole("button", { name: "Connect Todoist" }).click();
  await expect(page.getByText("Connected. New tasks go to your Inbox.")).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Create a task/ }).click();
  await expect(form(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);

  // The open email's own menu too.
  await page.locator("section[data-message-id] button[aria-expanded]").first().click({
    button: "right",
  });
  await page.getByRole("menuitem", { name: "Create a task…" }).click();
  await expect(form(page)).toBeVisible();
});

test("with several emails, the form says the whole conversation is archived", async ({ page }) => {
  await open(page, "&todoist=1&conversation=all");
  await page.keyboard.press("Shift+T");
  await expect(form(page).getByLabel("Archive the conversation")).toBeChecked();
  await form(page).getByRole("button", { name: "Add to Todoist" }).click();
  await expect(page.getByText("Task added and conversation archived")).toBeVisible();
});
