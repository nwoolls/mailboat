import { describe, expect, it } from "vitest";
import { LOG_PAGE_SIZE, lastLogPage, logPageRange } from "./logPages";

describe("log pages", () => {
  it("holds ten requests a page", () => {
    expect(LOG_PAGE_SIZE).toBe(10);
    expect(lastLogPage(0)).toBe(0);
    expect(lastLogPage(10)).toBe(0);
    expect(lastLogPage(11)).toBe(1);
    expect(lastLogPage(34)).toBe(3);
  });

  it("says which requests a page shows", () => {
    expect(logPageRange(0, 10, 34)).toBe("1–10 of 34");
    expect(logPageRange(3, 4, 34)).toBe("31–34 of 34");
  });
});
