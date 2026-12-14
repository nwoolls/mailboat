import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Return and Esc during an input method's conversion (Japanese, Chinese,
 * Korean…) belong to the input method: Return confirms the conversion and
 * Esc cancels it, and the app leaves both alone (#381). A test can't drive
 * a real input method, so it sends the keydowns one gives: Chromium's has
 * `isComposing` set; WebKit's Return that confirms a conversion comes just
 * after the conversion ended, with `isComposing` false and key code 229.
 */
const ways = ["isComposing", "key code 229"] as const;

/**
 * Sends `key` to `field` as an input method's keydown, the `way` an engine
 * does; `primary` holds ⌘ (and Ctrl, for other systems) with it.
 */
const imePress = (
  field: Locator,
  key: "Enter" | "Escape",
  way: (typeof ways)[number],
  primary = false,
) =>
  field.evaluate(
    (el, [name, composing, held]) => {
      const e = new KeyboardEvent("keydown", {
        key: name,
        bubbles: true,
        cancelable: true,
        isComposing: composing,
        metaKey: held,
        ctrlKey: held,
      });
      if (!composing) Object.defineProperty(e, "keyCode", { get: () => 229 });
      el.dispatchEvent(e);
    },
    [key, way === "isComposing", primary] as const,
  );

/** Whether a message was sent (`message_send` asked of the faked Rust side). */
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).includes("message_send"),
  );

/** A new message with a recipient, so Return in the subject or ⌘Return would send it. */
async function sendable(page: Page) {
  await page.goto(card);
  const to = page.getByRole("combobox", { name: "To" });
  await to.click();
  await to.pressSequentially("maya@x.example");
  await page.keyboard.press("Enter");
  await expect(to).toHaveValue("");
}

/** Two frames, for anything the key changed to be drawn. */
const frames = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const card = "/tests/browser/harness.html?mode=card&contacts=demo";
const form = (page: Page) => page.locator('section.compose-card form[aria-label="New message"]');

for (const way of ways) {
  test(`in To, the input method's Return and Esc (${way}) leave the typed text alone`, async ({
    page,
  }) => {
    await page.goto(card);
    const to = page.getByRole("combobox", { name: "To" });
    await to.click();
    await to.pressSequentially("maya");
    await imePress(to, "Enter", way);
    await imePress(to, "Escape", way);
    await frames(page);
    // Not made an address, not cleared, not left; the card stays open.
    await expect(to).toHaveValue("maya");
    await expect(to).toBeFocused();
    await expect(form(page)).toBeVisible();
    // A plain Return still makes it an address.
    await page.keyboard.press("Enter");
    await expect(to).toHaveValue("");
  });

  test(`in Write with AI, the input method's Return and Esc (${way}) neither ask nor close`, async ({
    page,
  }) => {
    await page.goto(card);
    await expect(form(page)).toBeVisible();
    await page.getByRole("button", { name: "Write with AI" }).click();
    const ask = page.getByRole("textbox", { name: "Ask the AI" });
    await ask.click();
    await ask.pressSequentially("thank them");
    await imePress(ask, "Enter", way);
    await imePress(ask, "Escape", way);
    await frames(page);
    await expect(ask).toHaveValue("thank them");
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Write with AI" })).toBeVisible();
    await expect(form(page)).toBeVisible();
  });

  test(`in a reply's text, the input method's Esc (${way}) keeps the keyboard there`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1200, height: 700 });
    await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const text = page.getByRole("region", { name: "Reply" }).locator(".ProseMirror");
    await expect(text).toBeFocused();
    await imePress(text, "Escape", way);
    await frames(page);
    await expect(text).toBeFocused();
  });

  test(`in the subject, the input method's Return (${way}) doesn't send`, async ({ page }) => {
    await sendable(page);
    const subject = page.getByRole("textbox", { name: "Subject" });
    await subject.click();
    await page.keyboard.insertText("Lunch");
    await imePress(subject, "Enter", way);
    await frames(page);
    expect(await sent(page)).toBe(false);
    await expect(form(page)).toBeVisible();
    // A plain Return in the subject still sends.
    await page.keyboard.press("Enter");
    await expect.poll(() => sent(page)).toBe(true);
  });

  test(`the input method's ⌘Return (${way}) doesn't send`, async ({ page }) => {
    await sendable(page);
    const to = page.getByRole("combobox", { name: "To" });
    await to.pressSequentially("jordan");
    await imePress(to, "Enter", way, true);
    await frames(page);
    expect(await sent(page)).toBe(false);
    await expect(to).toHaveValue("jordan");
  });

  test(`in a reply's To, the input method's Esc (${way}) neither leaves nor commits`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1200, height: 700 });
    await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
    await page.getByRole("option").first().click();
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    const reply = page.getByRole("region", { name: "Reply" });
    const to = reply.getByRole("combobox", { name: "To" });
    // The reply puts the keyboard in its text as it opens, and again a
    // frame later (TipTap's focus, in WebKit). On a busy machine that frame
    // came after the move to To and took the keyboard back from it
    // (docs/ROADMAP.md → Flaky tests), so To waits for it to have passed.
    await expect(reply.locator(".ProseMirror")).toBeFocused();
    await frames(page);
    await to.focus();
    const chips = reply.locator("[data-chip-remove]");
    const before = await chips.count();
    await to.pressSequentially("jordan@x.example");
    // With the window's handler in the way too: it blurs a field on Esc,
    // and the To line makes what's typed an address when it loses focus.
    await imePress(to, "Escape", way);
    await frames(page);
    await expect(to).toBeFocused();
    await expect(to).toHaveValue("jordan@x.example");
    await expect(chips).toHaveCount(before);
  });
}
