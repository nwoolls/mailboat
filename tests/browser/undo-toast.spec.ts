import { expect, type Page, test } from "@playwright/test";
import { openMoreView } from "./sidebar";

/**
 * The toast after an archive shows the undo key (⌘Z, Ctrl+Z on Windows) in
 * a key cap inside its Undo button, and the key still undoes.
 */
test("the Undo button shows the undo key, and z undoes the archive", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  // In All Mail an archived conversation stays listed, and its toolbar
  // button turns into Move to Inbox, so the undo shows on the same row.
  await openMoreView(page, "All Mail");
  await page.getByRole("option").first().click();
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await page.keyboard.press("e");
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);

  // Screen readers still hear "Undo"; the key cap is for the eye.
  const undo = page.getByRole("status").getByRole("button", { name: "Undo", exact: true });
  // The key shown and the one announced match the system the test runs on
  // (CI runs these on the Mac and on Windows).
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  await expect(undo.locator("kbd.keycap")).toHaveText(mac ? "⌘Z" : "Ctrl+Z");
  await expect(undo).toHaveAttribute("aria-keyshortcuts", mac ? "Meta+Z" : "Control+Z");

  await page.keyboard.press("z");
  await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  await expect(undo).toHaveCount(0);
});

test("Undo waits for the archive it undoes to go through", async ({ page }) => {
  // Opening a conversation leaves it as it was (Settings → Viewing: mark
  // read never), so the only change is the one the test makes.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  const first = page.getByRole("option").first();
  const id = await first.getAttribute("data-thread-id");
  await first.click();
  const g = () =>
    page.evaluate(() => (window as unknown as { __changesWaiting: string[] }).__changesWaiting);
  await page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
  await page.keyboard.press("e");
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  // Two frames for an undo sent at once to reach the faked Rust side: only
  // the archive is on its way, and the undo waits for it (code review).
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  expect(await g()).toEqual(["threads_set_archived:archived=true"]);
  await page.evaluate(() => (window as unknown as { __releaseChanges(): void }).__releaseChanges());
  await expect(page.locator(`[role=option][data-thread-id="${id}"]`)).toHaveCount(1);
});

test("a refused archive leaves a later archive's change in the list", async ({ page }) => {
  // Opening a conversation leaves it as it was (Settings → Viewing: mark
  // read never), so the only change is the one the test makes.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  type W = {
    __holdChanges(): void;
    __releaseChanges(): void;
    __changesWaiting: string[];
    __holdLists(): void;
    __releaseLists(): void;
    __refuseThreadChange?: boolean;
  };
  const row = (id: string | null) => page.locator(`[role=option][data-thread-id="${id}"]`);
  const first = await page.getByRole("option").nth(0).getAttribute("data-thread-id");
  const second = await page.getByRole("option").nth(1).getAttribute("data-thread-id");
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  // The first archive waits on its way to Gmail; the second, for the same
  // account, waits behind it.
  await row(first).click();
  await page.keyboard.press("e");
  await expect(row(first)).toHaveCount(0);
  await row(second).click();
  await page.keyboard.press("e");
  await expect(row(second)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as W).__changesWaiting.length))
    .toBe(1);
  // Gmail refuses the first and takes the second. The lists read again
  // afterwards wait, so only what the failure itself writes shows.
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__refuseThreadChange = true;
    w.__holdLists();
    w.__releaseChanges();
  });
  await expect(page.getByText("Gmail refused the change")).toBeVisible();
  // Two frames for anything written after the failure to be drawn.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  await expect(row(second)).toHaveCount(0);
  // The list read again brings the refused one back (the harness's Inbox
  // lists archived rows too, so the second isn't checked there).
  await page.evaluate(() => (window as unknown as W).__releaseLists());
  await expect(row(first)).toHaveCount(1);
});

type Partly = {
  __refuseThreads?: number[];
  __threadsSent?: string[];
  __holdChanges(): void;
  __releaseChanges(): void;
  __changesWaiting?: string[];
};
const sent = (page: Page) =>
  page.evaluate(() => [...((window as unknown as Partly).__threadsSent ?? [])]);

/** The Undos sent that put emails' labels back. */
const putBack = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((c) =>
      c.startsWith("threads_undo_move:"),
    ),
  );

/**
 * Two unopened conversations picked in the Inbox, the second refused by
 * Gmail. `extra` adds to the harness's URL.
 */
async function pickTwoAndRefuseOne(page: Page, extra = "") {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1&strict=0${extra}`);
  const rows = page.getByRole("option");
  const first = Number(await rows.nth(0).getAttribute("data-thread-id"));
  const second = Number(await rows.nth(1).getAttribute("data-thread-id"));
  await rows.nth(0).click({ modifiers: ["Meta"] });
  await rows.nth(1).click({ modifiers: ["Meta"] });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.evaluate((id) => ((window as unknown as Partly).__refuseThreads = [id]), second);
  return { first, second };
}

test("an archive Gmail takes only partly says so, and Undo puts back what went through", async ({
  page,
}) => {
  const { first, second } = await pickTwoAndRefuseOne(page);
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await expect(toast).toContainText(
    "Couldn’t archive 1 of 2 conversations: Gmail refused the change",
  );
  // The lists are read again, and the refused one is back.
  await expect(page.locator(`[role=option][data-thread-id="${second}"]`)).toHaveCount(1);
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() => sent(page))
    .toEqual([`archived=true:${first}`, `archived=false:${first}`]);
  // Undo's own line stays, not cleared with the toast it came from.
  await expect(toast).toContainText("Conversation moved to Inbox");
});

test("one account refusing its part of an archive doesn't stop the other's", async ({ page }) => {
  // The two rows belong to different accounts, so each sends its own
  // request, and the second account's fails outright.
  const { first } = await pickTwoAndRefuseOne(page, "&accounts=2&workRows=1");
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.keyboard.press("e");
  // One request per account, so the refusal is a whole request's.
  await expect
    .poll(() => page.evaluate(() => [...((window as unknown as Partly).__changesWaiting ?? [])]))
    .toEqual(["threads_set_archived:archived=true", "threads_set_archived:archived=true"]);
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Couldn’t archive 1 of 2 conversations");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(() => sent(page))
    .toEqual([`archived=true:${first}`, `archived=false:${first}`]);
});

test("Undo pressed before Gmail answers puts back only what went through, once", async ({
  page,
}) => {
  const { first } = await pickTwoAndRefuseOne(page);
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  // The refusal still shows, with no second Undo.
  await expect(toast).toContainText("Couldn’t archive 1 of 2 conversations");
  await expect(toast.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  await expect
    .poll(() => sent(page))
    .toEqual([`archived=true:${first}`, `archived=false:${first}`]);
});

type Held = Partly & { __releaseChange(n?: number): void };
/** The commands on their way to Gmail, held by the test. */
const waiting = async (page: Page) =>
  (await page.evaluate(() => [...((window as unknown as Partly).__changesWaiting ?? [])])).map(
    (c) => c.split(":")[1],
  );
const releaseOne = (page: Page) =>
  page.evaluate(() => (window as unknown as Held).__releaseChange());

test("Undo pressed before Gmail answers goes before a later change", async ({ page }) => {
  const { first, second } = await pickTwoAndRefuseOne(page);
  await page.evaluate(() => {
    const w = window as unknown as Partly;
    w.__refuseThreads = [];
    w.__holdChanges();
  });
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("2 conversations archived");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  // Said at once, while Gmail still has the archive.
  await expect(toast).toContainText("2 conversations moved to Inbox");
  // A later change in the same account, with an Undo of its own.
  const third = page.getByRole("option").first();
  const id = Number(await third.getAttribute("data-thread-id"));
  await third.click();
  await page.keyboard.press("#");
  await expect(toast).toContainText("Conversation moved to Trash");
  expect(await waiting(page)).toEqual(["archived=true"]);
  await releaseOne(page);
  await expect.poll(() => waiting(page)).toEqual(["archived=false"]);
  await releaseOne(page);
  await expect.poll(() => waiting(page)).toEqual(["trashed=true"]);
  // The archive's Undo doesn't take the Trash's away.
  await expect(toast).toContainText("Conversation moved to Trash");
  await releaseOne(page);
  await expect
    .poll(() => sent(page))
    .toEqual([
      `archived=true:${first},${second}`,
      `archived=false:${first},${second}`,
      `trashed=true:${id}`,
    ]);
});

test("Undo pressed between two accounts' answers undoes each once", async ({ page }) => {
  const { first, second } = await pickTwoAndRefuseOne(page, "&accounts=2&workRows=1");
  await page.evaluate(() => {
    const w = window as unknown as Partly;
    w.__refuseThreads = [];
    w.__holdChanges();
  });
  await page.keyboard.press("e");
  await expect.poll(() => waiting(page)).toHaveLength(2);
  // The first account answers, then Undo, then the second.
  await releaseOne(page);
  await expect.poll(() => sent(page)).toEqual([`archived=true:${first}`]);
  const toast = page.getByRole("status");
  const undo = toast.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect(toast).toContainText("2 conversations moved to Inbox");
  // A later action: its toast and Undo stay through both Undos.
  const third = page.getByRole("option").first();
  const id = Number(await third.getAttribute("data-thread-id"));
  await third.click();
  await page.keyboard.press("#");
  await expect(toast).toContainText("Conversation moved to Trash");
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  await expect.poll(async () => (await sent(page)).length).toBe(5);
  await expect(toast).toContainText("Conversation moved to Trash");
  await expect(undo).toBeVisible();
  expect((await sent(page)).toSorted()).toEqual(
    [
      `trashed=true:${id}`,
      `archived=true:${first}`,
      `archived=true:${second}`,
      `archived=false:${second}`,
      `archived=false:${first}`,
    ].toSorted(),
  );
});

test("an Undo pressed before Gmail answers says when Gmail refuses it", async ({ page }) => {
  const { first, second } = await pickTwoAndRefuseOne(page);
  await page.evaluate(() => {
    const w = window as unknown as Partly;
    w.__refuseThreads = [];
    w.__holdChanges();
  });
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await releaseOne(page);
  await expect.poll(() => waiting(page)).toEqual(["archived=false"]);
  await page.evaluate(
    (ids) => ((window as unknown as Partly).__refuseThreads = ids),
    [first, second],
  );
  await releaseOne(page);
  await expect(toast).toContainText("Couldn’t move to Inbox: Gmail refused the change");
});

test("Undo leaves alone a conversation the archive found already archived", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  // In All Mail an archived conversation stays listed.
  await openMoreView(page, "All Mail");
  const rows = page.getByRole("option");
  const first = Number(await rows.nth(0).getAttribute("data-thread-id"));
  const second = Number(await rows.nth(1).getAttribute("data-thread-id"));
  await rows.nth(0).click();
  await page.keyboard.press("e");
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  // The archived one and one still in the Inbox, archived together.
  await rows.nth(1).click({ modifiers: ["Meta"] });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("2 conversations archived");
  await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
  // Only the one that was in the Inbox goes back there.
  await expect
    .poll(() => sent(page))
    .toEqual([
      `archived=true:${first}`,
      `archived=true:${first},${second}`,
      `archived=false:${second}`,
    ]);
});

test("Undo doesn't trust a row an earlier change is still on its way to", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await openMoreView(page, "All Mail");
  const rows = page.getByRole("option");
  const first = Number(await rows.nth(0).getAttribute("data-thread-id"));
  const second = Number(await rows.nth(1).getAttribute("data-thread-id"));
  type W = Partly & { __refuseThreadChange?: boolean };
  await page.evaluate(() => (window as unknown as W).__holdChanges());
  // The first archive shows at once, but waits on its way to Gmail.
  await rows.nth(0).click();
  await page.keyboard.press("e");
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  // Archived again with an Inbox one, and undone before Gmail answers.
  await rows.nth(1).click({ modifiers: ["Meta"] });
  await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("2 conversations archived");
  await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
  // Gmail refuses the first archive and takes the second, so both
  // conversations changed, and Undo puts both back.
  await page.evaluate(() => {
    const w = window as unknown as W;
    w.__refuseThreadChange = true;
    w.__releaseChanges();
  });
  await expect
    .poll(() => sent(page))
    .toEqual([`archived=true:${first},${second}`, `archived=false:${first},${second}`]);
});

test("Undo of Mute brings the conversation back to the Inbox while another's change is on its way", async ({
  page,
}) => {
  const { first, second } = await allMail(page);
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.locator(`[data-thread-id="${first}"]`).click();
  await page.keyboard.press("s");
  await expect.poll(() => waiting(page)).toHaveLength(1);
  await page.locator(`[data-thread-id="${second}"]`).click();
  await page.keyboard.press("m");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Conversation muted");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  await expect
    .poll(async () => (await sent(page)).filter((c) => c.endsWith(`:${second}`)))
    .toEqual([`muted=true:${second}`, `muted=false:${second}`, `archived=false:${second}`]);
});

test("Undo of Mute brings back a conversation still being marked read", async ({ page }) => {
  const { first } = await allMail(page);
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.locator(`[data-thread-id="${first}"]`).click();
  await page.keyboard.press("u");
  await expect.poll(() => waiting(page)).toEqual([expect.stringMatching(/^read=/)]);
  await page.keyboard.press("m");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Conversation muted");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  await expect
    .poll(async () => (await sent(page)).filter((c) => !c.startsWith("read=")))
    .toEqual([`muted=true:${first}`, `muted=false:${first}`, `archived=false:${first}`]);
});

test("a late Undo of Mute goes by Rust, not by a row still showing a refused archive", async ({
  page,
}) => {
  // The third conversation is the second account's.
  const { first, third } = await allMail(page, "&accounts=2&workRows=2");
  const row = (id: number) => page.locator(`[data-thread-id="${id}"]`);
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  const archive = page.locator("[data-toolbar-end] button").first();
  for (const id of [first, third]) {
    await row(id).click();
    await expect(archive).toHaveAttribute("aria-label", /^Archive/);
    await page.keyboard.press("e");
    await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  }
  await expect.poll(() => waiting(page)).toHaveLength(2);
  // Gmail refuses the first archive. The lists aren't read again until the
  // other account answers, so its row still shows it archived.
  await page.evaluate((id) => ((window as unknown as Partly).__refuseThreads = [id]), first);
  await releaseOne(page);
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Gmail refused the change");
  await row(first).click();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  // Muted, with Gmail's answer in before Undo is pressed.
  await page.keyboard.press("m");
  await expect(toast).toContainText("Conversation muted");
  await expect.poll(() => waiting(page)).toHaveLength(2);
  await page.evaluate(() => (window as unknown as Held).__releaseChange(1));
  await expect.poll(() => sent(page)).toEqual([`muted=true:${first}`]);
  await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  await expect
    .poll(async () => (await sent(page)).filter((c) => c.endsWith(`:${first}`)))
    .toEqual([`muted=true:${first}`, `muted=false:${first}`, `archived=false:${first}`]);
});

for (const early of [false, true])
  test(`Undo of a move to Trash, pressed ${early ? "before" : "after"} Gmail answers, brings it back to the Inbox`, async ({
    page,
  }) => {
    const { first } = await allMail(page);
    const row = page.locator(`[data-thread-id="${first}"]`);
    const archive = page.locator("[data-toolbar-end] button").first();
    await row.click();
    await expect(archive).toHaveAttribute("aria-label", /^Archive/);
    if (early) await page.evaluate(() => (window as unknown as Partly).__holdChanges());
    await page.keyboard.press("v");
    await page.getByRole("combobox", { name: "Move to" }).fill("trash");
    await page.keyboard.press("Enter");
    const toast = page.getByRole("status");
    await expect(toast).toContainText("Conversation moved to Trash");
    if (early) await expect.poll(() => waiting(page)).toEqual(["trashed=true"]);
    else await expect.poll(() => sent(page)).toEqual([`trashed=true:${first}`]);
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(toast).toContainText("Conversation moved to Inbox");
    if (early) await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
    // Gmail's untrash leaves the Inbox out, so it takes both.
    await expect
      .poll(() => sent(page))
      .toEqual([`trashed=true:${first}`, `trashed=false:${first}`, `archived=false:${first}`]);
    await row.click();
    await expect(archive).toHaveAttribute("aria-label", /^Archive/);
  });

for (const early of [false, true])
  test(`Undo of Report spam, pressed ${early ? "before" : "after"} Gmail answers, leaves an archived conversation archived`, async ({
    page,
  }) => {
    const { first } = await allMail(page);
    const row = page.locator(`[data-thread-id="${first}"]`);
    const archive = page.locator("[data-toolbar-end] button").first();
    const toast = page.getByRole("status");
    await row.click();
    await page.keyboard.press("e");
    await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
    await expect.poll(() => sent(page)).toEqual([`archived=true:${first}`]);
    if (early) await page.evaluate(() => (window as unknown as Partly).__holdChanges());
    await page.keyboard.press("!");
    await expect(toast).toContainText("Conversation reported as spam");
    if (early) await expect.poll(() => waiting(page)).toEqual(["spam=true"]);
    else
      await expect.poll(() => sent(page)).toEqual([`archived=true:${first}`, `spam=true:${first}`]);
    await expect(row).toHaveCount(0);
    await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
    await expect(toast).toContainText("Conversation moved back");
    if (early) await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
    // Its emails are put back, not Not spam, which moves it to the Inbox.
    await expect.poll(() => putBack(page)).toEqual([`threads_undo_move:m${first * 1000 + 1}`]);
    // Listed again only once it's out of Spam.
    await expect(row).toHaveCount(1);
    await row.click();
    await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
    expect(await sent(page)).toEqual([`archived=true:${first}`, `spam=true:${first}`]);
  });

for (const early of [false, true])
  test(`Undo of Report spam, pressed ${early ? "before" : "after"} Gmail answers, says when Gmail refuses it`, async ({
    page,
  }) => {
    const { first } = await allMail(page);
    const toast = page.getByRole("status");
    await page.locator(`[data-thread-id="${first}"]`).click();
    if (early) await page.evaluate(() => (window as unknown as Partly).__holdChanges());
    await page.keyboard.press("!");
    if (early) await expect.poll(() => waiting(page)).toEqual(["spam=true"]);
    else await expect.poll(() => sent(page)).toEqual([`spam=true:${first}`]);
    if (!early)
      await page.evaluate(
        () =>
          ((window as unknown as { __refuseThreadChange?: boolean }).__refuseThreadChange = true),
      );
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    if (early) {
      await releaseOne(page);
      await expect.poll(() => waiting(page)).toEqual([""]);
      await page.evaluate(
        () =>
          ((window as unknown as { __refuseThreadChange?: boolean }).__refuseThreadChange = true),
      );
      await releaseOne(page);
    }
    await expect(toast).toContainText("Couldn’t undo the spam report: Gmail refused the change");
    expect(await putBack(page)).toEqual([]);
  });

test("Undo of Report spam on two accounts' conversations is sent to each", async ({ page }) => {
  const { first, second } = await pickTwoAndRefuseOne(page, "&accounts=2&workRows=1");
  await page.evaluate(() => ((window as unknown as Partly).__refuseThreads = []));
  await page.keyboard.press("!");
  const toast = page.getByRole("status");
  await expect.poll(() => sent(page)).toHaveLength(2);
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toast).toContainText("2 conversations moved back");
  await expect
    .poll(async () => (await putBack(page)).toSorted())
    .toEqual([first, second].map((id) => `threads_undo_move:m${id * 1000 + 1}`).toSorted());
});

for (const refused of [false, true])
  test(`Undo of Report spam pressed between two accounts' answers undoes each once${refused ? ", and says when one is refused" : ""}`, async ({
    page,
  }) => {
    const { first, second } = await pickTwoAndRefuseOne(page, "&accounts=2&workRows=1");
    await page.evaluate(() => {
      const w = window as unknown as Partly;
      w.__refuseThreads = [];
      w.__holdChanges();
    });
    const row = (id: number) => page.locator(`[data-thread-id="${id}"]`);
    const toast = page.getByRole("status");
    const undoOf = (id: number) => `threads_undo_move:m${id * 1000 + 1}`;
    await page.keyboard.press("!");
    await expect.poll(() => waiting(page)).toHaveLength(2);
    await releaseOne(page);
    await expect.poll(() => sent(page)).toEqual([`spam=true:${first}`]);
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(toast).toContainText("2 conversations moved back");
    // The second account's report undoes itself in its own place; only then
    // is the first's sent, alone.
    await releaseOne(page);
    await expect.poll(() => waiting(page)).toEqual([""]);
    if (refused)
      await page.evaluate(
        () =>
          ((window as unknown as { __refuseThreadChange?: boolean }).__refuseThreadChange = true),
      );
    await releaseOne(page);
    await expect.poll(() => putBack(page)).toEqual(refused ? [] : [undoOf(second)]);
    await expect.poll(() => waiting(page)).toEqual([""]);
    await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
    await expect
      .poll(() => putBack(page))
      .toEqual(refused ? [undoOf(first)] : [undoOf(second), undoOf(first)]);
    await expect(row(first)).toHaveCount(1);
    await expect(row(second)).toHaveCount(refused ? 0 : 1);
    if (refused)
      await expect(toast).toContainText("Couldn’t undo the spam report: Gmail refused the change");
  });

test("Undo of a move to Trash from the Inbox puts the row back and opens it again", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&inboxRows");
  const first = Number(await page.getByRole("option").first().getAttribute("data-thread-id"));
  const row = page.locator(`[data-thread-id="${first}"]`);
  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("#");
  await expect.poll(() => sent(page)).toEqual([`trashed=true:${first}`]);
  await expect(row).toHaveCount(0);
  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  // Only the Inbox read again has the row: it lists what's in the Inbox.
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-toolbar-end] button").first()).toHaveAttribute(
    "aria-label",
    /^Archive/,
  );
  expect(await sent(page)).toEqual([
    `trashed=true:${first}`,
    `trashed=false:${first}`,
    `archived=false:${first}`,
  ]);
});

test("Undo of a move to Trash says when Gmail refuses the Inbox part", async ({ page }) => {
  const { first } = await allMail(page);
  await page.locator(`[data-thread-id="${first}"]`).click();
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.keyboard.press("#");
  const toast = page.getByRole("status");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => waiting(page)).toEqual(["trashed=true"]);
  await releaseOne(page);
  await expect.poll(() => waiting(page)).toEqual(["trashed=false"]);
  await releaseOne(page);
  await expect.poll(() => waiting(page)).toEqual(["archived=false"]);
  await page.evaluate((id) => ((window as unknown as Partly).__refuseThreads = [id]), first);
  await releaseOne(page);
  await expect(toast).toContainText("Couldn’t move to Inbox: Gmail refused the change");
  expect(await sent(page)).toEqual([`trashed=true:${first}`, `trashed=false:${first}`]);
});

test("Undo of Move to Inbox goes back to the Trash while another's change is on its way", async ({
  page,
}) => {
  const { first, second } = await allMail(page, "&trashedRows=1");
  await page.evaluate(() => (window as unknown as Partly).__holdChanges());
  await page.locator(`[data-thread-id="${first}"]`).click();
  await page.keyboard.press("s");
  await expect.poll(() => waiting(page)).toHaveLength(1);
  await page.locator(`[data-thread-id="${second}"]`).click();
  const archive = page.locator("[data-toolbar-end] button").first();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
  await page.keyboard.press("e");
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Conversation moved to Inbox");
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await page.evaluate(() => (window as unknown as Partly).__releaseChanges());
  await expect
    .poll(async () => (await sent(page)).filter((c) => c.endsWith(`:${second}`)))
    .toEqual([`archived=false:${second}`, `trashed=true:${second}`]);
  // The list read again has it out of the Inbox. (Leaving All Mail for the
  // Trash moved on to the next one; the harness's list keeps it.)
  await page.locator(`[data-thread-id="${second}"]`).click();
  await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
});

for (const refused of [false, true]) {
  test(`Undo of Mute after an archive of it that Gmail ${refused ? "refuses brings it back" : "takes leaves it out"}`, async ({
    page,
  }) => {
    const { first } = await allMail(page);
    await page.evaluate(() => (window as unknown as Partly).__holdChanges());
    await page.locator(`[data-thread-id="${first}"]`).click();
    await page.keyboard.press("e");
    const archive = page.locator("[data-toolbar-end] button").first();
    await expect(archive).toHaveAttribute("aria-label", /^Move to Inbox/);
    await page.keyboard.press("m");
    const toast = page.getByRole("status");
    await expect(toast).toContainText("Conversation muted");
    await toast.getByRole("button", { name: "Undo", exact: true }).last().click();
    // On screen it's archived either way until Gmail answers.
    await page.evaluate((refuse) => {
      const w = window as unknown as Partly & { __refuseThreadChange?: boolean };
      w.__refuseThreadChange = refuse;
      w.__releaseChanges();
    }, refused);
    const muted = [`muted=true:${first}`, `muted=false:${first}`];
    await expect
      .poll(() => sent(page))
      .toEqual(
        refused ? [...muted, `archived=false:${first}`] : [`archived=true:${first}`, ...muted],
      );
    // Nothing more follows once the last change is done.
    await expect.poll(() => waiting(page)).toEqual([]);
  });
}

/** All Mail, where an archived or muted conversation stays listed. */
async function allMail(page: Page, extra = "") {
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${extra}`);
  // With two accounts, All accounts comes first and lists All Mail itself.
  if (extra.includes("accounts=2"))
    await page
      .locator("nav")
      .first()
      .getByRole("button", { name: "All Mail", exact: true })
      .first()
      .click();
  else await openMoreView(page, "All Mail");
  const rows = page.getByRole("option");
  const id = async (n: number) => Number(await rows.nth(n).getAttribute("data-thread-id"));
  return { first: await id(0), second: await id(1), third: await id(2) };
}
