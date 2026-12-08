import { describe, expect, it } from "vitest";
import { countImages, imageView, isForwardSubject } from "./editorImages";

const remote = { kind: "remote", url: "https://img.x.example/map.png" } as const;

describe("imageView", () => {
  it("shows a remote image only once Rust has sorted it and the rule allows it", () => {
    const src = "http://img.x.example/map.png";
    expect(imageView(src, "Map", remote, true)).toEqual({
      kind: "show",
      src: "https://img.x.example/map.png",
    });
    expect(imageView(src, "Map", remote, false)).toEqual({ kind: "placeholder", label: "Map" });
    expect(imageView(src, "Map", remote, undefined).kind).toBe("placeholder");
    expect(imageView(src, "Map", undefined, true).kind).toBe("placeholder");
  });

  it("never loads a tracker, a local address or anything else", () => {
    expect(imageView("https://t.x.example/o.gif", null, { kind: "tracker" }, true)).toEqual({
      kind: "none",
    });
    expect(imageView("http://192.168.1.2/c.jpg", null, { kind: "local" }, true)).toEqual({
      kind: "placeholder",
      label: "192.168.1.2",
    });
    expect(imageView("/x.png", null, { kind: "other" }, true)).toEqual({
      kind: "placeholder",
      label: "Image",
    });
  });

  it("shows images carried in the email at once", () => {
    const data = "data:image/png;base64,AAAA";
    expect(imageView(data, null, undefined, undefined)).toEqual({ kind: "show", src: data });
    expect(imageView("cid:a@x.example", null, { kind: "embedded" }, false)).toEqual({
      kind: "show",
      src: "cid:a@x.example",
    });
  });

  it("labels a placeholder by its alt text, or the site, or just Image", () => {
    expect(imageView("https://img.x.example/a.png", "  Trail map ", remote, false)).toEqual({
      kind: "placeholder",
      label: "Trail map",
    });
    expect(imageView("//img.x.example/a.png", "", remote, false)).toEqual({
      kind: "placeholder",
      label: "img.x.example",
    });
  });
});

describe("countImages", () => {
  it("counts remote images hidden and shown, and trackers, leaving out what no rule loads", () => {
    expect(
      countImages([
        { kind: remote, view: { kind: "placeholder", label: "a" } },
        { kind: { kind: "local" }, view: { kind: "placeholder", label: "b" } },
        { kind: remote, view: { kind: "show", src: "x" } },
        { kind: { kind: "tracker" }, view: { kind: "none" } },
        { kind: { kind: "embedded" }, view: { kind: "show", src: "cid:x" } },
        { kind: undefined, view: { kind: "placeholder", label: "c" } },
      ]),
    ).toEqual({ hidden: 1, shown: 1, trackers: 1 });
  });
});

describe("isForwardSubject", () => {
  it("knows a forward by its subject", () => {
    expect(isForwardSubject("Fwd: Plans")).toBe(true);
    expect(isForwardSubject("FW: Plans")).toBe(true);
    expect(isForwardSubject("Re: Plans")).toBe(false);
    expect(isForwardSubject("Fwdx")).toBe(false);
  });
});
