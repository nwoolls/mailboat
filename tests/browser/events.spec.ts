import { expect, type Page, test } from "@playwright/test";
import type { EventFields } from "../../src/platform/tauri/bindings";
import { openMoreView } from "./sidebar";

/**
 * Calendar events from emails: the form, which shares its frame, its AI and
 * its wait for Undo with a task's (`tasks.spec.ts`), so what's here is what
 * an event has of its own. Designed with the owner, 2026-12-27.
 */

const SHELL = "/tests/browser/harness.html?mode=shell&rows=3";
/** Past Undo (`SEND_AFTER_MS`). */
const UNDO_OVER_MS = 7000;
const EMAIL_TEXT = "Let’s meet at the trailhead on Saturday at 10.";

type W = {
  __order?: string[];
  __fillEvent?: (fields: EventFields) => void;
  __lateFill?: (fields: EventFields) => void;
  __startEvent?: () => void;
  __failEvent?: string;
  __failSignIn?: boolean;
  __releaseThreads?: () => void;
  __menuCommand: (id: string) => Promise<void>;
};
const asked = (page: Page, name: string) =>
  page.evaluate(
    (n) => ((window as unknown as W).__order ?? []).filter((o) => o.startsWith(n)),
    name,
  );
/** What the form sent, without the email's ID. */
const added = async (page: Page) => {
  const last = (await asked(page, "email_event_add ")).at(-1)!;
  const { messageId, ...event } = JSON.parse(last.slice("email_event_add ".length));
  expect(messageId).toEqual(expect.any(Number));
  return event;
};
const form = (page: Page) => page.getByRole("dialog", { name: "New event" });
const add = (page: Page) => form(page).getByRole("button", { name: "Add to Calendar" });
const notesTop = (page: Page) =>
  form(page)
    .getByLabel("Notes")
    .evaluate((el: HTMLElement) => el.offsetTop);
const card = (page: Page) => page.getByText(/^On your calendar/);
const JORDAN = { name: "Jordan Park", email: "jordan@x.example" };
const PRIYA = { name: null, email: "priya@x.example" };

/** The shell in All Mail, where an archived conversation stays open, on a
 *  clock the test moves (Undo's seconds). */
async function open(page: Page, extra = "") {
  await page.clock.install({ time: new Date(2026, 11, 27, 9, 20) });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(SHELL + extra);
  await openMoreView(page, "All Mail");
  await page.getByRole("option").first().click();
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
}
/** From the conversation's right-click menu. */
async function create(page: Page) {
  await page.getByRole("option").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Create an event…" }).click();
  await expect(form(page)).toBeVisible();
}

test("the form starts with the email's people and text, and invites no one", async ({ page }) => {
  await open(page);
  await create(page);
  const title = form(page).getByLabel("Title");
  await expect(title).toBeFocused();
  await expect(title).not.toHaveValue("");
  await expect(form(page).getByLabel("First day")).toHaveValue("2026-12-27");
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveValue("10:00");
  await expect(form(page).getByLabel("End", { exact: true })).toHaveValue("11:00");
  await expect(form(page).getByLabel("Notes")).toHaveValue(EMAIL_TEXT);
  await expect(form(page).getByLabel("Invite")).not.toBeChecked();
  await expect(form(page).getByLabel("Archive the email")).not.toBeChecked();
  expect(await asked(page, "ai_event_fields")).toEqual([]);

  await title.fill("Cabin weekend");
  await form(page).getByLabel("Where").fill("Trailhead");
  await page.keyboard.press("Enter");
  await expect(form(page)).toHaveCount(0);
  await expect(page.getByRole("status").getByText("Event added", { exact: true })).toBeVisible();
  expect(await added(page)).toEqual({
    title: "Cabin weekend",
    date: "2026-12-27",
    lastDate: "2026-12-27",
    hours: { start: "10:00", end: "11:00" },
    place: "Trailhead",
    guests: [JORDAN, PRIYA],
    invite: false,
    notes: EMAIL_TEXT,
    link: true,
  });

  // Saved and shown at once, but sent, and opened, only after Undo.
  await expect(card(page)).toHaveText(
    /^On your calendar · Sun, Dec 27, 10:00 – 11:00\sAM · Trailhead$/,
  );
  expect(await asked(page, "email_event_send")).toEqual([]);
  await page.clock.fastForward(UNDO_OVER_MS);
  await page.getByRole("button", { name: "Open event" }).click();
  await expect.poll(() => asked(page, "email_event_open")).toEqual(["email_event_open 1"]);
  expect(await asked(page, "email_event_send")).toEqual(["email_event_send 1"]);
});

test("Undo takes back the event and the archive, which is remembered", async ({ page }) => {
  await open(page);
  const archive = page.locator("[data-toolbar-end] button").first();
  await create(page);
  await form(page).getByLabel("Archive the email").check();
  await expect(form(page).getByLabel("Notes")).toHaveValue(EMAIL_TEXT);
  await add(page).click();
  await expect(page.getByText("Event added and email archived")).toBeVisible();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("z");
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await expect(card(page)).toHaveCount(0);
  await page.clock.fastForward(UNDO_OVER_MS);
  expect(await asked(page, "email_event_undo")).toEqual(["email_event_undo 1"]);
  expect(await asked(page, "email_event_send")).toEqual([]);
  // Its own choice, not the task form's.
  await create(page);
  await expect(form(page).getByLabel("Archive the email")).toBeChecked();
});

test("the times move together, past midnight and around All day", async ({ page }) => {
  await open(page);
  await create(page);
  const label = (name: string) => form(page).getByLabel(name, { exact: true });
  const [start, end, allDay] = ["Start", "End", "All day"].map(label);
  const last = label("Last day");
  await end!.fill("11:30");
  await start!.fill("13:00");
  await expect(end!).toHaveValue("14:30");
  await expect(last).toHaveValue("2026-12-27");
  await start!.fill("23:00");
  await expect(end!).toHaveValue("00:30");
  await expect(last).toHaveValue("2026-12-28");

  await allDay!.check();
  await expect(start!).toHaveCount(0);
  await expect(last).toHaveValue("2026-12-27");
  await allDay!.uncheck();
  await expect(start!).toHaveValue("23:00");
  await allDay!.check();
  await form(page).getByLabel("First day").fill("2027-01-02");
  await add(page).click();
  await expect(card(page)).toHaveText("On your calendar · Sat, Jan 2, 2027, all day");
  expect(await added(page)).toMatchObject({
    date: "2027-01-02",
    lastDate: "2027-01-02",
    hours: null,
  });
});

test("an event can be over several days, which move together", async ({ page }) => {
  await open(page);
  await create(page);
  const label = (name: string) => form(page).getByLabel(name, { exact: true });
  await form(page).getByLabel("First day").fill("2027-06-04");
  await expect(label("Last day")).toHaveValue("2027-06-04");
  await label("Last day").fill("2027-06-06");
  await label("Start").fill("18:00");
  await label("End").fill("14:00");
  await form(page).getByLabel("First day").fill("2027-06-11");
  await expect(label("Last day")).toHaveValue("2027-06-13");
  // A day before the first stays only while it's typed.
  await label("Last day").fill("2027-06-01");
  await expect(label("Last day")).toHaveValue("2027-06-01");
  await expect(add(page)).toBeDisabled();
  await page.keyboard.press("Meta+Enter");
  await expect(form(page)).toBeVisible();
  expect(await asked(page, "email_event_add")).toEqual([]);
  await label("End").focus();
  // Ending before it starts, that's the next day.
  await expect(label("Last day")).toHaveValue("2027-06-12");
  await label("Last day").fill("2027-06-13");
  await add(page).click();
  await expect(card(page)).toHaveText(
    /^On your calendar · Fri, Jun 11, 6:00\sPM – Sun, Jun 13, 2027, 2:00\sPM$/,
  );
  expect(await added(page)).toMatchObject({
    date: "2027-06-11",
    lastDate: "2027-06-13",
    hours: { start: "18:00", end: "14:00" },
  });
});

test("AI fills in both days of a range", async ({ page }) => {
  await open(page, "&fill=apple");
  await create(page);
  await expect.poll(() => asked(page, "ai_event_fields")).not.toEqual([]);
  await page.evaluate(() =>
    (window as unknown as W).__fillEvent!({
      title: "Stay at Casa Azul",
      date: "2027-05-16",
      lastDate: "2027-05-23",
      start: null,
      end: null,
      allDay: true,
      place: null,
      notes: null,
    }),
  );
  await expect(form(page).getByLabel("First day")).toHaveValue("2027-05-16");
  await expect(form(page).getByLabel("Last day")).toHaveValue("2027-05-23");
  await expect(form(page).getByLabel("All day")).toBeChecked();
  await add(page).click();
  await expect(card(page)).toHaveText(
    "On your calendar · Sun, May 16 – Sun, May 23, 2027, all day",
  );
});

test("guests can be left out, and are invited only when asked", async ({ page }) => {
  await open(page);
  await create(page);
  await form(page).getByRole("button", { name: "Leave out Jordan Park" }).click();
  // The focus goes on to the next one, for the keyboard.
  await expect(form(page).getByRole("button", { name: "Leave out priya@x.example" })).toBeFocused();
  await form(page).getByLabel("Invite").check();
  await add(page).click();
  expect(await added(page)).toMatchObject({ guests: [PRIYA], invite: true });

  await create(page);
  for (const name of ["Jordan Park", "priya@x.example"])
    await form(page)
      .getByRole("button", { name: `Leave out ${name}` })
      .click();
  await expect(form(page).getByLabel("Invite")).toHaveCount(0);
  await expect(form(page).getByLabel("Notes")).toBeFocused();
});

test("AI fills in what the email says, the times as one", async ({ page }) => {
  await open(page, "&fill=apple");
  await create(page);
  const status = form(page).getByRole("status");
  await expect(status).toHaveText("Filling in with Apple Intelligence…");
  await expect.poll(() => asked(page, "ai_event_fields")).not.toEqual([]);
  for (const name of ["Title", "Where", "Notes"])
    await expect(form(page).getByLabel(name)).toHaveValue("");
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveCount(0);
  await expect(add(page)).toBeDisabled();
  await form(page).getByLabel("Where").fill("My place");
  // Its place in the form, which is still growing in.
  const top = await notesTop(page);
  await page.evaluate(() =>
    (window as unknown as W).__fillEvent!({
      title: "Cabin weekend",
      date: "2027-01-02",
      lastDate: null,
      start: "14:00",
      end: null,
      allDay: false,
      place: "Trailhead",
      notes: null,
    }),
  );
  await expect(status).toHaveText("Filled in with Apple Intelligence");
  await expect(form(page).getByLabel("Title")).toHaveValue("Cabin weekend");
  await expect(form(page).getByLabel("First day")).toHaveValue("2027-01-02");
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveValue("14:00");
  await expect(form(page).getByLabel("End", { exact: true })).toHaveValue("15:00");
  await expect(form(page).getByLabel("Where")).toHaveValue("My place");
  // The email's own text, where AI has none to suggest.
  await expect(form(page).getByLabel("Notes")).toHaveValue(EMAIL_TEXT);
  // The answer moves nothing.
  expect(await notesTop(page)).toBe(top);
  // All day and back keeps the times AI found.
  await form(page).getByLabel("All day").check();
  await form(page).getByLabel("All day").uncheck();
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveValue("14:00");
});

test("AI leaves the day and times alone once one is changed", async ({ page }) => {
  await open(page, "&fill=apple");
  await create(page);
  await expect.poll(() => asked(page, "ai_event_fields")).not.toEqual([]);
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__lateFill = w.__fillEvent;
  });
  // Skip shows the fields, and the answer then comes too late for any.
  await form(page).getByRole("button", { name: "Skip" }).click();
  await form(page).getByLabel("First day").fill("2027-02-03");
  await page.evaluate(() =>
    (window as unknown as W).__lateFill!({
      title: "Cabin weekend",
      date: "2027-01-02",
      lastDate: null,
      start: "14:00",
      end: null,
      allDay: false,
      place: null,
      notes: null,
    }),
  );
  await expect(form(page).getByLabel("First day")).toHaveValue("2027-02-03");
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveValue("10:00");
});

test("the email's people and text come late without replacing anything", async ({ page }) => {
  await open(page, "&start=held");
  await create(page);
  // What's added is what the form shows, so not before they're there.
  await expect(add(page)).toBeDisabled();
  await form(page).getByLabel("Notes").fill("My own words");
  await page.evaluate(() => (window as unknown as W).__startEvent!());
  await expect(form(page).getByRole("button", { name: "Leave out Jordan Park" })).toBeVisible();
  await expect(form(page).getByLabel("Notes")).toHaveValue("My own words");
  await expect(add(page)).toBeEnabled();
});

test("an event that couldn't be added comes back with what was typed", async ({ page }) => {
  await open(page);
  await create(page);
  await form(page).getByLabel("Title").fill("Call Priya");
  await form(page).getByLabel("Start", { exact: true }).fill("15:00");
  await add(page).click();
  await expect(form(page)).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as W).__failEvent = "Couldn’t reach Google Calendar.";
  });
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(form(page).getByRole("alert")).toHaveText("Couldn’t reach Google Calendar.");
  await expect(form(page).getByLabel("Title")).toHaveValue("Call Priya");
  await expect(form(page).getByLabel("Start", { exact: true })).toHaveValue("15:00");
  await expect(form(page)).toBeFocused();
  await expect(card(page)).toHaveCount(0);
  await add(page).click();
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(page.getByRole("button", { name: "Open event" })).toBeVisible();

  // Closing it instead forgets it.
  await create(page);
  await add(page).click();
  await page.evaluate(() => {
    (window as unknown as W).__failEvent = "Couldn’t reach Google Calendar.";
  });
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(form(page).getByRole("alert")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect.poll(() => asked(page, "email_event_forget")).toEqual(["email_event_forget 3"]);
});

test("an event refused for its sign-in offers a new one", async ({ page }) => {
  await open(page);
  await create(page);
  await form(page).getByLabel("Title").fill("Call Priya");
  await add(page).click();
  await page.evaluate(() => {
    (window as unknown as W).__failSignIn = true;
  });
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(form(page).getByRole("alert")).toBeVisible();
  await expect(add(page)).toHaveCount(0);
  await form(page).getByRole("button", { name: "Sign in again…" }).click();
  await expect(add(page)).toBeEnabled();
  await expect(form(page).getByLabel("Title")).toHaveValue("Call Priya");
});

test("one sign-in is enough for two events refused for it", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as unknown as W).__failSignIn = true;
  });
  for (const title of ["First", "Second"]) {
    await create(page);
    await form(page).getByLabel("Title").fill(title);
    await add(page).click();
    await expect(form(page)).toHaveCount(0);
  }
  await page.clock.fastForward(UNDO_OVER_MS);
  const signIn = form(page).getByRole("button", { name: "Sign in again…" });
  await signIn.click();
  await expect(add(page)).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(form(page).getByLabel("Title")).toHaveValue("Second");
  await expect(add(page)).toBeEnabled();
  await expect(signIn).toHaveCount(0);
});

test("with the focus lost, keys stay with the form, not the mail behind it", async ({ page }) => {
  await open(page, "&syncEvents");
  await create(page);
  // As when a clicked button goes away, where a click focuses buttons.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await expect(page.locator("body")).toBeFocused();
  const before = (await asked(page, "")).length;
  await page.keyboard.press("e");
  // The Mac's menu bar has its own shortcuts, which skip the page.
  await page.evaluate(() => (window as unknown as W).__menuCommand("archive"));
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await expect(page.locator("section[data-message-id]").first()).toBeVisible();
  expect((await asked(page, "")).slice(before)).toEqual([]);
});

test("two events refused close together open one form each", async ({ page }) => {
  // The first's conversation is slow to load, so the second's refusal, which
  // lists both, comes before its form.
  await open(page, "&refused=held");
  for (const title of ["First", "Second"]) {
    await create(page);
    await form(page).getByLabel("Title").fill(title);
    await add(page).click();
    await expect(form(page)).toHaveCount(0);
  }
  await page.clock.fastForward(UNDO_OVER_MS);
  await expect(form(page).getByLabel("Title")).toHaveValue("Second");
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as W).__releaseThreads!());
  await expect(form(page).getByLabel("Title")).toHaveValue("First");
});

test("what an earlier run left is sent", async ({ page }) => {
  await open(page, "&unsent=event");
  await expect.poll(() => asked(page, "email_event_send")).toEqual(["email_event_send 90"]);
  await expect(form(page)).toHaveCount(0);
});

test("without the calendar permission, the form asks to sign in again", async ({ page }) => {
  await open(page, "&calendar=0");
  await create(page);
  await form(page).getByLabel("Title").fill("Cabin weekend");
  await expect(add(page)).toHaveCount(0);
  await form(page).getByRole("button", { name: "Sign in again…" }).click();
  // Back with everything typed, and nothing added by itself.
  await expect(add(page)).toBeEnabled();
  await expect(form(page).getByLabel("Title")).toHaveValue("Cabin weekend");
  expect(await asked(page, "email_event_add")).toEqual([]);
});

test("an email's own menu and ⌘K have it, with no app connected", async ({ page }) => {
  await open(page);
  await page.locator("section[data-message-id] button[aria-expanded]").first().click({
    button: "right",
  });
  await page.getByRole("menuitem", { name: "Create an event…" }).click();
  await expect(form(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form(page)).toHaveCount(0);
  await page.keyboard.press("Meta+K");
  await page.keyboard.insertText("create an event");
  await page.keyboard.press("Enter");
  await expect(form(page)).toBeVisible();
});
