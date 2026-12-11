import { describe, expect, it } from "vitest";
import { addPhrase, hasPhrase, styleLength, tidyStyle } from "./writingStyle";

describe("writing style", () => {
  it("is saved on one line", () => {
    expect(tidyStyle("  Friendly and\n\n professional.  ")).toBe("Friendly and professional.");
    expect(tidyStyle(" \n ")).toBe("");
  });

  it("adds a phrase as its own sentence", () => {
    expect(addPhrase("", "Friendly", 300)).toBe("Friendly.");
    expect(addPhrase("Friendly.", "Brief", 300)).toBe("Friendly. Brief.");
    expect(addPhrase("Warm and kind", "Brief", 300)).toBe("Warm and kind. Brief.");
    expect(addPhrase("Keep it short!", "Casual", 300)).toBe("Keep it short! Casual.");
  });

  it("doesn't add a phrase twice", () => {
    expect(hasPhrase("Friendly. brief.", "Brief")).toBe(true);
    expect(hasPhrase("Friendly and brief.", "Brief")).toBe(false);
    expect(addPhrase("Friendly. Brief.", "brief", 300)).toBe("Friendly. Brief.");
  });

  it("doesn't add a phrase that wouldn't fit", () => {
    const full = "x".repeat(294);
    expect(addPhrase(full, "Brief", 300)).toBe(full);
    expect(addPhrase("x".repeat(291), "Brief", 300)).toBe(`${"x".repeat(291)}. Brief.`);
  });

  it("counts characters and whitespace as Rust does", () => {
    expect(styleLength("é😀")).toBe(2);
    expect(styleLength(" a \n b ")).toBe(3);
    // U+FEFF isn't whitespace to Rust, so it counts; U+0085 is, so it goes.
    expect(styleLength(`${"x".repeat(300)}\uFEFF`)).toBe(301);
    expect(tidyStyle("a\u0085b")).toBe("a b");
  });
});
