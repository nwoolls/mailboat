import { describe, expect, it } from "vitest";
import {
  dropLabel,
  embeddedImageBytes,
  imageWidth,
  isInlineImage,
  splitFiles,
} from "./inlineImages";

describe("inline images", () => {
  it("puts images every mail app shows in the body, and attaches the rest", () => {
    expect(isInlineImage("image/PNG")).toBe(true);
    expect(isInlineImage("image/svg+xml")).toBe(false);
    expect(isInlineImage("application/pdf")).toBe(false);
    const files = [{ type: "image/jpeg" }, { type: "application/pdf" }, { type: "image/heic" }];
    expect(splitFiles(files)).toEqual({
      images: [{ type: "image/jpeg" }],
      others: [{ type: "application/pdf" }, { type: "image/heic" }],
    });
  });

  it("says what a drop will do", () => {
    expect(dropLabel(["image/png", "image/gif"])).toBe("Drop to insert");
    expect(dropLabel(["application/pdf"])).toBe("Drop to attach");
    expect(dropLabel(["image/png", "application/pdf"])).toBe("Drop to add");
    expect(dropLabel([])).toBe("Drop to add");
  });

  it("counts each embedded image once", () => {
    const one = `<img src="data:image/png;base64,AQID">`; // 3 bytes
    const two = `<img src="data:image/jpeg;base64,AQ==">`; // 1 byte
    expect(embeddedImageBytes(`<p>${one}${two}${one}</p>`)).toBe(4);
    expect(embeddedImageBytes(`<img src="https://img.x.example/a.png">`)).toBe(0);
  });
});

describe("image sizes", () => {
  it("never makes an image wider than it is", () => {
    expect(imageWidth("small", 2400, 600)).toBe(150);
    expect(imageWidth("fit", 2400, 600)).toBe(600);
    expect(imageWidth("original", 2400, 600)).toBe(2400);
    expect(imageWidth("small", 100, 600)).toBe(100);
    expect(imageWidth("fit", 320, 600)).toBe(320);
  });
});
