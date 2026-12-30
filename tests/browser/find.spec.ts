import { expect, type Page, test } from "@playwright/test";
import { advance, driveTime, holdTime } from "./time";

/**
 * Find in this conversation (⌘F; owner, 2026-12-29: mockup A). The emails
 * are the harness's `&find=1`: two open (the fourth and fifth), three closed.
 */
const bar = (page: Page) => page.getByRole("search", { name: "Find in this conversation" });
const field = (page: Page) => bar(page).getByRole("textbox");
const count = (page: Page) => bar(page).getByRole("status");
const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");

async function open(page: Page, extra = "", width = 1200) {
  await page.setViewportSize({ width, height: 700 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1&conversation=all&find=1${extra}`);
  await page.getByRole("option").first().click();
  await expect(page.locator(".reader-scroll iframe")).toHaveCount(2);
  await expect(page.locator("[data-email-loading]")).toHaveCount(0);
}

async function find(page: Page, text: string) {
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
  await page.keyboard.insertText(text);
}

/** The match picked: its email, its text, and whether the reader shows it, clear of the bar. */
const picked = (page: Page) =>
  page.evaluate(() => {
    const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
    const over = document.querySelector('[role="search"][aria-label^="Find in"]');
    for (const frame of document.querySelectorAll<HTMLIFrameElement>(".reader-scroll iframe")) {
      const view = frame.contentWindow as (Window & typeof globalThis) | null;
      const mark = view?.CSS.highlights.get("found-current");
      const range = mark && ([...mark][0] as Range | undefined);
      if (!range) continue;
      const at = frame.getBoundingClientRect();
      const box = range.getBoundingClientRect();
      const top = at.top + box.top;
      const foot = document.querySelector(".reader-scroll .reader-foot")!.getBoundingClientRect();
      const under = over?.getBoundingClientRect().bottom ?? reader.top;
      return {
        email: Number(frame.dataset.messageId),
        text: range.toString(),
        shown:
          box.height > 0 &&
          top >= under &&
          top + box.height <= Math.min(reader.bottom, foot.top) &&
          box.left >= 0 &&
          at.left + box.right <= reader.right,
      };
    }
    return null;
  });
const marks = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLIFrameElement>(".reader-scroll iframe")].reduce(
      (n, f) =>
        n +
        ["found", "found-current"].reduce(
          (sum, name) =>
            sum +
            ((f.contentWindow as Window & typeof globalThis).CSS.highlights.get(name)?.size ?? 0),
          0,
        ),
      0,
    ),
  );
const at = (email: number, text: string) => ({ email, text, shown: true });

test("finds text in every email, opening a closed one it's stepped to", async ({ page }) => {
  const images: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("images.x.example")) images.push(r.url());
  });
  await page.route("https://images.x.example/**", (route) => route.abort());
  await open(page);
  await find(page, "deposit");
  // From the first match in an open email; the closed ones say they have some.
  await expect(count(page)).toHaveText("3 of 6");
  await expect.poll(() => picked(page)).toEqual(at(13, "Deposit"));
  await expect(cards(page).nth(0)).toContainText("1 match");
  await expect(cards(page).nth(2)).not.toContainText("match");
  expect(await marks(page)).toBe(4);
  // Reading a closed email doesn't load what's in it.
  expect(images).toEqual([]);

  await page.keyboard.press("Enter");
  await expect.poll(() => picked(page)).toEqual(at(14, "deposit"));
  // One in a part folded away, then one off to the right.
  await page.keyboard.press("Enter");
  await expect.poll(() => picked(page)).toEqual(at(14, "DEPOSIT"));
  await expect(cards(page).nth(4).frameLocator("iframe").locator("details")).toHaveAttribute(
    "open",
  );
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("6 of 6");
  await expect.poll(() => picked(page)).toEqual(at(14, "deposit"));
  // Round to the first, which opens, across its bold letters.
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("1 of 6");
  await expect.poll(() => picked(page)).toEqual(at(10, "deposit"));
  expect(images.length).toBeGreaterThan(0);
  await page.keyboard.press("Shift+Enter");
  await expect(count(page)).toHaveText("6 of 6");
});

test("goes on past an email whose only match turns out to be hidden", async ({ page }) => {
  await open(page);
  await find(page, "deposit");
  await expect(count(page)).toHaveText("3 of 6");
  // Back into it, and so on back to the one before.
  await page.keyboard.press("Shift+Enter");
  await expect.poll(() => picked(page)).toEqual(at(10, "deposit"));
  await expect(count(page)).toHaveText("1 of 5");
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("2 of 5");
});

test("reads the emails once there's text to find, without opening them", async ({ page }) => {
  const asked = (cmd: string) =>
    page.evaluate(
      (c) => (window as unknown as { __asked: string[] }).__asked.filter((a) => a === c).length,
      cmd,
    );
  await open(page);
  const before = await asked("message_open");
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
  await expect(count(page)).toHaveText("");
  expect(await asked("message_search_document")).toBe(0);
  await page.keyboard.insertText("deposit");
  await expect(count(page)).toHaveText("3 of 6");
  expect(await asked("message_search_document")).toBe(5);
  expect(await asked("message_open")).toBe(before);
});

test("an email that arrives late still comes into view", async ({ page }) => {
  await driveTime(page);
  await open(page);
  await page.evaluate(() => {
    (window as unknown as { __openedHeld: unknown[] }).__openedHeld = [];
  });
  await find(page, "tomas");
  await expect(count(page)).toHaveText("1 match");
  await page.keyboard.press("Enter");
  await holdTime(page);
  // Longer than it's waited for.
  await advance(page, 5000);
  expect(await picked(page)).toBeNull();
  await page.evaluate(() => {
    const held = (window as unknown as { __openedHeld: (() => void)[] }).__openedHeld;
    for (const release of held) release();
  });
  await expect
    .poll(async () => {
      await advance(page, 200);
      return picked(page);
    })
    .toEqual(at(12, "Tomás"));
});

test("closing the picked match's email leaves the reader where it is", async ({ page }) => {
  await open(page);
  await find(page, "deposit");
  await expect.poll(() => picked(page)).toEqual(at(13, "Deposit"));
  const card = cards(page).nth(3);
  await card.locator("button[aria-expanded]").first().click();
  await expect(card).toContainText("1 match");
  await expect(count(page)).toHaveText("3 of 6");
  await field(page).click();
  await page.keyboard.press("Enter");
  await expect.poll(() => picked(page)).toEqual(at(14, "deposit"));
  // Back to it opens it again.
  await page.keyboard.press("Shift+Enter");
  await expect.poll(() => picked(page)).toEqual(at(13, "Deposit"));
});

test("⌘G steps from the conversation, but not behind Settings", async ({ page }) => {
  await open(page);
  await find(page, "deposit");
  await expect(count(page)).toHaveText("3 of 6");
  await page.locator(".reader-scroll").focus();
  await page.keyboard.press("Meta+g");
  await expect(count(page)).toHaveText("4 of 6");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
  await page.keyboard.press("Meta+g");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "General" })).toHaveCount(0);
  await expect(count(page)).toHaveText("4 of 6");
});

test("Esc from the conversation closes the bar before going back", async ({ page }) => {
  await open(page, "", 480);
  await find(page, "deposit");
  await expect(count(page)).toHaveText("3 of 6");
  await page.locator(".reader-scroll").focus();
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  // The conversation still shows, rather than the list taking its turn.
  await expect(page.locator("[inert] .reader-scroll")).toHaveCount(0);
});

test("says when there's none, and Esc closes only the bar", async ({ page }) => {
  await open(page);
  await find(page, "deposit");
  await expect.poll(() => marks(page)).toBe(4);
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
  expect(await marks(page)).toBe(0);
  await expect(cards(page).nth(0)).not.toContainText("match");
  await expect(page.locator(".reader-scroll")).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement?.closest(".reader-scroll"))).toBe(true);
  // The text is still there, selected, for the next one.
  await find(page, "invoice");
  await expect(field(page)).toHaveValue("invoice");
  await expect(count(page)).toHaveText("No matches");
  await expect(bar(page).getByRole("button", { name: "Next match" })).toBeDisabled();
});

test("a match only in a closed email waits for Return", async ({ page }) => {
  await open(page);
  await find(page, "tomas");
  await expect(count(page)).toHaveText("1 match");
  await expect(cards(page).nth(2)).toContainText("1 match");
  await expect(page.locator(".reader-scroll iframe")).toHaveCount(2);
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("1 of 1");
  await expect.poll(() => picked(page)).toEqual(at(12, "Tomás"));
});

test("a reply being written lets go of the end of the conversation", async ({ page }) => {
  await driveTime(page);
  await open(page);
  await page.getByRole("button", { name: "Reply", exact: true }).last().click();
  const reply = page.locator("section[data-inline-reply]");
  await expect(reply.getByRole("textbox", { name: "Message" })).toBeFocused();
  // Off the emails: a pointer over one counts as a hand on the scroll.
  await page.mouse.move(5, 5);
  // The reply has slid into view, and sticks to the end from here on.
  await holdTime(page);
  await advance(page, 2000);
  await expect(reply).toBeInViewport();
  await find(page, "pay the deposit");
  await advance(page, 1000);
  expect(await picked(page)).toEqual(at(13, "pay the Deposit"));
  // It stays there as the reply grows.
  await reply.locator("form").evaluate((el) => {
    el.style.paddingBottom = "80px";
  });
  await advance(page, 1000);
  expect(await picked(page)).toEqual(at(13, "pay the Deposit"));
});

test("a match under the Reply buttons is brought clear of them", async ({ page }) => {
  await open(page);
  // The one far down the fourth email, put behind the buttons first.
  await find(page, "settle");
  await expect(count(page)).toHaveText("1 of 60");
  await expect.poll(() => picked(page)).toEqual(at(13, "settle"));
  const past = await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>(".reader-scroll iframe")!;
    const foot = document.querySelector(".reader-scroll .reader-foot")!.getBoundingClientRect();
    const top = frame.getBoundingClientRect().top;
    const lines = [...frame.contentDocument!.querySelectorAll("p")];
    return lines.findIndex((p) => top + p.getBoundingClientRect().bottom > foot.top);
  });
  // Its first line has no match, so the line's number is the match's.
  for (let n = 1; n < past; n++) await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText(`${past} of 60`);
  await expect.poll(() => picked(page)).toEqual(at(13, "settle"));
});

test("with larger text, the match still comes into view", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("prefs.textSize", '"larger"'));
  await open(page);
  await find(page, "deposit comes");
  await expect.poll(() => picked(page)).toEqual(at(14, "DEPOSIT comes"));
});

test("another conversation closes it", async ({ page }) => {
  await open(page);
  await find(page, "deposit");
  await page.getByRole("option").nth(1).click();
  await expect(bar(page)).toHaveCount(0);
});

test("in a narrow window it sits under the way back", async ({ page }) => {
  await open(page, "", 480);
  await find(page, "deposit");
  await expect.poll(() => picked(page)).toEqual(at(13, "Deposit"));
  const [back, box] = await Promise.all([
    page.locator("[data-reader-back]").boundingBox(),
    bar(page).boundingBox(),
  ]);
  expect(box!.y).toBeGreaterThanOrEqual(back!.y + back!.height);
  expect(box!.x).toBeGreaterThanOrEqual(0);
});

test("without painted marks (macOS before 14.2), the match is selected", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(CSS, "highlights", { value: undefined });
  });
  await open(page);
  await find(page, "deposit");
  await expect(count(page)).toHaveText("3 of 6");
  const selected = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLIFrameElement>(".reader-scroll iframe")]
        .map((f) => f.contentWindow?.getSelection()?.toString())
        .join("|"),
    );
  await expect.poll(selected).toBe("Deposit|");
  await page.keyboard.press("Enter");
  await expect.poll(selected).toBe("|deposit");
  await expect(field(page)).toBeFocused();

  // Only that selection goes with the bar, not one made since.
  await page.keyboard.press("Escape");
  await expect.poll(selected).toBe("|");
  await page.evaluate(() => {
    const frame = document.querySelector<HTMLIFrameElement>(".reader-scroll iframe")!;
    frame
      .contentWindow!.getSelection()!
      .selectAllChildren(frame.contentDocument!.querySelector("p")!);
  });
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
  await page.keyboard.insertText("zebra");
  await expect(count(page)).toHaveText("No matches");
  await page.keyboard.press("Escape");
  expect(await selected()).toBe("I can pay the Deposit tonight.|");
});
