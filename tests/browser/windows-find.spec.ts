import { expect, test } from "@playwright/test";

/**
 * Find in this conversation, as `find.spec.ts` checks it in WebKit: here
 * with Windows' key, in its web view's engine.
 */
test("Ctrl+F finds text and brings the match into view", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    });
  });
  await page.setViewportSize({ width: 1200, height: 700 });
  await page.goto("/tests/browser/harness.html?mode=shell&rows=1&conversation=all&find=1");
  await page.evaluate(() => (document.documentElement.dataset.platform = "windows"));
  await page.getByRole("option").first().click();
  await expect(page.locator(".reader-scroll iframe")).toHaveCount(2);
  await page.keyboard.press("Control+f");
  const bar = page.getByRole("search", { name: "Find in this conversation" });
  await expect(bar.getByRole("textbox")).toBeFocused();
  await page.keyboard.insertText("deposit");
  await expect(bar.getByRole("status")).toHaveText("3 of 6");
  await page.keyboard.press("Control+g");
  await page.keyboard.press("Control+g");
  await expect(bar.getByRole("status")).toHaveText("5 of 6");
  // The one far down the last email, in a part folded away.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const frame = [...document.querySelectorAll<HTMLIFrameElement>(".reader-scroll iframe")].at(
          -1,
        )!;
        const view = frame.contentWindow as Window & typeof globalThis;
        const range = [...(view.CSS.highlights.get("found-current") ?? [])][0] as Range | undefined;
        const reader = document.querySelector(".reader-scroll")!.getBoundingClientRect();
        const box = range?.getBoundingClientRect();
        if (!box || box.height === 0) return "hidden";
        const top = frame.getBoundingClientRect().top + box.top;
        return top > reader.top && top + box.height < reader.bottom ? "shown" : "out of view";
      }),
    )
    .toBe("shown");
});
