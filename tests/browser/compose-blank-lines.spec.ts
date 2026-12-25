import { expect, type Locator, type Page, test } from "@playwright/test";

/**
 * Blank lines are the same in the editor and in the email (#564). A break
 * that ends a paragraph is a line in the editor and none in a mail app, so
 * the HTML is converted each way (`lineBreaks.ts`). These measure how far
 * "Two" is painted below "One", in lines.
 */

/** Lines from "One" to "Two" as painted in `root`: 1 with no blank line between. */
const painted = (root: Locator) =>
  root.evaluate((el) => {
    const top = (word: string) => {
      const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const at = n.nodeValue!.indexOf(word);
        if (at < 0) continue;
        const range = el.ownerDocument.createRange();
        range.setStart(n, at);
        range.setEnd(n, at + word.length);
        return range.getBoundingClientRect().top;
      }
      throw new Error(`"${word}" isn't there`);
    };
    const line = Number.parseFloat(getComputedStyle(el).lineHeight);
    return Math.round((top("Two") - top("One")) / line);
  });

/** The same in a page of its own, as a mail app paints the HTML. */
async function paintedAsMail(page: Page, html: string): Promise<number> {
  const mail = await page.context().newPage();
  await mail.setContent(`<body style="font:16px/20px Arial">${html}</body>`);
  const lines = await painted(mail.locator("body"));
  await mail.close();
  return lines;
}

/** The body last saved, once it holds `text`. */
async function saved(page: Page, text: string): Promise<string> {
  const html = () =>
    page.evaluate(() => (window as unknown as { __savedHtml?: string | null }).__savedHtml ?? "");
  await expect.poll(html, { timeout: 10_000 }).toContain(text);
  return html();
}

test("Shift+Enter, then Enter, leaves the blank line the editor shows", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const editor = page
    .getByRole("form", { name: "New message" })
    .getByRole("textbox", { name: "Message" });
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("One");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Two");
  expect(await painted(editor)).toBe(2);
  expect(await paintedAsMail(page, await saved(page, "Two"))).toBe(2);
});

for (const [name, html, lines] of [
  ["a break that ends a paragraph", "<div>One<br></div><div>Two</div>", 1],
  ["Gmail's blank line", "<div>One</div><div><br></div><div>Two</div>", 2],
  ["two breaks that end a paragraph", "<div>One<br><br></div><div>Two</div>", 2],
  ["a break between blocks", "<div>One</div><br><div>Two</div>", 2],
  ["two breaks between blocks", "<div>One</div><br><br><div>Two</div>", 3],
  ["three breaks between blocks", "<div>One</div><br><br><br><div>Two</div>", 4],
  [
    "a centered blank line",
    '<div>One</div><p style="margin:0;text-align:center"><br></p><div>Two</div>',
    2,
  ],
] as const)
  test(`a reopened draft shows and saves the lines the email has: ${name}`, async ({ page }) => {
    await page.goto("/tests/browser/harness.html?mode=shell&rows=1");
    await expect(page.getByRole("option").filter({ hasText: "Lisbon in May?" })).toBeVisible();
    await page.evaluate((draft) => {
      const w = window as unknown as {
        __draftHtml: string;
        __resumeDraft: (id: number) => Promise<unknown>;
      };
      w.__draftHtml = draft;
      return w.__resumeDraft(500);
    }, html);
    const editor = page.getByRole("textbox", { name: "Message" });
    await expect(editor).toContainText("Two");
    expect(await paintedAsMail(page, html)).toBe(lines);
    expect(await painted(editor)).toBe(lines);

    await editor.getByText("Two").click();
    await expect(editor).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" more");
    expect(await paintedAsMail(page, await saved(page, "Two more"))).toBe(lines);
  });
