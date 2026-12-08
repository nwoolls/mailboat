import { describe, expect, it } from "vitest";
import { radioStep, radioTabStop } from "./radioGroup";

describe("radioStep", () => {
  it("moves forward with → and ↓, back with ← and ↑, wrapping around", () => {
    expect(radioStep("ArrowRight", 0, 3)).toBe(1);
    expect(radioStep("ArrowDown", 2, 3)).toBe(0);
    expect(radioStep("ArrowLeft", 0, 3)).toBe(2);
    expect(radioStep("ArrowUp", 2, 3)).toBe(1);
  });

  it("starts at the first going forward and the last going back", () => {
    expect(radioStep("ArrowRight", -1, 3)).toBe(0);
    expect(radioStep("ArrowLeft", -1, 3)).toBe(2);
  });

  it("ignores other keys, and a group with no choices", () => {
    expect(radioStep("Home", 1, 3)).toBeUndefined();
    expect(radioStep("Enter", 1, 3)).toBeUndefined();
    expect(radioStep("ArrowRight", -1, 0)).toBeUndefined();
  });
});

describe("radioTabStop", () => {
  it("is the chosen choice, or the first when none is", () => {
    expect(radioTabStop(null, 1, 3)).toBe(1);
    expect(radioTabStop(null, -1, 3)).toBe(0);
  });

  it("follows the focus while the group has it", () => {
    expect(radioTabStop(2, 1, 3)).toBe(2);
  });

  it("falls back to the chosen choice when the moved-to one is gone", () => {
    expect(radioTabStop(4, 1, 3)).toBe(1);
  });
});
