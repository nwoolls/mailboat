import { describe, expect, it } from "vitest";
import { cornerTab, motionMs, shrinkOnto } from "./cardMotion";

function parse(t: string) {
  const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\(([\d.]+), ([\d.]+)\)/.exec(t);
  if (!m) throw new Error(t);
  return { x: Number(m[1]), y: Number(m[2]), sx: Number(m[3]), sy: Number(m[4]) };
}

describe("shrinkOnto", () => {
  const tab = { left: 1000, top: 760, width: 224, height: 36 };
  const card = { left: 16, top: 16, width: 448, height: 600 };

  it("draws the card exactly over the tab's box", () => {
    const { x, y, sx, sy } = parse(shrinkOnto(card, tab));
    expect(card.left + x).toBe(tab.left);
    expect(card.top + y).toBe(tab.top);
    expect(card.width * sx).toBe(tab.width);
    expect(card.height * sy).toBe(tab.height);
  });

  it("leaves a card already at the tab where it is", () => {
    expect(parse(shrinkOnto(tab, tab))).toEqual({ x: 0, y: 0, sx: 1, sy: 1 });
  });
});

describe("motionMs", () => {
  const tab = { left: 1000, top: 760, width: 224, height: 36 };
  const size = { width: 448, height: 600 };

  it("takes longer for a longer trip, but not in proportion", () => {
    // The top left corner travels farthest: 1233 and 750 pixels.
    const far = { left: 16, top: 16, ...size };
    const near = { left: 550, top: 160, ...size };
    expect(motionMs(far, tab)).toBe(211);
    expect(motionMs(near, tab)).toBe(164);
  });

  it("never blinks, even right beside the tab", () => {
    expect(motionMs(tab, tab)).toBe(140);
  });
});

describe("cornerTab", () => {
  it("sits at the lower right, where the tabs line up", () => {
    expect(cornerTab({ width: 1200, height: 800 })).toEqual({
      left: 960,
      top: 748,
      width: 224,
      height: 36,
    });
  });
});
