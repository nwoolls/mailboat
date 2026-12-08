import { describe, expect, it } from "vitest";
import { toastUndo } from "./toast";

const run = () => {};

describe("toastUndo", () => {
  it("gives the action of an Undo toast", () => {
    const action = { label: "Undo", run, undo: true };
    expect(toastUndo({ id: 1, message: "Conversation archived", action })).toBe(action);
  });

  it("gives nothing for another button, so z and ⌘Z can't press it", () => {
    const toast = { id: 2, message: "Saved", action: { label: "Show in Finder", run } };
    expect(toastUndo(toast)).toBeUndefined();
  });

  it("gives nothing without a toast or a button", () => {
    expect(toastUndo(null)).toBeUndefined();
    expect(toastUndo({ id: 3, message: "Sent" })).toBeUndefined();
  });
});
