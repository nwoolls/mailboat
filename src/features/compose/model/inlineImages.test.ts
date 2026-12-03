import { describe, expect, it } from "vitest";
import {
  dropLabel,
  embeddedImageBytes,
  imageWidth,
  isInlineDataImage,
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
    // A type not known until the drop is unknown, not "attach".
    expect(dropLabel([""])).toBe("Drop to add");
  });

  it("counts each embedded image once", () => {
    const one = `<img src="data:image/png;base64,AQID">`; // 3 bytes
    const two = `<img src="data:image/jpeg;base64,AQ==">`; // 1 byte
    expect(embeddedImageBytes(`<p>${one}${two}${one}</p>`)).toBe(4);
    expect(embeddedImageBytes(`<img src="https://img.x.example/a.png">`)).toBe(0);
  });

  it("counts the same images Rust sends", () => {
    // Any case, single quotes, base64 over lines.
    expect(embeddedImageBytes(`<img src='DATA:image/PNG;BASE64,AQ\n ID'>`)).toBe(3);
    // A type Rust leaves out, or a data: image not in base64, counts nothing.
    expect(embeddedImageBytes(`<img src="data:image/svg+xml;base64,AQID">`)).toBe(0);
    expect(embeddedImageBytes(`<img src="data:image/png,abc">`)).toBe(0);
    // Character references read as Rust reads them.
    expect(embeddedImageBytes(`<img src="data&#58;image/png;base64,AQ&#61;&#61;">`)).toBe(1);
    // The same bytes under two types are two parts, as in Rust.
    expect(
      embeddedImageBytes(
        `<img src="data:image/png;base64,AQID"><img src="data:image/gif;base64,AQID">`,
      ),
    ).toBe(6);
    expect(isInlineDataImage(" data:image/webp;base64,AA")).toBe(true);
    expect(isInlineDataImage("data:image/svg+xml;base64,AA")).toBe(false);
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
