import { describe, expect, it } from "vitest";
import { pagerItems } from "./pager";

// Shown 1-based, as the buttons read, with "…" for a gap.
const shown = (page: number, last: number) =>
  pagerItems(page, last)
    .map((p) => (p === "gap" ? "…" : String(p + 1)))
    .join(" ");

describe("pagerItems", () => {
  it("shows every page when seven or fewer", () => {
    expect(shown(0, 0)).toBe("1");
    expect(shown(2, 6)).toBe("1 2 3 4 5 6 7");
  });

  it("folds the pages away from the current one into gaps", () => {
    expect(shown(0, 19)).toBe("1 2 3 4 5 … 20");
    expect(shown(3, 19)).toBe("1 2 3 4 5 … 20");
    expect(shown(4, 19)).toBe("1 … 4 5 6 … 20");
    expect(shown(9, 19)).toBe("1 … 9 10 11 … 20");
    expect(shown(15, 19)).toBe("1 … 15 16 17 … 20");
    expect(shown(16, 19)).toBe("1 … 16 17 18 19 20");
    expect(shown(19, 19)).toBe("1 … 16 17 18 19 20");
  });

  it("is always seven slots once there are more than seven pages", () => {
    for (let last = 7; last < 30; last++)
      for (let page = 0; page <= last; page++) {
        const items = pagerItems(page, last);
        expect(items).toHaveLength(7);
        expect(items).toContain(page);
      }
  });
});
