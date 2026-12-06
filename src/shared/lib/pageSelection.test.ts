import { describe, expect, it } from "vitest";
import { watchPageSelection } from "./pageSelection";

/** A page whose selection the test sets, with its selectionchange listeners. */
function fakePage() {
  let collapsed = true;
  const listeners = new Set<() => void>();
  return {
    doc: {
      getSelection: () => ({ isCollapsed: collapsed }) as Selection,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    } as unknown as Pick<Document, "getSelection" | "addEventListener" | "removeEventListener">,
    select(selected: boolean) {
      collapsed = !selected;
      for (const fn of listeners) fn();
    },
    listening: () => listeners.size,
  };
}

describe("watchPageSelection", () => {
  it("says the selection at the start, then only when it changes", () => {
    const page = fakePage();
    const sent: boolean[] = [];
    watchPageSelection(page.doc, (s) => sent.push(s));
    expect(sent).toEqual([false]);
    page.select(true);
    page.select(true);
    page.select(false);
    page.select(false);
    expect(sent).toEqual([false, true, false]);
  });

  it("stops listening when stopped", () => {
    const page = fakePage();
    const sent: boolean[] = [];
    const stop = watchPageSelection(page.doc, (s) => sent.push(s));
    stop();
    expect(page.listening()).toBe(0);
    page.select(true);
    expect(sent).toEqual([false]);
  });
});
