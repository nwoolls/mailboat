import { afterEach, describe, expect, it } from "vitest";
import {
  MIN_PREVIEW_SIDE,
  emailImageHref,
  imageById,
  linkPreviewableImages,
  previewable,
} from "./imagePreview";

const BIG = MIN_PREVIEW_SIDE;
const LINK = "email-link://localhost/open?u=https%3A%2F%2Fx.example";

/** An email (the test's own page) whose images all show at `size` pixels each way. */
function email(body: string, size = 200): Document {
  document.body.innerHTML = body;
  for (const shown of Array.from(document.querySelectorAll("img"))) {
    Object.defineProperty(shown, "offsetWidth", { configurable: true, get: () => size });
    Object.defineProperty(shown, "offsetHeight", { configurable: true, get: () => size });
  }
  return document;
}

function img(doc: Document, n = 0): HTMLImageElement {
  return doc.querySelectorAll("img")[n]!;
}

/** The image number in the link around an image. */
function idOf(link: Element): number {
  return Number(new URL(link.getAttribute("href")!).searchParams.get("i"));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("previewable", () => {
  it("takes a large image, inline or from the web", () => {
    const doc = email(`<img src="https://x.example/a.png"><img src="data:image/png;base64,AA">`);
    expect(previewable(img(doc), BIG, BIG)).toBe(true);
    expect(previewable(img(doc, 1), BIG, BIG)).toBe(true);
  });
  it("leaves icons, spacers and narrow strips alone", () => {
    const doc = email(`<img src="https://x.example/a.png">`);
    expect(previewable(img(doc), BIG - 1, 400)).toBe(false);
    expect(previewable(img(doc), 400, BIG - 1)).toBe(false);
  });
  it("leaves blocked images, linked images, image maps and <picture> alone", () => {
    const doc = email(
      `<img alt="blocked">` +
        `<a href="${LINK}"><span><img src="https://x.example/a.png"></span></a>` +
        `<img src="https://x.example/b.png" usemap="#m">` +
        `<picture><img src="https://x.example/c.png"></picture>` +
        `<img src="cid:part1">`,
    );
    for (const i of Array.from(doc.querySelectorAll("img")))
      expect(previewable(i, 400, 400)).toBe(false);
  });
});

describe("emailImageHref", () => {
  it("uses the address each system's web view gives the app", () => {
    expect(emailImageHref(7, "mac")).toBe("email-link://localhost/image?i=7");
    expect(emailImageHref(7, "windows")).toBe("http://email-link.localhost/image?i=7");
  });
});

describe("linkPreviewableImages", () => {
  it("wraps a large image in a link that takes no room, once", () => {
    const doc = email(`<p><img src="https://x.example/a.png" style="width:300px"></p>`);
    linkPreviewableImages(doc, "mac");
    linkPreviewableImages(doc, "mac");
    const link = doc.querySelector("p > a") as HTMLElement;
    expect(doc.querySelectorAll("a")).toHaveLength(1);
    expect(link.firstElementChild).toBe(img(doc));
    expect(link.style.display).toBe("contents");
    expect(img(doc).style.cursor).toBe("zoom-in");
    expect(img(doc).style.width).toBe("300px");
    expect(imageById(idOf(link))).toBe(img(doc));
  });
  it("leaves small and linked images as they are", () => {
    const small = email(`<img src="https://x.example/a.png">`, BIG - 1);
    linkPreviewableImages(small, "mac");
    expect(small.querySelector("a")).toBeNull();
    const linked = email(`<a href="${LINK}"><img src="https://x.example/a.png"></a>`);
    linkPreviewableImages(linked, "mac");
    expect(linked.querySelectorAll("a")).toHaveLength(1);
  });
  it("leaves an image as it was when the email's style sheet would change it", () => {
    const doc = email(
      `<style>td > img { border: 3px solid blue }</style>` +
        `<table><tr><td><img src="https://x.example/a.png"></td></tr></table>`,
    );
    linkPreviewableImages(doc, "mac");
    expect(doc.querySelector("a")).toBeNull();
    expect(img(doc).parentElement!.localName).toBe("td");
    expect(img(doc).style.cursor).toBe("");
  });
  it("forgets an image once its email is gone", () => {
    const doc = email(`<img src="https://x.example/a.png">`);
    linkPreviewableImages(doc, "mac");
    const id = idOf(doc.querySelector("a")!);
    document.body.replaceChildren();
    expect(imageById(id)).toBeNull();
  });
});
