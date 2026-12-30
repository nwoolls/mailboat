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

test("going back past a hidden match stays in order within the email", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    (window as unknown as { __openedHeld: unknown[] }).__openedHeld = [];
  });
  // Three in a closed email, the second one hidden once it opens.
  await find(page, "kayak");
  await expect(count(page)).toHaveText("3 matches");
  await page.keyboard.press("Shift+Enter");
  await expect(count(page)).toHaveText("3 of 3");
  await page.keyboard.press("Shift+Enter");
  await expect(count(page)).toHaveText("2 of 3");
  await release(page);
  await expect(count(page)).toHaveText("1 of 2");
  await expect.poll(() => picked(page)).toEqual(at(11, "kayak"));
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

const release = (page: Page) =>
  page.evaluate(() => {
    const held = (window as unknown as { __openedHeld: (() => void)[] }).__openedHeld;
    for (const answer of held) answer();
  });

for (const hand of ["wheel", "key", "scroll over an email"] as const)
  test(`a ${hand} meanwhile keeps the reader where it is when the email arrives`, async ({
    page,
  }) => {
    await driveTime(page);
    await open(page);
    await page.evaluate(() => {
      (window as unknown as { __openedHeld: unknown[] }).__openedHeld = [];
    });
    await find(page, "tomas");
    await expect(count(page)).toHaveText("1 match");
    await page.keyboard.press("Enter");
    await page.mouse.move(5, 5);
    await holdTime(page);
    // Longer than it's waited for, then away from the email.
    await advance(page, 5000);
    const reader = page.locator(".reader-scroll");
    if (hand === "scroll over an email") {
      const over = await reader.evaluate((el) => {
        const { left, top, bottom } = el.getBoundingClientRect();
        for (let y = top + 60; y < bottom; y += 10)
          if (document.elementFromPoint(left + 60, y)?.localName === "iframe")
            return { x: left + 60, y };
        return null;
      });
      await page.mouse.move(over!.x, over!.y);
      await expect(reader.locator("iframe:hover")).toHaveCount(1);
    }
    // Each scroll is waited for: its event comes on the real clock. A wheel
    // makes many, and the first may be what shows the emails' new size.
    const scrollBy = (by: number) =>
      reader.evaluate(
        (el, n) =>
          new Promise<void>((done) => {
            el.addEventListener("scroll", () => done(), { once: true });
            el.scrollTop += n;
          }),
        by,
      );
    await scrollBy(40);
    await advance(page, 300);
    await reader.evaluate((el, how) => {
      if (how === "wheel") el.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      if (how === "key")
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    }, hand);
    await scrollBy(5000);
    await advance(page, 100);
    await release(page);
    await expect(async () => {
      await advance(page, 200);
      expect(await marks(page)).toBe(1);
    }).toPass();
    await advance(page, 1000);
    expect((await picked(page))?.shown).toBe(false);
  });

test("a new width searches the emails again, and stays put", async ({ page }) => {
  await open(page);
  await find(page, "map of the lake");
  await expect(count(page)).toHaveText("1 of 1");
  await page.setViewportSize({ width: 380, height: 700 });
  await expect(count(page)).toHaveText("No matches");
  // Back again, but no longer the one picked.
  await page.setViewportSize({ width: 1200, height: 700 });
  await expect(count(page)).toHaveText("1 match");
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("1 of 1");
});

test("offline, an email that can't be had is left out until the connection is back", async ({
  page,
}) => {
  await open(page, "&network=app");
  await page.evaluate(() => {
    (window as unknown as { __searchFails?: number }).__searchFails = 12;
    window.dispatchEvent(new Event("offline"));
  });
  await find(page, "tomas");
  await expect(count(page)).toHaveText("No matches");
  await page.evaluate(() => {
    (window as unknown as { __searchFails?: number }).__searchFails = undefined;
    window.dispatchEvent(new Event("online"));
  });
  await expect(count(page)).toHaveText("1 match");
});

test("⌘F is for the conversation showing, whatever is picked in the list", async ({ page }) => {
  await open(page);
  await page
    .getByRole("option")
    .nth(2)
    .click({ modifiers: ["Shift"] });
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(3);
  await page.keyboard.press("Meta+f");
  await expect(field(page)).toBeFocused();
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
  // Off the emails: the clock's jumps make the reader's own scrolls look like
  // a wheel over one.
  await page.mouse.move(5, 5);
  await holdTime(page);
  // Longer than it's waited for.
  await advance(page, 5000);
  expect(await picked(page)).toBeNull();
  await release(page);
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
  const header = card.locator("button[aria-expanded]").first();
  await header.scrollIntoViewIfNeeded();
  const top = () => page.locator(".reader-scroll").evaluate((el) => el.scrollTop);
  const before = await top();
  // Its left end: the bar is over the middle, and Playwright would scroll.
  await header.click({ position: { x: 20, y: 20 } });
  await expect(card).toContainText("1 match");
  await expect(count(page)).toHaveText("3 of 6");
  expect(await top()).toBe(before);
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

  // One the person makes in the same email stays when the marks are drawn
  // again (here, for a new width), until the next step.
  await page.evaluate(() => {
    const frame = [...document.querySelectorAll<HTMLIFrameElement>(".reader-scroll iframe")][1]!;
    frame
      .contentWindow!.getSelection()!
      .selectAllChildren(frame.contentDocument!.querySelectorAll("p")[1]!);
    // Searched again: the first email's text is another one now.
    const other = document.querySelector<HTMLIFrameElement>(".reader-scroll iframe")!;
    other.contentDocument!.querySelector("p")!.textContent = "Paid";
  });
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(count(page)).toHaveText("3 of 5");
  expect(await selected()).toBe("|See you there.");
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("4 of 5");
  await expect.poll(selected).toBe("|DEPOSIT");
  await page.setViewportSize({ width: 1200, height: 700 });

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
  expect(await selected()).toBe("Paid|");
});
