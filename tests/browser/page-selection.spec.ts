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

  // Makes the watcher check now, rather than when WebKit's queued (and
  // possibly merged) selectionchange arrives; the harness records a report
  // as it's sent, so after a turn of the page's tasks it's in the log.
  const checkNow = () =>
    page.evaluate(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      await new Promise((done) => setTimeout(done, 0));
    });
  const selectIn = (selector: string) =>
    page.evaluate((sel) => {
      const node = document.querySelector(sel);
      if (!node) throw new Error(`nothing matches ${sel}`);
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    }, selector);
  const heading = ".reader-scroll :is(h1, h2)";

  // Text in the app's own page (the conversation's heading) is said once,
  // however often the watcher checks while it stays selected; clearing it
  // is said once more.
  await selectIn(heading);
  await expect.poll(after).toEqual(["page_selection_set:true"]);
  await checkNow();
  expect(await after()).toEqual(["page_selection_set:true"]);
  await page.evaluate(() => document.getSelection()!.removeAllRanges());
  await expect.poll(after).toEqual(["page_selection_set:true", "page_selection_set:false"]);

  // Selected text taken off the page (a view closing): WebKit collapses
  // the selection without a selectionchange, and it's still said.
  await page.evaluate(() => {
    const note = document.createElement("p");
    note.id = "selection-probe";
    note.textContent = "Selected, then removed";
    document.querySelector(".reader-scroll")!.append(note);
  });
  await selectIn("#selection-probe");
  await expect.poll(after).toHaveLength(3);
  await page.evaluate(() => document.getElementById("selection-probe")!.remove());
  await expect
    .poll(after)
    .toEqual([
      "page_selection_set:true",
      "page_selection_set:false",
      "page_selection_set:true",
      "page_selection_set:false",
    ]);

  // Text selected inside an email: the page's own selection stays
  // collapsed, and a check then sends nothing.
  await email.evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    const selection = doc.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    if (!selection.toString().trim()) throw new Error("nothing selected in the email");
  });
  expect(await page.evaluate(() => document.getSelection()!.isCollapsed)).toBe(true);
  await checkNow();
  expect(await after()).toHaveLength(4);
});
