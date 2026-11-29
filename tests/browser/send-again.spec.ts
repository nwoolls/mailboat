import { expect, type Page, test } from "@playwright/test";

/**
 * Send again (docs/ROADMAP.md → 0.3.0 → "Clone a sent email"): a
 * conversation holding an email you sent offers "Send again…" in its
 * right-click menu, which opens that email as a new message with the
 * same people, subject, body and file, and a note about the file. And
 * "Save as template…", which saves the same email as a template.
 */
const open = (page: Page, extra = "") =>
  page.goto(`/tests/browser/harness.html?mode=shell&rows=1&conversation=all${extra}`);

async function sendAgainFrom(page: Page, subject: string) {
  await page.getByRole("option").filter({ hasText: subject }).click({ button: "right" });
  return page.getByRole("menu", { name: "Conversation" });
}

test("an email you sent opens again as a new message, with its file", async ({ page }) => {
  await open(page);
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Send again…" }).click();

  const card = page.getByRole("dialog").or(page.locator("form")).last();
  await expect(page.getByRole("combobox", { name: "To" })).toBeVisible();
  // The same people (the email you sent went to Maya), Bcc from Gmail.
  await expect(page.locator("[data-address-line=to]")).toContainText("Maya Chen");
  await expect(page.locator("[data-address-line=bcc]")).toContainText("books@rivera.example");
  await expect(page.getByRole("textbox", { name: "Subject" })).toHaveText(/Lisbon in May\?/);
  await expect(card).toContainText("Sent once already.");

  // The file came along, and a note says so; Remove it takes it off.
  const note = page.getByRole("note", { name: "Sending again" });
  await expect(note).toHaveText(/Includes the file from the original\./);
  await expect(page.getByText("Lisbon itinerary.pdf")).toBeVisible();
  await note.getByRole("button", { name: "Remove it" }).click();
  await expect(page.getByText("Lisbon itinerary.pdf")).toHaveCount(0);
  await expect(note).toHaveCount(0);
});

test("the note says when Bcc couldn't be read, and can be dismissed", async ({ page }) => {
  await open(page, "&bcc=unknown");
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Send again…" }).click();
  const note = page.getByRole("note", { name: "Sending again" });
  await expect(note).toContainText("The original’s Bcc couldn’t be read from Gmail.");
  await note.getByRole("button", { name: "Dismiss" }).click();
  await expect(note).toHaveCount(0);
  // Its button gone, the message has focus (review).
  await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
  // The file stays: dismissing only hides the note.
  await expect(page.getByText("Lisbon itinerary.pdf")).toBeVisible();
});

test("a conversation with only received mail doesn't offer it", async ({ page }) => {
  await open(page);
  const rows = page.getByRole("option");
  await expect(rows.first()).toBeVisible();
  // One you never wrote in: no Send again.
  const received = rows.filter({ hasNotText: /Lisbon in May\?|Climbing Thursday\?/ }).first();
  await received.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Conversation" });
  await expect(menu.getByRole("menuitem", { name: "Forward" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Send again…" })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Save as template…" })).toHaveCount(0);
});

/** What the last Save as template saved (the harness keeps it). */
const saved = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          __savedTemplate?: { name: string; subject: string; body: string; to: unknown[] };
        }
      ).__savedTemplate,
  );

test("Save as template saves an email you sent, without its signature", async ({ page }) => {
  await open(page);
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Save as template…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as template" });
  await expect(dialog.getByLabel("Name")).toHaveValue("Lisbon in May?");
  await expect(dialog.getByLabel("Keep the subject")).toBeChecked();
  await expect(dialog.getByLabel("Keep From and the people it’s to")).not.toBeChecked();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("Saved as the template “Lisbon in May?”")).toBeVisible();
  const t = await saved(page);
  expect(t?.body).toContain("Sent once already.");
  expect(t?.body).not.toContain("Alex Rivera");
  expect(t?.body).not.toContain("gmail_signature");
  expect(t?.subject).toContain("Lisbon in May?");
  expect(t?.to).toEqual([]);
  // Nothing was opened to send.
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveCount(0);
});

test("Send again's copy has its signature under the text, left out of a template", async ({
  page,
}) => {
  await open(page);
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Send again…" }).click();
  const body = page.getByRole("textbox", { name: "Message" });
  // The signature is under the text, as a new message's, not in it.
  await expect(body).toContainText("Sent once already.");
  await expect(body).not.toContainText("Alex Rivera");
  await expect(page.getByTitle("Signature (changes with From)")).toBeVisible();
  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("option", { name: "Save as template…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as template" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const t = await saved(page);
  expect(t?.body).toContain("Sent once already.");
  expect(t?.body).not.toContain("Alex Rivera");
});

test("a message written while Send again is on its way is kept", async ({ page }) => {
  await open(page, "&sourceGate=1");
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Send again…" }).click();
  // Meanwhile, a new message with something in it.
  await page.keyboard.press("c");
  const subject = page.getByRole("textbox", { name: "Subject" });
  await subject.click();
  await page.keyboard.type("Kept draft");
  await page.evaluate(() =>
    (window as unknown as { __releaseSource: () => void }).__releaseSource(),
  );
  await expect(page.locator("[data-address-line=bcc]")).toContainText("books@rivera.example");
  // The message written meanwhile is set aside, not lost (review).
  await expect(page.getByRole("button", { name: "Kept draft" })).toBeVisible();
});

test("of two Save as template on their way, the last one asked for opens", async ({ page }) => {
  await open(page, "&sourceGate=1");
  for (const subject of ["Lisbon in May?", "Climbing Thursday?"]) {
    const menu = await sendAgainFrom(page, subject);
    await menu.getByRole("menuitem", { name: "Save as template…" }).click();
  }
  const release = (which: number) =>
    page.evaluate(
      (i) => (window as unknown as { __releaseSource: (i: number) => void }).__releaseSource(i),
      which,
    );
  // The second answers first, then the first: the first is too late.
  await release(1);
  const dialog = page.getByRole("dialog", { name: "Save as template" });
  await expect(dialog.getByLabel("Name")).toHaveValue(/Climbing Thursday\?/);
  await release(0);
  await page.waitForTimeout(300);
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByLabel("Name")).toHaveValue(/Climbing Thursday\?/);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved(page))?.subject).toContain("Climbing Thursday?");
});

test("keeping the people says when Bcc couldn't be read", async ({ page }) => {
  await open(page, "&bcc=unknown");
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Save as template…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as template" });
  const bcc = dialog.getByRole("note").filter({ hasText: "Bcc" });
  await expect(bcc).toHaveCount(0);
  await dialog.getByLabel("Keep From and the people it’s to").check();
  await expect(bcc).toHaveText("The original’s Bcc couldn’t be read from Gmail, so it isn’t kept.");
});

test("sent only to a Bcc Gmail couldn't give, From can still be kept", async ({ page }) => {
  await open(page, "&bcc=unknown&to=none");
  const menu = await sendAgainFrom(page, "Lisbon in May?");
  await menu.getByRole("menuitem", { name: "Save as template…" }).click();
  const dialog = page.getByRole("dialog", { name: "Save as template" });
  await dialog.getByLabel("Keep From and the people it’s to").check();
  await expect(dialog.getByRole("note")).toContainText("Bcc couldn’t be read");
});
