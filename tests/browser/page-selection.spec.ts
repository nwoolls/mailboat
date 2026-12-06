import { expect, test, type Page } from "@playwright/test";

/**
 * The right-click menu's "Translate selection" (macOS) is offered only over
 * text selected in an email. Rust can't tell which frame WebKit's selection
 * is in, so the page says whether it has a selection of its own
 * (`page_selection_set`): at the start, then on each change. Text selected
 * inside an email's frame isn't the page's.
 */
const sent = (page: Page) =>
  page.evaluate(() =>
    ((window as unknown as { __order?: string[] }).__order ?? []).filter((e) =>
      e.startsWith("page_selection_set:"),
    ),
  );

const nextFrame = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done(null))));

test("the page says whether it has text selected, and an email's selection isn't its own", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
  await page.getByRole("option").first().click();
  const email = page.locator(".reader-scroll iframe").first();
  await expect(email).toBeVisible();
  await expect(page.getByRole("status", { name: "Loading message" })).toHaveCount(0);
  // Said at the start (more than once if the page mounts twice in
  // development), always "none".
  await expect.poll(async () => (await sent(page)).length).toBeGreaterThan(0);
  const start = await sent(page);
  expect(new Set(start)).toEqual(new Set(["page_selection_set:false"]));
  const after = async () => (await sent(page)).slice(start.length);

  // Text in the app's own page (the conversation's heading), selected
  // twice over: said once.
  const selectHeading = () =>
    page.evaluate(() => {
      const heading = document.querySelector(".reader-scroll h1, .reader-scroll h2");
      if (!heading) throw new Error("no heading in the reader");
      const range = document.createRange();
      range.selectNodeContents(heading);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
  await selectHeading();
  await expect.poll(after).toEqual(["page_selection_set:true"]);
  await selectHeading();
  await nextFrame(page);
  expect(await after()).toEqual(["page_selection_set:true"]);

  // Cleared: said once more.
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect.poll(after).toEqual(["page_selection_set:true", "page_selection_set:false"]);

  // Text selected inside an email: the page still has none.
  await email.evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    const selection = doc.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    if (!selection.toString().trim()) throw new Error("nothing selected in the email");
  });
  await nextFrame(page);
  expect(await after()).toEqual(["page_selection_set:true", "page_selection_set:false"]);
});
