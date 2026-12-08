import { describe, expect, it } from "vitest";
import { watchPageSelection } from "./pageSelection";

/**
 * A page whose selection the test sets, with its selectionchange listeners
 * and a stand-in for MutationObserver that the test fires as a removal.
 */
function fakePage() {
  let collapsed = true;
  const listeners = new Set<() => void>();
  const observers = new Set<() => void>();
  class Observer {
    constructor(private readonly fn: () => void) {}
    observe() {
      observers.add(this.fn);
    }
    disconnect() {
      observers.delete(this.fn);
    }
  }
  return {
    doc: {
      getSelection: () => ({ isCollapsed: collapsed }) as Selection,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
      documentElement: {} as HTMLElement,
    } as unknown as Parameters<typeof watchPageSelection>[0],
    Observer: Observer as unknown as typeof MutationObserver,
    select(selected: boolean) {
      collapsed = !selected;
      for (const fn of listeners) fn();
    },
    /** The selected text is removed: collapsed, with no selectionchange. */
    removeSelected() {
      collapsed = true;
      for (const fn of observers) fn();
    },
    listening: () => listeners.size,
    observing: () => observers.size,
  };
}

describe("watchPageSelection", () => {
  it("says the selection at the start, then only when it changes", () => {
    const page = fakePage();
    const sent: boolean[] = [];
    watchPageSelection(page.doc, (s) => sent.push(s), page.Observer);
    expect(sent).toEqual([false]);
    page.select(true);
    page.select(true);
    page.select(false);
    page.select(false);
    expect(sent).toEqual([false, true, false]);
  });

  it("says so when the selected text is removed without a selectionchange", () => {
    const page = fakePage();
    const sent: boolean[] = [];
    watchPageSelection(page.doc, (s) => sent.push(s), page.Observer);
    expect(page.observing()).toBe(0);
    page.select(true);
    expect(page.observing()).toBe(1);
    page.removeSelected();
    expect(sent).toEqual([false, true, false]);
    expect(page.observing()).toBe(0);
  });

  it("stops listening when stopped", () => {
    const page = fakePage();
    const sent: boolean[] = [];
    const stop = watchPageSelection(page.doc, (s) => sent.push(s), page.Observer);
    page.select(true);
    stop();
    expect(page.listening()).toBe(0);
    expect(page.observing()).toBe(0);
    page.select(false);
    expect(sent).toEqual([false, true]);
  });
});
