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
