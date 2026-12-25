import { expect, test, type Page } from "@playwright/test";
import brand from "../../brand.json" with { type: "json" };

/**
 * Google no longer accepts this copy of the app (docs/PAID.md → Rotating the
 * secret): the notice looks for the update and can't be put off, and a
 * message being written is kept on this computer until the updated app can
 * save it to Gmail.
 */
const order = (page: Page) =>
  page.evaluate(() => (window as unknown as { __order?: string[] }).__order ?? []);

const notice = (page: Page) => page.getByRole("status", { name: "Update required" });

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/harness.html?mode=shell&synced=1${query}`);
  await expect(page.getByRole("heading", { name: "Inbox" })).toBeVisible();
}

/** A new message with a subject, as far as being kept on this computer. */
async function write(page: Page) {
  await page.keyboard.press("c");
  const card = page.getByRole("form", { name: "New message" });
  await expect(card).toBeVisible();
  await card.getByRole("textbox", { name: "Subject" }).click();
  await page.keyboard.insertText("Cabin weekend");
  return card;
}

test("the notice finds the update by itself and can't be put off", async ({ page }) => {
  await open(page, "&retired&update=found");
  await expect(notice(page)).toContainText(
    `A ${brand.name} update is required to keep signing in to Google.`,
  );
  await expect(notice(page)).toContainText(`${brand.name} 0.2.0 is ready.`);
  await expect(notice(page).getByRole("button", { name: "Later" })).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Update available" })).toHaveCount(0);
  // The account says it too, in a few words.
  await expect(page.getByText("Update required", { exact: true }).first()).toBeVisible();

  // Nor from its What's new.
  await notice(page).getByRole("button", { name: "What’s new" }).click();
  const sheet = page.getByRole("dialog", { name: /What’s new in/ });
  await expect(sheet.getByRole("button", { name: "Install and restart" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Later" })).toHaveCount(0);
});

test("a look that fails offers another and the download page", async ({ page }) => {
  await open(page, "&retired&update=error");
  await expect(notice(page)).toContainText("Couldn’t check for the update.");
  await notice(page).getByRole("button", { name: "Download page" }).click();
  await expect.poll(() => order(page)).toContain(`link_open ${brand.website}/#download`);
  await expect(notice(page).getByRole("button", { name: "Try again" })).toBeVisible();
});

test("with looking for updates turned off, it looks only when asked", async ({ page }) => {
  await open(page, "&retired&update=found&autoCheck=off");
  await expect(notice(page).getByRole("button", { name: "Check for updates" })).toBeVisible();
  await expect(notice(page)).not.toContainText("is ready");
  await notice(page).getByRole("button", { name: "Check for updates" }).click();
  await expect(notice(page)).toContainText("0.2.0 is ready.");
});

test("a message being written is kept, and is back and saved after the update", async ({
  page,
}) => {
  await open(page, "&retired&update=found");
  await expect(notice(page)).toContainText("is ready");
  const card = await write(page);
  await expect(card).toContainText(`Update ${brand.name} to save or send this message`);
  await expect(card.getByRole("button", { name: "Send", exact: true })).toBeDisabled();

  await card.getByRole("button", { name: "Install update and restart" }).click();
  await expect.poll(() => order(page)).toContain("update_install");
  const calls = await order(page);
  expect(calls).toContain("kept_draft_save");
  expect(calls.indexOf("kept_draft_save")).toBeLessThan(calls.indexOf("update_install"));
  await expect(card).toContainText("It’s kept on this computer and will be here after the update.");

  // The updated app: the message is open again, saved to Gmail, and no
  // longer kept here.
  await open(page, "");
  const back = page.getByRole("form", { name: "New message" });
  await expect(back.getByRole("textbox", { name: "Subject" })).toHaveText("Cabin weekend");
  await expect(back).toContainText("Saved to Drafts");
  await expect(back).not.toContainText("to save or send");
  await expect(back.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await expect.poll(() => order(page)).toContain("kept_draft_delete");
  expect(await page.evaluate(() => sessionStorage.getItem("kept"))).toBe("{}");
});

test("what's written during the download is saved before the install", async ({ page }) => {
  await open(page, "&retired&update=found&download=held");
  await expect(notice(page)).toContainText("is ready");
  const card = await write(page);
  await notice(page).getByRole("button", { name: "Install and restart" }).click();
  await expect.poll(() => order(page)).toContain("update_download");
  // Saved before the download too, in case it never ends.
  const kept = () => page.evaluate(() => sessionStorage.getItem("kept") ?? "");
  expect(await kept()).toContain("Cabin weekend");

  const body = card.getByRole("textbox", { name: "Message" });
  await body.click();
  await expect(body).toBeFocused();
  await page.keyboard.insertText("Bring boots");
  // An address still being typed: no Return, and the box isn't left.
  const to = card.getByRole("combobox", { name: "To" });
  await to.click();
  await page.keyboard.insertText("priya@x.example");
  await page.evaluate(() =>
    (window as unknown as { __releaseDownload: () => void }).__releaseDownload(),
  );
  await expect.poll(() => order(page)).toContain("update_install");
  expect(await kept()).toContain("Bring boots");
  expect(await kept()).toContain("priya@x.example");
  // Typing goes on in the box, not into the app's shortcuts.
  await expect(to).toBeFocused();
});

test("a discarded message isn't kept", async ({ page }) => {
  await open(page, "&retired&update=error");
  const card = await write(page);
  // Kept once typing pauses.
  await expect(card).toContainText("It’s kept on this computer");
  await card.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("button", { name: "Discard", exact: true }).last().click();
  await expect(card).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("kept"))).toBe("{}");
});

test("nothing about it shows while Google accepts the app", async ({ page }) => {
  await open(page, "&update=found");
  await expect(notice(page)).toHaveCount(0);
  const card = await write(page);
  await expect(card).toContainText("Saved to Drafts");
  await expect(card).not.toContainText("to save or send");
  expect(await order(page)).not.toContain("kept_draft_save");
});

test("an address with its own mail server can still send", async ({ page }) => {
  await open(page, "&retired&update=error&ownServer");
  const card = await write(page);
  await expect(card).toContainText(`Update ${brand.name} to save this message`);
  await expect(card.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
});

test("a kept message stays current while the updated app is offline", async ({ page }) => {
  await open(page, "&retired&update=error");
  await expect(await write(page)).toContainText("It’s kept on this computer");
  await open(page, "&draftsave=fail");
  const card = page.getByRole("form", { name: "New message" });
  await expect(card.getByRole("textbox", { name: "Subject" })).toHaveText("Cabin weekend");
  // Not an update's matter any more.
  await expect(card).not.toContainText("to save or send");
  await card.getByRole("textbox", { name: "Subject" }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" in May");
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("kept")))
    .toContain("Cabin weekend in May");
});

test("still not updated, a kept message comes back once and stays kept", async ({ page }) => {
  await open(page, "&retired&update=error");
  await expect(await write(page)).toContainText("It’s kept on this computer");
  for (let start = 0; start < 2; start++) {
    await open(page, "&retired&update=error");
    const card = page.getByRole("form", { name: "New message" });
    await expect(card).toContainText("It’s kept on this computer");
    await expect(card).toHaveCount(1);
  }
  const kept = await page.evaluate(() => sessionStorage.getItem("kept"));
  expect(Object.keys(JSON.parse(kept!) as object)).toHaveLength(1);
});

test("Install waits for a message just closed", async ({ page }) => {
  await open(page, "&retired&update=found&draftsave=held");
  await expect(notice(page)).toContainText("is ready");
  await write(page);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect.poll(() => order(page)).toContain("draft_save");
  await notice(page).getByRole("button", { name: "Install and restart" }).click();
  await expect(notice(page)).toContainText("Downloading");
  expect(await order(page)).not.toContain("update_install");
  // The save is refused, so the message is kept, and only then installed.
  const release = () =>
    page.evaluate(() => (window as unknown as { __releaseSaves: () => void }).__releaseSaves());
  await expect(async () => {
    await release();
    expect(await order(page)).toContain("update_install");
  }).toPass();
  const calls = await order(page);
  expect(calls.indexOf("kept_draft_save")).toBeGreaterThan(-1);
  expect(calls.indexOf("kept_draft_save")).toBeLessThan(calls.indexOf("update_install"));
});

test("Install waits for a message being sent", async ({ page }) => {
  await open(page, "&retired&update=found&ownServer");
  await expect(notice(page)).toContainText("is ready");
  const card = await write(page);
  await expect(card).toContainText("It’s kept on this computer");
  await card.getByRole("combobox", { name: "To" }).fill("maya@chen.example");
  await page.keyboard.press("Enter");
  await card.getByRole("button", { name: "Send", exact: true }).click();
  await expect(card).toHaveCount(0);
  await notice(page).getByRole("button", { name: "Install and restart" }).click();
  await expect.poll(() => order(page), { timeout: 12_000 }).toContain("update_install");
  const calls = await order(page);
  expect(calls).toContain("message_send");
  expect(calls.indexOf("message_send")).toBeLessThan(calls.indexOf("update_install"));
  // Sent, so nothing opens again.
  expect(await page.evaluate(() => sessionStorage.getItem("kept"))).toBe("{}");
});

test("a first sign-in that's refused offers the update too", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "onboarding",
      JSON.stringify({ stage: "accounts", path: null, done: [], route: "paid" }),
    ),
  );
  await page.goto(
    "/tests/browser/harness.html?mode=shell&accounts=0&configured=1&paid&retired&update=found",
  );
  await page
    .getByRole("textbox", { name: "License key" })
    .fill("A1B2C3D4-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: "Activate", exact: true }).click();
  await page.getByRole("button", { name: "Add a Gmail account" }).click();
  const signIn = page.getByRole("button", { name: "Sign in with Google" });
  await expect(signIn).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await signIn.click();
  await expect(notice(page)).toContainText("0.2.0 is ready.");
  // Its What's new opens in the app's window, which isn't there yet.
  await expect(notice(page).getByRole("button", { name: "What’s new" })).toHaveCount(0);
});
