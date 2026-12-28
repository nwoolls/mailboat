import { describe, expect, it } from "vitest";
import { menuTop } from "./menuPlace";

describe("menuTop", () => {
  it("opens below the point when it fits there", () => {
    expect(menuTop(100, 500, 800)).toBe(100);
    expect(menuTop(292, 500, 800)).toBe(292);
  });

  it("opens above the point when it only fits there", () => {
    expect(menuTop(700, 500, 800)).toBe(200);
    expect(menuTop(508, 500, 800)).toBe(8);
  });

  it("moves up just enough when it fits on neither side", () => {
    expect(menuTop(400, 500, 800)).toBe(292);
    expect(menuTop(293, 500, 800)).toBe(292);
  });

  it("starts at the top when it fills the window", () => {
    expect(menuTop(200, 344, 360)).toBe(8);
  });

  it("stays inside a window that shrank above the point", () => {
    expect(menuTop(900, 300, 600)).toBe(292);
  });
});
