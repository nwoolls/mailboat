import { expect, type Page, test } from "@playwright/test";

/**
 * A changed search whose words the cache can't answer on its own
 * (`subject:`) finds nothing here, and Gmail is asked once the text stops
 * changing. Until Gmail has answered, the empty list says Gmail is being
 * searched: "No matches" flashed for about a second before the results
 * (2026-12-14).
 */
const box = (page: Page) => page.getByRole("searchbox", { name: "Search mail" });
const list = (page: Page) => page.getByRole("listbox", { name: "Conversations" });
const maya = (page: Page) => list(page).getByRole("option", { name: /Maya/ });

const open = async (page: Page, extra = "") => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1${extra}`);
  await expect(list(page).getByRole("option").first()).toBeVisible();
};

/** Records, from now on, whether "No matches" was ever on the page. */
const watchNoMatches = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __sawNoMatches: boolean };
    w.__sawNoMatches = false;
    const look = () => {
      if (document.body.textContent?.includes("No matches")) w.__sawNoMatches = true;
    };
    new MutationObserver(look).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    look();
  });
const sawNoMatches = (page: Page) =>
  page.evaluate(() => (window as unknown as { __sawNoMatches: boolean }).__sawNoMatches);
const holdGmail = (page: Page) =>
  page.evaluate(() => (window as unknown as { __holdGmailSearch: () => void }).__holdGmailSearch());
const releaseGmail = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __releaseGmailSearch: () => void }).__releaseGmailSearch(),
  );
/** Waits until Gmail has been asked (after the text settled) and is held. */
const gmailAsked = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __gmailHeld?: unknown[] }).__gmailHeld?.length ?? 0,
      ),
    )
    .toBe(1);

test("a changed search says it's searching Gmail, not No matches, until Gmail answers", async ({
  page,
}) => {
  await open(page);
  await box(page).fill("from:maya");
  await expect(maya(page).first()).toBeVisible();

  await holdGmail(page);
  await watchNoMatches(page);
  // As pasted: the whole search in one step.
  await box(page).fill("from:maya subject:launch");
  await expect(page.getByText("Searching Gmail…")).toBeVisible();
  await gmailAsked(page);
  // The last search's rows are gone: what shows next is Gmail's answer.
  await expect(list(page).getByRole("option")).toHaveCount(0);
  await expect(page.getByText("Searching Gmail…")).toBeVisible();

  await releaseGmail(page);
  await expect(maya(page).first()).toBeVisible();
  expect(await sawNoMatches(page)).toBe(false);
});

test("No matches shows once Gmail has found nothing", async ({ page }) => {
  await open(page);
  await holdGmail(page);
  await watchNoMatches(page);
  await box(page).fill("no-results");
  await gmailAsked(page);
  await expect(page.getByText("Searching Gmail…")).toBeVisible();
  expect(await sawNoMatches(page)).toBe(false);

  await releaseGmail(page);
  await expect(page.getByText("No matches for “no-results”")).toBeVisible();
  await expect(page.getByText("Searching Gmail…")).toBeHidden();
});

test("offline, an empty search says No matches rather than waiting for Gmail", async ({
  page,
  context,
}) => {
  await open(page, "&network=app");
  await context.setOffline(true);
  await box(page).fill("no-results");
  await expect(page.getByText("No matches for “no-results”")).toBeVisible();
  await expect(page.getByText("Searching Gmail…")).toBeHidden();
});
