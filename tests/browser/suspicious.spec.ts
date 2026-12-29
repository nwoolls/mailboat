import { expect, type Page, test } from "@playwright/test";

/**
 * The warning at the top of an email whose sender imitates a known one, or
 * whose link goes elsewhere than it says (`mail::suspicious`; owner,
 * 2026-12-29: mockup C). The fake Rust side (`&suspicion=…` in harness.tsx)
 * has it on the newest email.
 */
const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");
const warning = (page: Page) => page.getByRole("note", { name: "Warning" });
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

async function open(page: Page, extra: string, width = 1200) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1&conversation=all${extra}`);
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  return cards(page).last();
}

test("a sender that imitates a known one is named above the email", async ({ page }) => {
  const newest = await open(page, "&suspicion=imitates");
  await expect(warning(page)).toHaveCount(1);
  const line = newest.getByRole("note", { name: "Warning" });
  await expect(line).toContainText("harb0rbank.example isn’t harborbank.example, which you know.");
  const [note, email] = await Promise.all([
    line.boundingBox(),
    newest.locator("iframe").boundingBox(),
  ]);
  expect(note!.y + note!.height).toBeLessThanOrEqual(email!.y);
});

test("a misleading link says where it goes, once the list headers are known", async ({ page }) => {
  // Gmail's answer about an older email's headers comes after the app has
  // asked about its links.
  const newest = await open(page, "&suspicion=link&unsubscribe=unknown&unsubscribeFill=held");
  const id = await newest.getAttribute("data-message-id");
  await expect.poll(() => order(page)).toContain(`message_suspicion:${id}`);
  await expect.poll(() => order(page)).toContain(`message_unsubscribe_fill:${id}`);
  await expect(warning(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { __releaseFill: () => void }).__releaseFill());
  await expect(warning(page)).toContainText(
    "A link says harborbank.example but goes to signin-check.example.",
  );
});

test("an ordinary email has no warning", async ({ page }) => {
  const newest = await open(page, "&suspicion=none");
  const id = await newest.getAttribute("data-message-id");
  // The app asked and was told there's nothing.
  await expect.poll(() => order(page)).toContain(`message_suspicion:${id}`);
  await expect(warning(page)).toHaveCount(0);
});

test("Dismiss takes the warning away, and Undo brings it back", async ({ page }) => {
  const newest = await open(page, "&suspicion=imitates");
  const id = await newest.getAttribute("data-message-id");
  await warning(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(warning(page)).toHaveCount(0);
  const toast = page.getByRole("status").filter({ hasText: "Warning dismissed" });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(warning(page)).toHaveCount(1);
  expect((await order(page)).filter((c) => c.startsWith("message_suspicion_dismiss"))).toEqual([
    `message_suspicion_dismiss:${id}:true`,
    `message_suspicion_dismiss:${id}:false`,
  ]);
});

type Hooks = {
  __holdSuspicion: boolean;
  __releaseSuspicion?: () => void;
  __knownSender: boolean;
  __mailMoved: () => Promise<void>;
  __holdThreads: boolean;
  __releaseThreads?: () => void;
  __fetching: () => number;
};
/** Every read is answered, and what it said is drawn. */
async function settled(page: Page) {
  await expect.poll(() => page.evaluate(() => (window as unknown as Hooks).__fetching())).toBe(0);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

test("an answer from before Dismiss doesn't bring the warning back", async ({ page }) => {
  await open(page, "&suspicion=imitates&syncEvents=1");
  await expect(warning(page)).toHaveCount(1);
  await page.evaluate(() => {
    const w = window as unknown as Hooks;
    w.__holdSuspicion = true;
    return w.__mailMoved();
  });
  await page.waitForFunction(() => !!(window as unknown as Hooks).__releaseSuspicion);
  await warning(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Warning dismissed")).toBeVisible();
  await page.evaluate(() => (window as unknown as Hooks).__releaseSuspicion!());
  await settled(page);
  await expect(warning(page)).toHaveCount(0);
});

test("writing to the sender takes the open warning away", async ({ page }) => {
  await open(page, "&suspicion=imitates&syncEvents=1");
  await expect(warning(page)).toHaveCount(1);
  await page.evaluate(() => {
    const w = window as unknown as Hooks;
    w.__knownSender = true;
    return w.__mailMoved();
  });
  await expect(warning(page)).toHaveCount(0);
});

test("Undo asks again, so a warning that no longer holds stays away", async ({ page }) => {
  const newest = await open(page, "&suspicion=imitates");
  const id = await newest.getAttribute("data-message-id");
  await warning(page).getByRole("button", { name: "Dismiss" }).click();
  const toast = page.getByRole("status").filter({ hasText: "Warning dismissed" });
  await page.evaluate(() => {
    (window as unknown as Hooks).__knownSender = true;
  });
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => order(page)).toContain(`message_suspicion_dismiss:${id}:false`);
  await settled(page);
  await expect(warning(page)).toHaveCount(0);
});

test("Report spam is off while the next conversation loads", async ({ page }) => {
  await open(page, "&suspicion=imitates");
  const report = warning(page).getByRole("button", { name: "Report spam" });
  await expect(report).toBeEnabled();
  await page.evaluate(() => {
    (window as unknown as Hooks).__holdThreads = true;
  });
  await page.getByRole("option").nth(1).click();
  await page.waitForFunction(() => !!(window as unknown as Hooks).__releaseThreads);
  await expect(report).toBeDisabled();
  await page.evaluate(() => (window as unknown as Hooks).__releaseThreads!());
});

test("the reader keeps landing until it knows whether there's a warning", async ({ page }) => {
  await page.addInitScript(() => {
    (window as unknown as Hooks).__holdSuspicion = true;
  });
  await open(page, "&suspicion=imitates");
  await page.waitForFunction(() => !!(window as unknown as Hooks).__releaseSuspicion);
  // The reader is still landing: it waits for the answer.
  await expect(page.locator(".reader-scroll [data-email-loading]")).toHaveCount(1);
  await page.evaluate(() => (window as unknown as Hooks).__releaseSuspicion!());
  await expect(warning(page)).toHaveCount(1);
  await expect(page.locator(".reader-scroll [data-email-loading]")).toHaveCount(0);
});

test("a dismissal that isn't saved says so and keeps the warning", async ({ page }) => {
  await open(page, "&suspicion=imitates");
  await page.evaluate(() => {
    (window as unknown as { __refuseSuspicion: boolean }).__refuseSuspicion = true;
  });
  await warning(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText(/Couldn’t save/)).toBeVisible();
  await expect(warning(page)).toHaveCount(1);
});

test("Report spam reports the conversation, with Undo", async ({ page }) => {
  await open(page, "&suspicion=imitates");
  const rows = await page.getByRole("option").count();
  await warning(page).getByRole("button", { name: "Report spam" }).click();
  const toast = page.getByRole("status").filter({ hasText: "Reported as spam" });
  await expect(toast.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(rows - 1);
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(rows);
  await page.getByRole("option").first().click();
  await expect(warning(page)).toHaveCount(1);
});

test("long addresses wrap in a narrow window, never cut off", async ({ page }) => {
  await open(page, "&suspicion=long", 720);
  const line = warning(page);
  await expect(line).toContainText("-desk.example.");
  const cut = await line.evaluate((note) =>
    [note, ...note.querySelectorAll("*")].some(
      (e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0,
    ),
  );
  expect(cut).toBe(false);
  const [box, dismiss] = await Promise.all([
    line.boundingBox(),
    line.getByRole("button", { name: "Dismiss" }).boundingBox(),
  ]);
  expect(dismiss!.x + dismiss!.width).toBeLessThanOrEqual(box!.x + box!.width);
});
