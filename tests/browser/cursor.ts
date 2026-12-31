import type { Page } from "@playwright/test";

type Seen = { __cursorSeen?: number };

/**
 * Moves the cursor back over `text`, a key at a time, in the editor that has
 * the focus, and waits until the editor has been told where it ended up. The
 * browser moves the cursor at once, but ProseMirror learns of it from the
 * `selectionchange` event, which can come after the next key. A test that
 * then opened the template picker put the template a letter off
 * (docs/ROADMAP.md → Flaky tests).
 */
export async function cursorBackOver(page: Page, text: string) {
  const from = await page.evaluate(() => {
    document.addEventListener("selectionchange", () => {
      const at = document.getSelection()?.anchorOffset;
      // After every other listener of this event, ProseMirror's among them.
      setTimeout(() => ((window as unknown as Seen).__cursorSeen = at));
    });
    return document.getSelection()!.anchorOffset;
  });
  for (let i = 0; i < text.length; i++) await page.keyboard.press("ArrowLeft");
  await page.waitForFunction(
    (to) => (window as unknown as Seen).__cursorSeen === to,
    from - text.length,
  );
}
