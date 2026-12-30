import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IS_MAC } from "../lib/platform";
import { dismissToast, showToast, TOAST_MS } from "../lib/toast";
import { Toasts } from "./Toasts";

const run = () => {};
const undo = { label: "Undo", run, undo: true };
const show = (...args: Parameters<typeof showToast>) => {
  let id = 0;
  act(() => void (id = showToast(...args)));
  return id;
};
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

/** The page has told of what changed in it. */
const settle = () => act(async () => {});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  pass(60_000);
  cleanup();
  vi.useRealTimers();
});

describe("Toasts", () => {
  it("shows the undo key in a key cap inside the newest Undo button only", () => {
    render(<Toasts />);
    show({ message: "Conversation starred", action: undo });
    show({ message: "Conversation archived", action: undo });
    show({ message: "Copied" });
    const older = screen.getAllByRole("button", { name: "Undo" })[0]!;
    const newest = screen.getAllByRole("button", { name: "Undo" })[1]!;
    expect(older.querySelector("kbd")).toBeNull();
    expect(older.hasAttribute("aria-keyshortcuts")).toBe(false);
    const key = newest.querySelector("kbd");
    expect(key?.getAttribute("aria-hidden")).toBe("true");
    // The key shown and the one announced are the same, on either system.
    expect([key?.textContent, newest.getAttribute("aria-keyshortcuts")]).toEqual(
      IS_MAC ? ["⌘Z", "Meta+Z"] : ["Ctrl+Z", "Control+Z"],
    );
  });

  it("shows no key for a button that isn't an Undo", () => {
    render(<Toasts />);
    show({ message: "Saved", action: { label: "Show in Finder", run } });
    const button = screen.getByRole("button", { name: "Show in Finder" });
    expect(button.querySelector("kbd")).toBeNull();
    expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("takes each away after its own time", () => {
    render(<Toasts />);
    show({ message: "First", action: undo });
    pass(TOAST_MS - 1000);
    show({ message: "Second", action: undo });
    pass(1000);
    expect(screen.queryByText("First")).toBeNull();
    expect(screen.queryByText("Second")).not.toBeNull();
    pass(TOAST_MS - 1000);
    expect(screen.queryByText("Second")).toBeNull();
  });

  it("starts the time again for one that says something else in place", () => {
    render(<Toasts />);
    const id = show({ message: "Sending…", timed: true, action: undo });
    pass(TOAST_MS - 1);
    show({ message: "Message sent" }, id);
    pass(TOAST_MS - 1);
    expect(screen.queryByText("Message sent")).not.toBeNull();
    pass(1);
    expect(screen.queryByText("Message sent")).toBeNull();
  });

  it("waits under the pointer, except one whose Undo runs out", () => {
    render(<Toasts />);
    show({ message: "Sending…", timed: true, action: undo });
    show({ message: "Archived", action: undo });
    pass(2000);
    fireEvent.mouseOver(screen.getByText("Archived"));
    pass(TOAST_MS);
    expect(screen.queryByText("Sending…")).toBeNull();
    pass(60_000);
    expect(screen.queryByText("Archived")).not.toBeNull();
    // The pointer elsewhere: what was left of its time runs on.
    fireEvent.mouseOver(document.body);
    pass(TOAST_MS - 2000 - 1);
    expect(screen.queryByText("Archived")).not.toBeNull();
    pass(1);
    expect(screen.queryByText("Archived")).toBeNull();
  });

  it("goes on after a button is pressed under the pointer or by keyboard", async () => {
    render(<Toasts />);
    show({ message: "First", action: undo });
    show({ message: "Second", action: undo });
    const button = screen.getAllByRole("button", { name: "Undo" })[1]!;
    fireEvent.mouseOver(button);
    act(() => button.focus());
    fireEvent.click(button);
    await settle();
    expect(screen.queryByText("Second")).toBeNull();
    pass(TOAST_MS);
    expect(screen.queryByText("First")).toBeNull();
  });

  it("goes on when one is undone by key under a pointer that stays still", async () => {
    render(<Toasts />);
    show({ message: "First", action: undo });
    const second = show({ message: "Second", action: undo });
    fireEvent.mouseOver(screen.getByText("Second"));
    act(() => dismissToast(second));
    await settle();
    pass(TOAST_MS);
    expect(screen.queryByText("First")).toBeNull();
  });

  it("goes on when the button the keyboard is on goes by itself, and gives focus back", async () => {
    render(
      <>
        <button type="button">Before</button>
        <Toasts />
      </>,
    );
    act(() => screen.getByText("Before").focus());
    const id = show({ message: "Sending…", timed: true, action: undo });
    show({ message: "Archived", action: undo });
    act(() => screen.getAllByRole("button", { name: "Undo" })[0]!.focus());
    pass(TOAST_MS - 1000);
    show({ message: "Sending…", timed: true }, id);
    await settle();
    expect(document.activeElement).toBe(screen.getByText("Before"));
    pass(TOAST_MS);
    expect(screen.queryByText("Archived")).toBeNull();
  });

  it("counts a toast's time from when it was asked for, not drawn", () => {
    showToast({ message: "Sending…", timed: true, action: undo });
    vi.advanceTimersByTime(1000);
    render(<Toasts />);
    pass(TOAST_MS - 1000);
    expect(screen.queryByText("Sending…")).toBeNull();
  });
});
