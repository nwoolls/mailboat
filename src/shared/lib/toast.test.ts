import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ToastData } from "../ui/Toasts";
import {
  arrange,
  dismissToast,
  newestUndo,
  runToast,
  showToast as show,
  toastUp,
  useToasts,
} from "./toast";

const run = () => {};
const undo = { label: "Undo", run, undo: true };
const up = () => {
  const { result, unmount } = renderHook(() => useToasts());
  const messages = result.current.map((t) => t.message);
  unmount();
  return messages;
};

afterEach(() => {
  const { result, unmount } = renderHook(() => useToasts());
  const ids = result.current.map((t) => t.id);
  unmount();
  ids.forEach(dismissToast);
});

describe("showToast", () => {
  it("keeps every toast with an Undo, oldest first", () => {
    show({ message: "Archived", action: undo });
    show({ message: "Starred", action: undo });
    expect(up()).toEqual(["Archived", "Starred"]);
  });

  it("lets a plain line take the place of the last one, not of an Undo", () => {
    show({ message: "Archived", action: undo });
    show({ message: "Copied" });
    show({ message: "Saved", action: { label: "Show in Finder", run } });
    expect(up()).toEqual(["Archived", "Saved"]);
  });

  it("keeps a timed toast that has no Undo left", () => {
    show({ message: "Sending…", timed: true });
    show({ message: "Copied" });
    expect(up()).toEqual(["Sending…", "Copied"]);
  });

  it("follows up in the same place, or as a new toast once that has gone", () => {
    const sending = show({ message: "Sending…", timed: true, action: undo });
    show({ message: "Archived", action: undo });
    expect(show({ message: "Message sent" }, sending)).toBe(sending);
    expect(up()).toEqual(["Message sent", "Archived"]);
    dismissToast(sending);
    expect(toastUp(sending)).toBe(false);
    expect(show({ message: "Late" }, sending)).not.toBe(sending);
    expect(up()).toEqual(["Archived", "Late"]);
  });

  it("drops the oldest past eight, but never a timed one", () => {
    show({ message: "Sending…", timed: true, action: undo });
    for (let i = 1; i <= 9; i++) show({ message: `${i}`, action: undo });
    expect(up()).toEqual(["Sending…", "3", "4", "5", "6", "7", "8", "9"]);
  });
});

describe("newestUndo", () => {
  it("gives the newest Undo, and the one before once that has run", () => {
    const first = vi.fn();
    const second = vi.fn();
    show({ message: "Archived", action: { ...undo, run: first } });
    show({ message: "Starred", action: { ...undo, run: second } });
    show({ message: "Copied" });
    runToast(newestUndo()!);
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
    runToast(newestUndo()!);
    expect(first).toHaveBeenCalledOnce();
    expect(newestUndo()).toBeUndefined();
  });

  it("gives nothing for another button, so z and ⌘Z can't press it", () => {
    show({ message: "Saved", action: { label: "Show in Finder", run } });
    expect(newestUndo()).toBeUndefined();
  });

  it("keeps what an action says as it runs", () => {
    const id = show({
      message: "Archived",
      action: { ...undo, run: () => void show({ message: "Moved to Inbox" }) },
    });
    runToast(newestUndo()!);
    expect(toastUp(id)).toBe(false);
    expect(up()).toEqual(["Moved to Inbox"]);
  });
});

describe("arrange", () => {
  const toast = (id: number, timed = false, turn = id): ToastData => ({
    id,
    message: `${id}`,
    timed,
    turn,
    since: 0,
    action: undo,
  });
  const ids = (all: ToastData[]) => {
    const { front, back } = arrange(all);
    return [front.map((t) => t.id), back.map((t) => t.id)];
  };

  it("shows the newest three and tucks the rest away", () => {
    expect(ids([1, 2, 3].map((id) => toast(id)))).toEqual([[1, 2, 3], []]);
    expect(ids([1, 2, 3, 4, 5].map((id) => toast(id)))).toEqual([
      [3, 4, 5],
      [1, 2],
    ]);
  });

  it("keeps timed ones in view beside the newest", () => {
    expect(ids([toast(1, true), toast(2), toast(3), toast(4)])).toEqual([[1, 3, 4], [2]]);
    expect(ids([1, 2, 3].map((id) => toast(id, true)).concat(toast(4)))).toEqual([[2, 3, 4], [1]]);
    expect(ids([1, 2, 3, 4].map((id) => toast(id, true)))).toEqual([[2, 3, 4], [1]]);
  });

  it("prefers one that can still be undone to one that's on its way", () => {
    const going = { ...toast(2, true), action: undefined };
    expect(ids([toast(1, true), going, toast(3, true), toast(4)])).toEqual([[1, 3, 4], [2]]);
  });

  it("shows a follow-up in an old toast's place", () => {
    expect(ids([toast(1, false, 5), toast(2), toast(3), toast(4)])).toEqual([[1, 3, 4], [2]]);
  });
});
