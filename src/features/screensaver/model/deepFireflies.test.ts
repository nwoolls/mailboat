import { describe, expect, it } from "vitest";
import { GLOW_RAMP, glowChar, grassHeight } from "./deepFireflies";
import { FireflyScene } from "./fireflies";
import { seeded, testSetup } from "./scene";

describe("fireflies in the Toybox's styles", () => {
  it("draw a flash in ASCII brightest at its heart, fading out", () => {
    expect(glowChar(1)).toBe("@");
    expect(GLOW_RAMP.indexOf(glowChar(0.3)!)).toBeLessThan(GLOW_RAMP.indexOf("@"));
    // A faint edge: one of the faintest characters.
    expect(GLOW_RAMP.indexOf(glowChar(0.08)!)).toBeLessThanOrEqual(1);
    expect(glowChar(0.02)).toBeNull();
  });

  it("grow grass of uneven height along the bottom, the same each time", () => {
    const heights = Array.from({ length: 200 }, (_, x) => grassHeight(x * 4));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(0.4);
    expect(Math.max(...heights)).toBeLessThanOrEqual(1);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.3);
    expect(grassHeight(123)).toBe(grassHeight(123));
  });

  it("carry on through a resize: the flies stay where they were", () => {
    const scene = new FireflyScene(testSetup(200, 150, seeded(2)));
    for (let i = 0; i < 60 * 3; i++) scene.frame(1 / 60, null);
    const at = scene.flies.map((f) => [f.x, f.y]);
    scene.resize(testSetup(260, 180, seeded(3)));
    expect(scene.flies.map((f) => [f.x, f.y])).toEqual(at);
    expect(scene.size).toEqual({ cols: 260, rows: 180 });
  });

  it("spread out over the area again after gathering into the boat", () => {
    const scene = new FireflyScene(testSetup(600, 400, seeded(6)), 26);
    const spread = () => {
      const n = scene.flies.length;
      const mx = scene.flies.reduce((a, f) => a + f.x, 0) / n;
      const my = scene.flies.reduce((a, f) => a + f.y, 0) / n;
      return Math.sqrt(scene.flies.reduce((a, f) => a + (f.x - mx) ** 2 + (f.y - my) ** 2, 0) / n);
    };
    const before = spread();
    const run = (s: number) => {
      for (let i = 0; i < 60 * s; i++) scene.frame(1 / 60, null);
    };
    for (let s = 0; s < 120 && !scene.gathering; s++) run(1);
    expect(scene.gathering).toBe(true);
    for (let s = 0; s < 120 && scene.gathering; s++) run(1);
    expect(scene.gathering).toBe(false);
    const gathered = spread();
    // Twenty seconds after the boat breaks up, they're spread out as before.
    run(20);
    expect(gathered).toBeLessThan(before * 0.4);
    expect(spread()).toBeGreaterThan(before * 0.75);
  });

  it("form the boat on a big screen too, every time, and the icon nods", () => {
    const scene = new FireflyScene(testSetup(1400, 900, seeded(6)), 26);
    let gathers = 0;
    let nods = 0;
    let was = false;
    for (let i = 0; i < 60 * 100 && gathers < 2; i++) {
      if (scene.frame(1 / 60, null).nod) nods++;
      if (was && !scene.gathering) gathers++;
      was = scene.gathering;
    }
    expect(gathers).toBe(2);
    expect(nods).toBe(2);
  });

  it("spread over all of the area again after it shrinks and grows back", () => {
    const scene = new FireflyScene(testSetup(600, 400, seeded(7)), 26);
    for (let i = 0; i < 60 * 50; i++) scene.frame(1 / 60, null);
    scene.resize(testSetup(200, 150, seeded(8)));
    for (let i = 0; i < 60; i++) scene.frame(1 / 60, null);
    scene.resize(testSetup(600, 400, seeded(9)));
    for (let i = 0; i < 60 * 20; i++) scene.frame(1 / 60, null);
    const outside = scene.flies.filter((f) => f.x > 220 || f.y > 170).length;
    expect(outside).toBeGreaterThan(scene.flies.length / 2);
  });

  it("can be fewer, and flash less often", () => {
    const flashes = (pace: number) => {
      const scene = new FireflyScene(testSetup(200, 150, seeded(4)), 10);
      scene.pace = pace;
      let lit = 0;
      for (let i = 0; i < 60 * 20; i++) {
        scene.frame(1 / 60, null);
        // Rising into a flash: just past the start of its cycle.
        for (const f of scene.flies) if (f.phase < f.rate * pace * (1 / 60)) lit++;
      }
      return { lit, count: scene.flies.length };
    };
    const usual = flashes(1);
    const calm = flashes(0.5);
    expect(usual.count).toBe(10);
    expect(calm.lit).toBeLessThan(usual.lit * 0.7);
  });
});
