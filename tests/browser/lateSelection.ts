import type { Page } from "@playwright/test";

/**
 * The browser's next selection event comes 100 ms late, as on a busy page:
 * past the 20 ms ProseMirror waits after a click before it puts its old
 * cursor back.
 */
export const lateSelection = (page: Page) =>
  page.evaluate(() => {
    let held = false;
    // Runs before ProseMirror's own listener (capture, on the window).
    window.addEventListener(
      "selectionchange",
      (event) => {
        if (held || !event.isTrusted) return;
        held = true;
        event.stopImmediatePropagation();
        setTimeout(() => {
          document.dispatchEvent(new Event("selectionchange"));
          (window as unknown as { __selectionSent: boolean }).__selectionSent = true;
        }, 100);
      },
      { capture: true },
    );
  });

/** Once the late event has been sent, so ProseMirror has had its say. */
export const selectionSent = (page: Page) =>
  page.waitForFunction(
    () => (window as unknown as { __selectionSent?: boolean }).__selectionSent === true,
  );
