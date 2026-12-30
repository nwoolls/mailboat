import { expect, type Page, test } from "@playwright/test";

/**
 * Mail that needs a reply and mail waiting for an answer
 * (`mail_core::nudges`): the views, the mark in the Inbox, and dismissing.
 */
async function open(page: Page, params = "&nudges=1") {
  // Opening a conversation leaves it as it was.
  await page.addInitScript(() =>
    localStorage.setItem("prefs.viewing", JSON.stringify({ markRead: "never" })),
  );
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${params}`);
  await expect(page.getByRole("option").first()).toBeVisible();
}

const view = (page: Page, name: string) =>
  page.locator("nav").first().getByRole("button", { name, exact: true });

test("the Inbox marks mail to reply to, and only that", async ({ page }) => {
  await open(page);
  await expect(page.locator("[data-needs-reply]")).toHaveCount(1);
  const row = page.getByRole("option").nth(1);
  await expect(row.locator("[data-needs-reply]")).toHaveText("Needs reply");
  await expect(row).toHaveAccessibleName(/needs reply/);
});

test("To Reply and Waiting are in the sidebar only when something is in them", async ({ page }) => {
  await open(page, "");
  await expect(view(page, "Starred")).toBeVisible();
  await expect(view(page, "To Reply")).toHaveCount(0);
  await expect(view(page, "Waiting")).toHaveCount(0);

  await open(page);
  await view(page, "To Reply").click();
  await expect(page.getByRole("option")).toHaveCount(1);
  await expect(page.getByRole("option")).toContainText("Received 3 days ago");
  await expect(page.locator("[data-needs-reply]")).toHaveCount(0);
  await view(page, "Waiting").click();
  await expect(page.getByRole("option")).toContainText("Sent 5 days ago");
});

test("No reply needed takes it out, and Undo puts it back", async ({ page }) => {
  await open(page);
  await view(page, "To Reply").click();
  await page.getByRole("option").first().click();
  const note = page.getByText("Needs a reply. Received 3 days ago.");
  await expect(note).toBeVisible();
  await page.getByRole("button", { name: "No reply needed" }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole("option")).toHaveCount(0);
  // The view stays while it's the one on screen.
  await expect(view(page, "To Reply")).toBeVisible();

  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("option")).toHaveCount(1);
});

test("a dismissal that isn't saved says so and changes nothing", async ({ page }) => {
  await open(page);
  await view(page, "Waiting").click();
  await page.getByRole("option").first().click();
  await expect(page.getByText("No answer yet. Sent 5 days ago.")).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __refuseNudge: boolean }).__refuseNudge = true;
  });
  await page.getByRole("button", { name: "Stop waiting" }).click();
  await expect(page.getByText(/Couldn’t save/)).toBeVisible();
  await expect(page.getByRole("option")).toHaveCount(1);
});

test("Settings has a switch for each, and turning one off leaves the other on", async ({
  page,
}) => {
  await page.goto("/tests/browser/harness.html?mode=settings&section=viewing");
  const reply = page.getByRole("switch", { name: "Mail that needs a reply" });
  const waiting = page.getByRole("switch", { name: "Mail you’re waiting on" });
  await expect(reply).toHaveAttribute("aria-checked", "true");
  await expect(waiting).toHaveAttribute("aria-checked", "true");
  await waiting.click();
  await expect(waiting).toHaveAttribute("aria-checked", "false");
  await expect(reply).toHaveAttribute("aria-checked", "true");
});

test("dismissing and Undo show at once while another change waits for Gmail", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window as unknown as { __holdChanges(): void }).__holdChanges());
  await page.getByRole("option").first().click();
  await page.keyboard.press("s");
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __changesWaiting: string[] }).__changesWaiting),
    )
    .toHaveLength(1);
  // From here on Gmail hasn't answered the star.
  await page.getByRole("option").nth(1).click();
  const note = page.getByText("Needs a reply. Received 3 days ago.");
  await page.getByRole("button", { name: "No reply needed" }).click();
  await expect(note).toHaveCount(0);
  await expect(page.locator("[data-needs-reply]")).toHaveCount(0);
  await expect(view(page, "To Reply")).toHaveCount(0);

  await page.getByRole("status").getByRole("button", { name: "Undo", exact: true }).click();
  await expect(note).toBeVisible();
  await expect(page.locator("[data-needs-reply]")).toHaveCount(1);
  await expect(view(page, "To Reply")).toBeVisible();
  // The star is still on its way: nothing above waited for it.
  expect(
    await page.evaluate(
      () => (window as unknown as { __changesWaiting: string[] }).__changesWaiting,
    ),
  ).toHaveLength(1);
});

test("turning a switch off clears its marks and its view, and on brings them back", async ({
  page,
}) => {
  await open(page);
  const reply = page.getByRole("switch", { name: "Mail that needs a reply" });
  const toggle = async (now: "true" | "false") => {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Viewing", exact: true }).click();
    await reply.click();
    await expect(reply).toHaveAttribute("aria-checked", now);
    await page.keyboard.press("Escape");
  };
  await toggle("false");
  await expect(view(page, "To Reply")).toHaveCount(0);
  await expect(view(page, "Waiting")).toBeVisible();
  await expect(page.locator("[data-needs-reply]")).toHaveCount(0);
  await toggle("true");
  await expect(view(page, "To Reply")).toBeVisible();
  await expect(page.locator("[data-needs-reply]")).toHaveCount(1);
});

test("an email's whole text takes back a mark Gmail's snippet earned", async ({ page }) => {
  await open(page, "&nudges=snippet");
  await expect(page.locator("[data-needs-reply]")).toHaveCount(1);
  await page.getByRole("option").nth(1).click();
  await expect(page.getByText("Tell me what you think!").first()).toBeAttached();
  await expect(page.locator("[data-needs-reply]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "No reply needed" })).toHaveCount(0);
});

test("the note lines up with the AI summary and the emails under it", async ({ page }) => {
  await open(page, "&nudges=1&summary=live");
  await page.getByRole("option").nth(1).click();
  const note = page.getByRole("note").filter({ hasText: "Needs a reply." });
  const summary = page.getByRole("region", { name: "Summary" });
  await expect(summary.getByRole("listitem")).toHaveCount(4);
  // Written out, so its icon has stopped moving.
  await expect(summary).toHaveAttribute("aria-busy", "false");
  const email = page.locator(".message-card.email-sheet").first();
  const edges = async (l: typeof note) => {
    const box = (await l.boundingBox())!;
    return { left: box.x, right: box.x + box.width };
  };
  expect(await edges(note)).toEqual(await edges(email));
  expect(await edges(summary)).toEqual(await edges(email));
  // The icons share a left edge too.
  const icon = async (l: typeof note) => (await l.locator("svg").first().boundingBox())!.x;
  expect(await icon(note)).toBe(await icon(summary));
});

test("the note on a muted conversation has the cards' edges, in a narrow window too", async ({
  page,
}) => {
  await open(page, "");
  await view(page, "More").click();
  await view(page, "All Mail").click();
  await page.getByRole("option").nth(1).click();
  await expect(page.locator(".message-card.email-sheet").first()).toBeVisible();
  await page.keyboard.press("m");
  const note = page.getByRole("note").filter({ hasText: "Muted." });
  await expect(note).toBeVisible();
  const email = page.locator(".message-card.email-sheet").first();
  const unmute = note.getByRole("button", { name: "Unmute" });
  for (const width of [1400, 800]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => {
        const [n, e] = [(await note.boundingBox())!, (await email.boundingBox())!];
        return [n.x - e.x, n.width - e.width];
      })
      .toEqual([0, 0]);
    // Its text wraps rather than pushing the button out.
    const [n, b] = [(await note.boundingBox())!, (await unmute.boundingBox())!];
    expect(b.x + b.width).toBeLessThanOrEqual(n.x + n.width - 16);
  }
  await unmute.click();
  await expect(note).toHaveCount(0);
});
