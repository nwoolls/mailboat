import { webkit } from "@playwright/test";

/**
 * Opens and closes a page before the first test. On a new CI runner the
 * first page can take half a minute to open, which used up the first tests'
 * time (docs/ROADMAP.md → Flaky tests). Nothing limits it here, and the next
 * pages open at once.
 */
export default async function warmUp() {
  const start = Date.now();
  const browser = await webkit.launch();
  const page = await browser.newPage();
  await page.setContent("<p>Ready</p>");
  await browser.close();
  console.log(`The first page opened after ${((Date.now() - start) / 1000).toFixed(1)} s`);
}
