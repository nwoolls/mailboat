import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Gmail's emoji reactions in the reader. Which emails are reactions is
 * tested in Rust (`tests/reactions.rs`), and when one shows on another email
 * in `reactions.test.ts`.
 */
const cards = (page: Page) => page.locator("section[data-message-id]");
const header = (page: Page, id: number) =>
  page.locator(`section[data-message-id="${id}"] button[aria-expanded]`).first();
const reactions = (page: Page) => page.getByRole("list", { name: "Reactions" });
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

/** Opens the conversation of five; its emails' IDs, oldest first. */
async function open(page: Page, params = "") {
  await page.goto(
    `/tests/browser/harness.html?mode=shell&rows=1&threadIds=1&conversation=all&syncEvents${params}`,
  );
  await page.getByRole("option").first().click();
  await expect(cards(page)).toHaveCount(5);
  return cards(page).evaluateAll((all) =>
    all.map((card) => Number(card.getAttribute("data-message-id"))),
  );
}

/** Makes these emails reactions to `on`, as reading their text does. */
const react = (page: Page, on: number, emojis: Record<number, string>) =>
  page.evaluate(
    async (to) => {
      const w = window as unknown as {
        __reactions: Record<string, { emoji: string; on: number }>;
        __mailMoved: () => Promise<void>;
      };
      w.__reactions = Object.fromEntries(
        Object.entries(to.emojis).map(([id, emoji]) => [id, { emoji, on: to.on }]),
      );
      await w.__mailMoved();
    },
    { on, emojis },
  );

test("an open email that proves to be a reaction gives way to the one it answers", async ({
  page,
}) => {
  const [first, ...rest] = await open(page);
  await expect(header(page, first!)).toHaveAttribute("aria-expanded", "false");
  await react(page, first!, Object.fromEntries(rest.map((id, i) => [id, i === 1 ? "🎉" : "👍"])));

  await expect(cards(page)).toHaveCount(1);
  await expect(header(page, first!)).toHaveAttribute("aria-expanded", "true");
  const chips = reactions(page).getByRole("listitem");
  await expect(chips).toHaveText([/^👍\S/, /^🎉\S/]);
  // Closed, it still shows them.
  await header(page, first!).click();
  await expect(header(page, first!)).toHaveAttribute("aria-expanded", "false");
  await expect(chips.first()).toBeVisible();
});

for (const size of ["default", "larger"])
  test(`reactions line up with an open email's text, right under it, and with a closed one's name (${size} text)`, async ({
    page,
  }) => {
    await page.addInitScript(
      (at) => localStorage.setItem("prefs.textSize", JSON.stringify(at)),
      size,
    );
    const [first, ...rest] = await open(page, "&oneWord");
    await react(page, first!, Object.fromEntries(rest.map((id) => [id, "👍"])));
    const card = page.locator(`section[data-message-id="${first}"]`);
    await expect(header(page, first!)).toHaveAttribute("aria-expanded", "true");
    const chip = reactions(page).getByRole("listitem").first();
    const box = async (of: Locator) => (await of.boundingBox())!;
    /** Whole pixels, as a scaled one can be a fraction off. */
    const across = async (a: Locator, b: Locator) =>
      Math.abs(Math.round((await box(a)).x - (await box(b)).x));
    const frame = card.locator("iframe");
    await expect(frame.contentFrame().locator("body")).toHaveText("Lunch?");
    await expect.poll(() => across(chip, frame)).toBe(0);
    await expect
      .poll(async () => {
        const word = await box(frame);
        return (await box(chip)).y - (word.y + word.height);
      })
      .toBeLessThan(24);
    expect((await box(frame)).height).toBeLessThan(40);

    await header(page, first!).click();
    const name = card.getByText("Maya Chen", { exact: true }).first();
    await expect.poll(() => across(chip, name)).toBe(0);
  });

test("the last open email stays closed after another became a reaction", async ({ page }) => {
  const ids = await open(page);
  const [first, last] = [ids[0]!, ids.at(-1)!];
  // Only the first and the last open.
  for (const id of ids) {
    const wanted = id === first || id === last;
    if ((await header(page, id).getAttribute("aria-expanded")) !== String(wanted))
      await header(page, id).click();
    await expect(header(page, id)).toHaveAttribute("aria-expanded", String(wanted));
  }
  await react(page, first, { [last]: "👍" });
  await expect(cards(page)).toHaveCount(4);
  await header(page, first).click();
  await expect(page.locator('section[data-message-id] button[aria-expanded="true"]')).toHaveCount(
    0,
  );
});

test("deleting an email leaves the reactions to it, as emails, and Undo folds them again", async ({
  page,
}) => {
  const [first, ...rest] = await open(page);
  await react(page, first!, Object.fromEntries(rest.map((id) => [id, "👍"])));
  await expect(cards(page)).toHaveCount(1);
  await cards(page).first().locator(".email-head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete this email" }).click();

  // Only the email asked for goes to the Trash.
  const trashed = async () => (await order(page)).filter((c) => c.includes("trashed"));
  await expect.poll(trashed).toEqual([`messages_set_trashed:${first}:trashed=true,inbox=false`]);
  await expect(page.getByRole("button", { name: "1 deleted email · Show" })).toBeVisible();
  await expect(page.locator("section[data-message-id]:not([data-folded])")).toHaveCount(4);
  await expect(reactions(page)).toHaveCount(0);

  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(reactions(page)).toBeVisible();
  expect((await trashed())[1]).toBe(`messages_set_trashed:${first}:trashed=false,inbox=true`);
});

test("a reply that finds the newest email is a reaction answers the one before it", async ({
  page,
}) => {
  const ids = await open(page);
  const [previous, newest] = ids.slice(-2);
  await page.evaluate(() => {
    (window as unknown as { __holdReplySource: boolean }).__holdReplySource = true;
  });
  await page.keyboard.press("r");
  await page.waitForFunction(() => "__releaseReplySource" in window);
  // Fetching its text is what tells.
  await page.evaluate(
    ([on, id]) => {
      const w = window as unknown as {
        __reactions: Record<number, unknown>;
        __releaseReplySource: () => void;
      };
      w.__reactions = { [id!]: { emoji: "👍", on } };
      w.__releaseReplySource();
    },
    [previous, newest],
  );
  const asked = async () => (await order(page)).filter((c) => c.startsWith("reply_source:"));
  await expect.poll(asked).toEqual([`reply_source:${newest}`, `reply_source:${previous}`]);
});
