import { expect, test } from "@playwright/test";

/**
 * Spelling is checked as you type in a message's subject and text (and,
 * through the same editors, a template's, a signature and the vacation
 * reply), and nowhere else: not in addresses, search or other fields,
 * where names and codes would all be underlined.
 */
test("only the subject and the message are spell checked", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card");
  const card = page.locator("section.compose-card");
  const spellcheck = (name: string) =>
    card.getByRole("textbox", { name }).evaluate((el) => (el as HTMLElement).spellcheck);

  await expect(card.getByRole("textbox", { name: "Message" })).toBeVisible();
  expect(await spellcheck("Message")).toBe(true);
  expect(await spellcheck("Subject")).toBe(true);
  // Off for the page, which every other field inherits: the harness's
  // page, and the app's own, which this harness doesn't load.
  expect(await page.evaluate(() => document.documentElement.spellcheck)).toBe(false);
  const app = await (await page.request.get("/index.html")).text();
  expect(
    await page.evaluate(
      (html) =>
        new DOMParser()
          .parseFromString(html, "text/html")
          .documentElement.getAttribute("spellcheck"),
      app,
    ),
  ).toBe("false");
});
