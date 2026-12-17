import { expect, type Page, test } from "@playwright/test";

/**
 * Unsubscribe from an email's mailing list (owner, 2026-12-17, mockup A):
 * beside Details on an open email from a list, or in its ⋯ menu; always
 * confirmed first; afterwards the email says "Unsubscribed". The fake Rust
 * side (`&unsubscribe=…` in harness.tsx) offers it on the newest email.
 */

const cards = (page: Page) => page.locator(".reader-scroll section[data-message-id]");

const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

/** The whole window, its conversation open, the newest email offering `kind`. */
async function open(page: Page, extra: string) {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto(`/tests/browser/harness.html?mode=shell&rows=1&conversation=all${extra}`);
  await page.getByRole("option").first().click();
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  const newest = cards(page).last();
  return { newest, id: Number(await newest.getAttribute("data-message-id")) };
}

/**
 * The reader lands on an email and holds it there while emails load, so a
 * header moves until a person's scroll ends that (email-actions.spec.ts has
 * the history): a wheel ends it, and the reader goes to its top, still.
 */
async function landingEnded(page: Page) {
  await page.mouse.move(1150, 780);
  await page.evaluate(() => {
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 0 }));
    document.querySelector(".reader-scroll")!.scrollTo({ top: 0, behavior: "instant" });
  });
  await expect
    .poll(() =>
      page
        .locator(".reader-scroll")
        .evaluate((e) => e.getAnimations().filter((a) => a.playState === "running").length),
    )
    .toBe(0);
}

test("one-click: asked first, then the email says Unsubscribed", async ({ page }) => {
  const { newest, id } = await open(page, "&unsubscribe=oneClick");
  // Only the email from the list offers it.
  await expect(page.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(1);
  await newest.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from .+\?$/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("A few more emails may arrive");
  // Cancel sends nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await order(page)).filter((c) => c.startsWith("message_unsubscribe"))).toEqual([]);

  await newest.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await dialog.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: /^Unsubscribed from / })).toBeVisible();
  await expect(newest.getByText("Unsubscribed", { exact: true })).toBeVisible();
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(0);
  expect(await order(page)).toContain(`message_unsubscribe:${id}`);
});

test("a failed request stays in the dialog, and trying again works", async ({ page }) => {
  const { newest } = await open(page, "&unsubscribe=oneClick&unsubscribeFail=1");
  await newest.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from / });
  const confirm = dialog.getByRole("button", { name: "Unsubscribe", exact: true });
  await confirm.click();
  await expect(dialog).toContainText("Couldn’t unsubscribe: the list’s server didn’t answer");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(newest.getByText("Unsubscribed", { exact: true })).toBeVisible();
});

test("the email's menu offers it only where the email does", async ({ page }) => {
  const { newest } = await open(page, "&unsubscribe=email");
  // A right-click on its header opens its menu, with no hover to wait on.
  // The reader lands again whenever the conversation reloads (after
  // unsubscribing too), so before each.
  const menuOf = async (card: ReturnType<typeof cards>) => {
    await landingEnded(page);
    await card.locator("[data-email-header]").click({ button: "right" });
    return page.getByRole("menu", { name: "This email" });
  };
  const menu = await menuOf(newest);
  await menu.getByRole("menuitem", { name: "Unsubscribe…" }).click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from / });
  await expect(dialog).toContainText("You’ll find it in Sent.");
  await dialog.getByRole("button", { name: "Send and unsubscribe" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /^Unsubscribe email sent to / }),
  ).toBeVisible();

  const other = await menuOf(cards(page).nth(-2));
  await expect(other.getByRole("menuitem", { name: "Show original" })).toBeVisible();
  await expect(other.getByRole("menuitem", { name: "Unsubscribe…" })).toHaveCount(0);
});

test("a web page opens in the browser, with no toast, and stays offered", async ({ page }) => {
  const { newest } = await open(page, "&unsubscribe=website");
  await newest.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe on .+’s website\?$/ });
  await dialog.getByRole("button", { name: "Open the page" }).click();
  await expect(dialog).toHaveCount(0);
  // The app can't know whether it was finished on the page.
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /nsubscribe/ })).toHaveCount(0);
});

test("an email cached before the app kept list headers asks Gmail once", async ({ page }) => {
  const { newest, id } = await open(page, "&unsubscribe=unknown");
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
  expect((await order(page)).filter((c) => c.startsWith("message_unsubscribe_fill"))).toEqual([
    `message_unsubscribe_fill:${id}`,
  ]);
});

type Hooks = {
  __setUnsubscribe: (id: number, state: { state: string; kind?: string }) => void;
  __invalidateAll: () => Promise<void>;
  __releaseFill: () => void;
  __fetching: () => number;
};

test("a late answer from Gmail doesn't bring back an offer that's gone", async ({ page }) => {
  const { newest, id } = await open(page, "&unsubscribe=unknown&unsubscribeFill=held");
  await expect.poll(() => order(page)).toContain(`message_unsubscribe_fill:${id}`);
  // Gmail's answer is kept, then the email goes to Spam before the answer
  // reaches the reader.
  await page.evaluate((email) => {
    const w = window as unknown as Hooks;
    w.__setUnsubscribe(email, { state: "none" });
    w.__releaseFill();
  }, id);
  await expect.poll(() => page.evaluate(() => (window as unknown as Hooks).__fetching())).toBe(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(0);
});

test("the dialog stays while open, and doesn't come back on its own", async ({ page }) => {
  const { newest, id } = await open(page, "&unsubscribe=oneClick");
  await newest.getByRole("button", { name: "Unsubscribe", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /^Unsubscribe from .+\?$/ });
  await expect(dialog).toBeVisible();
  // The email stops offering it (moved to Spam elsewhere): the dialog
  // stays, and the app checks again when confirmed.
  await page.evaluate(async (email) => {
    const w = window as unknown as Hooks;
    w.__setUnsubscribe(email, { state: "none" });
    await w.__invalidateAll();
  }, id);
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  // Offered again later (back from Spam): no dialog until it's pressed.
  await page.evaluate(async (email) => {
    const w = window as unknown as Hooks;
    w.__setUnsubscribe(email, { state: "offered", kind: "oneClick" });
    await w.__invalidateAll();
  }, id);
  await expect(newest.getByRole("button", { name: "Unsubscribe", exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);
});
