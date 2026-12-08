import { expect, type Page, test } from "@playwright/test";

/**
 * Inbox categories (Settings → Viewing): tabs beside the Inbox's title,
 * pills in a sunken groove. The whole window with the demo's Inbox sorted
 * into Gmail's categories by its made-up `CATEGORY_*` labels.
 */
const open = (page: Page, categories = "1") =>
  page.goto(`/tests/browser/harness.html?mode=shell&synced=1&categories=${categories}`);
const tabs = (page: Page) => page.getByRole("tablist", { name: "Inbox categories" });
// By its name alone: Playwright matches it within the tab's ("Updates" in
// "Updates 1"), and no category's name is inside another's.
const tab = (page: Page, name: string) => tabs(page).getByRole("tab", { name });
const rows = (page: Page) => page.getByRole("option");

/** Records whether `text` ever shows on the page, so a flash counts too. */
async function watchFor(page: Page, text: string) {
  await page.addInitScript((t) => {
    const w = window as unknown as { __saw?: boolean };
    new MutationObserver(() => {
      if (document.body?.innerText.includes(t)) w.__saw = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, text);
}
const saw = (page: Page) =>
  page.evaluate(() => (window as unknown as { __saw?: boolean }).__saw ?? false);
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

test("the tabs sit beside the title, and each lists its own mail", async ({ page }) => {
  await open(page);
  await expect(tabs(page)).toBeVisible();
  await expect(tabs(page).getByRole("tab")).toHaveText([
    "Primary",
    "Promotions",
    "Social",
    "Updates1",
    "Forums",
  ]);
  await expect(tab(page, "Primary")).toHaveAttribute("aria-selected", "true");
  // Beside the title, on its line.
  const title = await page.locator("[data-card-title]").boundingBox();
  const groove = await tabs(page).boundingBox();
  expect(groove!.x).toBeGreaterThan(title!.x + title!.width);
  expect(Math.abs(groove!.y + groove!.height / 2 - (title!.y + title!.height / 2))).toBeLessThan(3);
  await expect(rows(page).filter({ hasText: "Lisbon in May?" })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: "Winter planners" })).toHaveCount(0);

  await tab(page, "Promotions").click();
  await expect(tab(page, "Promotions")).toHaveAttribute("aria-selected", "true");
  await expect(rows(page)).toHaveText([/Winter planners/, /Fares to Lisbon/]);
});

test("the sidebar's Inbox count is Primary's unread", async ({ page }) => {
  await open(page);
  await expect(tabs(page)).toBeVisible();
  // Primary has three unread (Lisbon, the sign-in code, Sunday dinner);
  // the unread newsletter is in Updates.
  await expect(page.getByRole("navigation").getByRole("button", { name: /^Inbox/ })).toHaveText(
    "Inbox3",
  );
});

test("the open pill slides from the tab it was on, never in from the left", async ({ page }) => {
  await open(page);
  await tab(page, "Social").click();
  await expect(tab(page, "Social")).toHaveAttribute("aria-selected", "true");
  // The first slide finished.
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector(".category-pill")!.getAnimations().length),
    )
    .toBe(0);
  // The next slide, stepped by hand from its start to its end, as soon as
  // the pill is moved: sampled on real frames, a busy runner drew none
  // between the two ends (docs/ROADMAP.md → Flaky tests).
  const xs = await page.evaluate(
    () =>
      new Promise<number[]>((done, fail) => {
        const groove = document.querySelector("[data-category-tabs]")!;
        const pill = groove.querySelector<HTMLElement>(".category-pill")!;
        const at = () => pill.getBoundingClientRect().left - groove.getBoundingClientRect().left;
        const seen = [at()];
        const moved = new MutationObserver(() => {
          const slides = pill.getAnimations();
          if (slides.length === 0) return;
          moved.disconnect();
          for (const a of slides) a.pause();
          const end = Math.max(...slides.map((a) => Number(a.effect!.getComputedTiming().endTime)));
          for (let t = 0; t < end; t += 16) {
            for (const a of slides) a.currentTime = t;
            seen.push(at());
          }
          for (const a of slides) a.finish();
          seen.push(at());
          done(seen);
        });
        moved.observe(pill, { attributes: true, attributeFilter: ["style"] });
        groove.querySelector<HTMLElement>('[data-category="updates"]')!.click();
        setTimeout(() => fail(new Error("the pill never started a slide")), 5000);
      }),
  );
  const start = xs[0]!;
  const end = xs.at(-1)!;
  expect(end).toBeGreaterThan(start);
  // It slides: some frame shows it on the way, not only at either end.
  expect(xs.some((x) => x > start + 2 && x < end - 2)).toBe(true);
  // Every frame between where it was and where it went: no jump back to
  // the first tab and no restart.
  for (const x of xs) {
    expect(x).toBeGreaterThanOrEqual(start - 1);
    expect(x).toBeLessThanOrEqual(end + 1);
  }
  for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]! - 0.5);
});

test("the pill follows its tab when the list and counts refresh", async ({ page }) => {
  await open(page);
  await tab(page, "Updates").click();
  await expect(tab(page, "Updates")).toHaveText("Updates1");
  await expect(rows(page)).toHaveCount(4);
  // Archiving the unread newsletter refreshes the list and takes the
  // tab's count away, so the tab narrows.
  await rows(page).filter({ hasText: "Fewer tabs, better afternoons" }).click();
  await page.keyboard.press("e");
  await expect(rows(page)).toHaveCount(3);
  await expect(tab(page, "Updates")).toHaveText("Updates");
  await expect(tab(page, "Updates")).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(async () => {
      const pill = (await page.locator(".category-pill").boundingBox())!;
      const updates = (await tab(page, "Updates").boundingBox())!;
      return Math.max(Math.abs(pill.x - updates.x), Math.abs(pill.width - updates.width));
    })
    .toBeLessThan(1);
});

test("switching categories drops the picks of the last one", async ({ page }) => {
  await open(page);
  await tab(page, "Promotions").click();
  await rows(page).first().click();
  await page.keyboard.press("x");
  await expect(page.getByText("1 selected")).toBeVisible();
  await tab(page, "Social").click();
  await expect(page.getByText(/selected$/)).toHaveCount(0);
  await tab(page, "Promotions").click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText(/selected$/)).toHaveCount(0);
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
});

test("clicking the Inbox from another tab opens Primary, as a new list", async ({ page }) => {
  await open(page);
  await tab(page, "Promotions").click();
  await rows(page).first().click();
  await expect(page.locator(".reader-scroll")).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: /^Inbox/ })
    .click();
  await expect(tab(page, "Primary")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
});

test("the list is Primary from the start, before the tabs show", async ({ page }) => {
  // The counts answer late: the list mustn't show the whole Inbox meanwhile
  // (the harness answers the plain Inbox with all of it, promotions too).
  await watchFor(page, "Winter planners");
  await page.goto("/tests/browser/harness.html?mode=shell&synced=1&categories=1&countsDelay=1500");
  await expect(rows(page).filter({ hasText: "Lisbon in May?" })).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(0);
  // No Inbox count until Primary's is known.
  await expect(page.getByRole("navigation").getByRole("button", { name: /^Inbox/ })).toHaveText(
    "Inbox",
  );
  await expect(tabs(page)).toBeVisible();
  await expect(page.getByRole("navigation").getByRole("button", { name: /^Inbox/ })).toHaveText(
    "Inbox3",
  );
  expect(await saw(page)).toBe(false);
});

test("the Inbox waits for the settings before it lists anything", async ({ page }) => {
  // Settings answer late: until they say the Inbox is split, it isn't
  // asked for, so its unsplit rows can't show and linger.
  await watchFor(page, "Winter planners");
  await page.goto(
    "/tests/browser/harness.html?mode=shell&synced=1&categories=1&settingsDelay=1500",
  );
  await expect(tabs(page)).toBeVisible();
  await expect(rows(page).filter({ hasText: "Lisbon in May?" })).toHaveCount(1);
  expect(await saw(page)).toBe(false);
  expect(await order(page)).not.toContain("threads_list system:inbox");
});

test("an empty tab isn't all caught up while the counts are still coming", async ({ page }) => {
  await watchFor(page, "All caught up");
  await page.goto(
    "/tests/browser/harness.html?mode=shell&synced=1&categories=primary-empty&countsDelay=1500",
  );
  await expect(page.getByText("Nothing in Primary")).toBeVisible();
  expect(await saw(page)).toBe(false);
});

test("the tabs are one Tab stop, with the arrows inside", async ({ page }) => {
  await open(page);
  await expect(tab(page, "Primary")).toHaveAttribute("tabindex", "0");
  await expect(tab(page, "Social")).toHaveAttribute("tabindex", "-1");
  await tab(page, "Primary").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Promotions")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Promotions")).toBeFocused();
  await page.keyboard.press("End");
  await expect(tab(page, "Forums")).toBeFocused();
  // Ctrl+Tab from inside the strip moves the focus with it.
  await page.keyboard.press("Control+Tab");
  await expect(tab(page, "Primary")).toBeFocused();
  // The arrows stayed with the tabs: nothing in the list was selected.
  await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
  // The next Tab stop is the open tab's panel: the list.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tabpanel", { name: "Primary" })).toBeFocused();
});

test("the tabs control a panel that's there even when the tab is empty", async ({ page }) => {
  await open(page, "primary-empty");
  await expect(page.getByText("Nothing in Primary")).toBeVisible();
  const target = await tab(page, "Primary").getAttribute("aria-controls");
  const panel = page.locator(`#${target}`);
  await expect(panel).toHaveAttribute("role", "tabpanel");
  await expect(panel).toHaveAttribute("aria-labelledby", "category-tab-primary");
  await expect(panel).toContainText("Nothing in Primary");
});

test("the open tab comes back into view when the strip narrows", async ({ page }) => {
  await open(page);
  await tab(page, "Forums").click();
  await expect(tab(page, "Forums")).toHaveAttribute("aria-selected", "true");
  // Narrowed after the switch, as the reader opening or the window would.
  await tabs(page).evaluate((el) => (el.style.maxWidth = "200px"));
  await expect
    .poll(async () => {
      const strip = (await tabs(page).boundingBox())!;
      const forums = (await tab(page, "Forums").boundingBox())!;
      return forums.x >= strip.x - 1 && forums.x + forums.width <= strip.x + strip.width + 1;
    })
    .toBe(true);
});

test("a narrow list keeps the open tab in view", async ({ page }) => {
  await open(page);
  await expect(tabs(page)).toBeVisible();
  // As narrow as the strip gets beside an open conversation, where it
  // scrolls (switching tabs closes the conversation, so it's set here).
  await tabs(page).evaluate((el) => (el.style.maxWidth = "200px"));
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+Shift+Tab");
  await expect(tab(page, "Forums")).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(async () => {
      const strip = (await tabs(page).boundingBox())!;
      const forums = (await tab(page, "Forums").boundingBox())!;
      return forums.x >= strip.x - 1 && forums.x + forums.width <= strip.x + strip.width + 1;
    })
    .toBe(true);
});

test("when the last mail leaves the Inbox, the tabs go", async ({ page }) => {
  await open(page);
  await tab(page, "Promotions").click();
  await expect(rows(page)).toHaveCount(2);
  await page.evaluate(async () => {
    const w = window as unknown as {
      __inboxEmptied: boolean;
      __invalidateAll: () => Promise<void>;
    };
    w.__inboxEmptied = true;
    await w.__invalidateAll();
  });
  await expect(tabs(page)).toHaveCount(0);
  await expect(page.getByText("All caught up")).toBeVisible();
  await expect(page.locator("[data-card-title]")).toHaveText("Inbox");
  // New mail comes in: the tabs come back on Primary, not on the tab that
  // was open before Inbox zero.
  await page.evaluate(async () => {
    const w = window as unknown as {
      __inboxEmptied: boolean;
      __invalidateAll: () => Promise<void>;
    };
    w.__inboxEmptied = false;
    await w.__invalidateAll();
  });
  await expect(tab(page, "Primary")).toHaveAttribute("aria-selected", "true");
});

test("Ctrl+Tab goes to the next category and Ctrl+Shift+Tab back", async ({ page }) => {
  await open(page);
  await expect(tabs(page)).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+Tab");
  await expect(tab(page, "Promotions")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+Shift+Tab");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(tab(page, "Forums")).toHaveAttribute("aria-selected", "true");
  await expect(rows(page)).toHaveText([/Route reset on Thursday/]);
});

test("archiving in a category takes the row out", async ({ page }) => {
  await open(page);
  await tab(page, "Promotions").click();
  await expect(rows(page)).toHaveCount(2);
  await rows(page).first().click();
  await page.keyboard.press("e");
  await expect(rows(page)).toHaveText([/Fares to Lisbon/]);
});

test("an empty Primary says where the rest is and goes there", async ({ page }) => {
  await open(page, "primary-empty");
  await expect(tabs(page)).toBeVisible();
  await expect(page.getByText("Nothing in Primary")).toBeVisible();
  await expect(page.getByText("1 unread in Updates.")).toBeVisible();
  // Not Inbox zero: no "All caught up".
  await expect(page.getByText("All caught up")).toHaveCount(0);
  await page.getByRole("button", { name: "Show Updates" }).click();
  await expect(tab(page, "Updates")).toHaveAttribute("aria-selected", "true");
  await expect(rows(page).filter({ hasText: "Fewer tabs, better afternoons" })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: "Lisbon in May?" })).toHaveCount(0);
});

test("at Inbox zero the tabs go and the Inbox is all caught up", async ({ page }) => {
  await open(page, "inbox-empty");
  await expect(page.getByText("All caught up")).toBeVisible();
  await expect(tabs(page)).toHaveCount(0);
  await expect(page.locator("[data-card-title]")).toHaveText("Inbox");
});

test("without categories on, the Inbox has no tabs", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&synced=1");
  await expect(rows(page).first()).toBeVisible();
  await expect(tabs(page)).toHaveCount(0);
});
