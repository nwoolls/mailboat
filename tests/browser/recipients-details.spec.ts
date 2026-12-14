import { expect, test } from "@playwright/test";

/**
 * An email's full recipient list (owner report, 2026-11-01): the reader's
 * addressing line is one line, cut off with an ellipsis, and the only way to
 * read everyone was to widen the window. Details shows From, To and Cc in
 * full, as text that can be selected.
 */
test("Details shows everyone an email went to, in full", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?recipients=many");
  const card = page.locator("section[data-message-id]").first();
  const line = card.locator(".truncate").filter({ hasText: "→" });
  await expect(line).toBeVisible();
  // The line itself can't hold the nine and the four.
  expect(await line.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  const last = "Person 9 <to9@x.example>";
  // Closed: folded away (clipped to nothing), so not on screen.
  const list = card.locator("dl");
  await expect(list).not.toBeInViewport();

  const details = card.getByRole("button", { name: "Details" });
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(list).toBeInViewport();
  await expect(card.getByText("To Person 1 <to1@x.example>", { exact: false })).toBeVisible();
  await expect(card.getByText(last, { exact: false })).toBeVisible();
  await expect(card.getByText("Cc Person 4 <cc4@x.example>", { exact: false })).toBeVisible();
  await expect(card.getByText("From")).toBeVisible();

  // Closing it again.
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(list).not.toBeInViewport();
});

/**
 * Moving the addressing line out of the card's header button must leave the
 * spacing as it was: the line right under the name, and the same gap before
 * the email's body as the header's own bottom padding gave (12px).
 */
test("the addressing line sits under the name and the body keeps its gap", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?recipients=many");
  const card = page.locator("section[data-message-id]").first();
  const name = card.locator("button[aria-expanded] .h-7").first();
  const line = card.locator(".truncate").filter({ hasText: "→" });
  const body = card.locator("iframe").first();
  await expect(body).toBeVisible();
  const [n, l, b] = await Promise.all([name.boundingBox(), line.boundingBox(), body.boundingBox()]);
  expect(Math.abs(l!.y - (n!.y + n!.height))).toBeLessThanOrEqual(1);
  const gap = b!.y - (l!.y + l!.height);
  expect(gap).toBeGreaterThanOrEqual(10);
  expect(gap).toBeLessThanOrEqual(14);
});

const asked = (page: import("@playwright/test").Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter(
      (c) => c === "message_bcc",
    ),
  );

/**
 * An email you sent shows its Bcc in Details (owner report, 2026-12-14).
 * One cached before the app kept Bcc asks Gmail for it once Details open,
 * not before; one synced since has it already and asks nothing.
 */
test("Details asks for a sent email's Bcc when it opens, and shows it", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?recipients=many");
  const card = page.locator("section[data-message-id]").first();
  const line = card.locator(".truncate").filter({ hasText: "→" });
  await expect(line).toBeVisible();
  await expect(line).not.toContainText("bcc");
  expect(await asked(page)).toEqual([]);

  await card.getByRole("button", { name: "Details" }).click();
  await expect(card.getByText("Bcc Person 1 <bcc1@x.example>", { exact: false })).toBeVisible();
  await expect(card.getByText("Bcc Person 2 <bcc2@x.example>", { exact: false })).toBeVisible();
  const labels = await card.locator("dl dt").allTextContents();
  expect(labels).toEqual(["From", "To", "Cc", "Bcc"]);
  await expect(line).toContainText("bcc Bcc Person 1");
  expect(await asked(page)).toEqual(["message_bcc"]);
});

test("a Bcc already cached shows without asking Gmail", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?recipients=many&bcc=known");
  const card = page.locator("section[data-message-id]").first();
  await expect(card.locator(".truncate").filter({ hasText: "→" })).toContainText(
    "bcc Bcc Person 1",
  );
  await card.getByRole("button", { name: "Details" }).click();
  await expect(card.getByText("Bcc Person 2 <bcc2@x.example>", { exact: false })).toBeVisible();
  expect(await asked(page)).toEqual([]);
});

/** Two frames, so an answer already given has been drawn. */
const twoFrames = (page: import("@playwright/test").Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

// Not retrying the request is checked in `src/app/offline.test.tsx`: the
// harness's queries never retry.
test("Details leaves the Bcc out when Gmail can't be asked, and asks again when reopened", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?recipients=many&bcc=fail");
  const card = page.locator("section[data-message-id]").first();
  const details = card.getByRole("button", { name: "Details" });
  await details.click();
  await expect(card.getByText("Cc Person 4 <cc4@x.example>", { exact: false })).toBeVisible();
  await expect.poll(() => asked(page)).toEqual(["message_bcc"]);
  await twoFrames(page);
  expect(await card.locator("dl dt").allTextContents()).toEqual(["From", "To", "Cc"]);
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await details.click();
  await expect.poll(() => asked(page)).toEqual(["message_bcc", "message_bcc"]);
});
