import type { Locator, Page } from "@playwright/test";

/**
 * The selection event of the next click in `editor` comes 100 ms late, as on
 * a busy page: past the 20 ms ProseMirror waits after a click before it
 * puts its old cursor back. Counted from the press there, so an event still
 * on its way from an earlier click isn't the one held.
 */
export const lateSelection = (editor: Locator) =>
  editor.evaluate((el) => {
    let waiting = false;
    el.addEventListener("mousedown", () => (waiting = true), { capture: true, once: true });
    // Runs before ProseMirror's own listener (capture, on the window).
    window.addEventListener(
      "selectionchange",
      (event) => {
        if (!waiting || !event.isTrusted || !el.contains(document.activeElement)) return;
        waiting = false;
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
