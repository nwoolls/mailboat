import { expect, test } from "@playwright/test";

/** Settings → Toybox: each card's switch beside its choices, and pictures for the scenes. */
const open = "/tests/browser/harness.html?mode=toybox";

test("the toy's switch hides its choices, and brings back the toy it had", async ({ page }) => {
  await page.goto(open);
  await page.getByRole("radio", { name: "Sky" }).click();
  const toggle = page.getByRole("switch", { name: "Something to play with" });
  await toggle.click();
  await expect(page.getByRole("radio", { name: "Sky" })).toHaveCount(0);
  // Nothing to choose called "None": the switch is the off.
  await expect(page.getByRole("radio", { name: "None" })).toHaveCount(0);
  await toggle.click();
  await expect(page.getByRole("radio", { name: "Sky" })).toHaveAttribute("aria-checked", "true");
});

test("the screensaver's switch sits on its own card and hides its choices", async ({ page }) => {
  await page.goto(open);
  await expect(page.getByRole("radio", { name: "Flock" })).toBeVisible();
  await page.getByRole("switch", { name: "Screensaver" }).click();
  await expect(page.getByRole("radio", { name: "Flock" })).toHaveCount(0);
  await expect(page.getByRole("radiogroup", { name: "Colors" })).toHaveCount(0);
});

test("the style and every screensaver show a picture of themselves", async ({ page }) => {
  await page.goto(open);
  await expect(page.getByRole("radiogroup", { name: "Style" }).locator("canvas")).toHaveCount(2);
  // Eleven scenes, each its own canvas; Random is a drawing of its own.
  await expect(page.getByRole("radiogroup", { name: "Screensaver" }).locator("canvas")).toHaveCount(
    11,
  );
});

/** The pixels of the canvas in a screensaver's tile, to compare. */
const tilePixels = (page: import("@playwright/test").Page, name: string) =>
  page
    .getByRole("radio", { name })
    .locator("canvas")
    .evaluate((c: HTMLCanvasElement) => c.toDataURL());

/**
 * Waits until a scene's still picture has its frame: it plays out of sight
 * (hidden) until then. A fixed wait isn't enough on a slow machine, where
 * frames come slower than the scene's clock and the picture is still
 * playing when the wait ends. Shown isn't enough either: the canvas is
 * there, not yet hidden, for a moment before it starts playing, which a
 * check on a slow runner can catch (docs/ROADMAP.md → Flaky tests). So it
 * also waits for the picture to stay the same for a while, which it never
 * does while the scene plays.
 */
async function untilStill(page: import("@playwright/test").Page, name: string) {
  const canvas = page.getByRole("radio", { name }).locator("canvas");
  await expect(async () => {
    await expect(canvas).toHaveCSS("visibility", "visible", { timeout: 0 });
    const first = await tilePixels(page, name);
    await page.waitForTimeout(300);
    expect(await tilePixels(page, name)).toBe(first);
    await expect(canvas).toHaveCSS("visibility", "visible", { timeout: 0 });
  }).toPass({ timeout: 30_000 });
}

test("a still picture is never seen moving: it shows only once it has its frame", async ({
  page,
}) => {
  await page.goto(open);
  const style = page.getByRole("radiogroup", { name: "Style" }).locator("canvas").first();
  await expect(style).toHaveCSS("visibility", "hidden");
  // Its scene plays out of sight first, for longer on a slow machine
  // (`untilStill`).
  await expect(style).toHaveCSS("visibility", "visible", { timeout: 20_000 });
});

test("choosing another screensaver stops the last one where it is, without starting over", async ({
  page,
}) => {
  // Counted in paints, not pixels (`countPaints`, below): WebKit can empty
  // a still canvas on a loaded runner (docs/ROADMAP.md → Flaky tests).
  await countPaints(page);
  await page.goto(open);
  await page.getByRole("radio", { name: "Koi pond" }).click();
  const start = await paints(page, "Koi pond");
  await expect.poll(() => paints(page, "Koi pond")).toBeGreaterThan(start + 30);
  await page.getByRole("radio", { name: "Flock" }).click();
  await expect(page.getByRole("radio", { name: "Flock" })).toHaveAttribute("aria-checked", "true");
  const koi = page.getByRole("radio", { name: "Koi pond" }).locator("canvas");
  // A frame in flight may still paint; then it is shown at once, not
  // hidden to play out again (read once: a retrying check would wait the
  // replay out), and over the next many frames (the flock playing on) it
  // paints none.
  const shown = () => koi.evaluate((c) => getComputedStyle(c).visibility);
  await frames(page, 2);
  expect(await shown()).toBe("visible");
  const stopped = await paints(page, "Koi pond");
  await frames(page, 60);
  expect(await paints(page, "Koi pond")).toBe(stopped);
  expect(await shown()).toBe("visible");
});

test("changing the colors recolors every picture, the still ones too", async ({ page }) => {
  await page.goto(open);
  // A still picture (not the chosen scene), once it has stopped.
  await untilStill(page, "Koi pond");
  const before = await tilePixels(page, "Koi pond");
  await page.getByRole("radio", { name: "Forest" }).click();
  await page.waitForTimeout(200);
  expect(await tilePixels(page, "Koi pond")).not.toBe(before);
});

test("a still picture stays as it is when the page is resized, without starting over", async ({
  page,
}) => {
  await page.goto(open);
  await untilStill(page, "Koi pond");
  const before = await tilePixels(page, "Koi pond");
  // Narrower, as a narrower Settings window makes the tiles.
  await page
    .locator("#root > div")
    .first()
    .evaluate((el) => {
      (el as HTMLElement).style.width = "560px";
    });
  await page.waitForTimeout(400);
  const koi = page.getByRole("radio", { name: "Koi pond" }).locator("canvas");
  await expect(koi).toHaveCSS("visibility", "visible");
  expect(await tilePixels(page, "Koi pond")).toBe(before);
});

/**
 * Counts each canvas's paints on the canvas itself, as `data-paints`: a
 * pixel-art scene paints each frame with one `putImageData`, and a scene
 * that has stopped paints no more. Its pixels aren't a safe witness of
 * that: on a loaded CI runner WebKit once emptied every still canvas on the
 * page at once, while the live one drew on (docs/ROADMAP.md → Flaky tests).
 */
const countPaints = (page: import("@playwright/test").Page) =>
  page.addInitScript(() => {
    const put = CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData = function (
      this: CanvasRenderingContext2D,
      ...args: unknown[]
    ) {
      const c = this.canvas;
      c.dataset.paints = String(Number(c.dataset.paints ?? 0) + 1);
      return (put as (...a: unknown[]) => void).apply(this, args);
    } as typeof put;
  });
const paints = async (page: import("@playwright/test").Page, name: string) =>
  Number(
    await page
      .getByRole("radio", { name })
      .locator("canvas")
      .evaluate((c: HTMLCanvasElement) => c.dataset.paints ?? 0),
  );
/** Waits for `n` of the page's frames (capped, so a stalled page fails here). */
const frames = (page: import("@playwright/test").Page, n: number) =>
  page.evaluate(
    (count) =>
      new Promise<void>((done, fail) => {
        const cap = setTimeout(() => fail(new Error(`${count} frames didn't come`)), 20_000);
        let left = count;
        const step = () => {
          if (--left <= 0) {
            clearTimeout(cap);
            done();
          } else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );

test("a scene left before its picture's moment stops at once, not later", async ({ page }) => {
  await countPaints(page);
  await page.goto(open);
  // The sandscape's still waits eight seconds of its clock; leave it well
  // before, by its own count of frames played live.
  await page.getByRole("radio", { name: "Sandscape" }).click();
  const start = await paints(page, "Sandscape");
  await expect.poll(() => paints(page, "Sandscape")).toBeGreaterThan(start + 30);
  await page.getByRole("radio", { name: "Flock" }).click();
  await expect(page.getByRole("radio", { name: "Flock" })).toHaveAttribute("aria-checked", "true");
  // Shown where it stopped, not hidden to play on to its moment out of sight.
  const sand = page.getByRole("radio", { name: "Sandscape" }).locator("canvas");
  await expect(sand).toHaveCSS("visibility", "visible");
  const stopped = await paints(page, "Sandscape");
  // Over the next many frames (the flock playing on), the sand paints none.
  await frames(page, 60);
  expect(await paints(page, "Sandscape")).toBe(stopped);
});

test("with less motion asked for, even the chosen scene's picture holds still", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(open);
  await page.getByRole("radio", { name: "Koi pond" }).click();
  await page.waitForTimeout(3000);
  const before = await tilePixels(page, "Koi pond");
  await page.waitForTimeout(700);
  expect(await tilePixels(page, "Koi pond")).toBe(before);
});

test("repainting a still picture doesn't move it on: new colors and back give the same picture", async ({
  page,
}) => {
  await page.goto(open);
  // The sandscape's still, mid-pour: a step would move its falling grains.
  await untilStill(page, "Sandscape");
  const colors = page.getByRole("radiogroup", { name: "Colors" });
  const first = colors.locator('[aria-checked="true"]');
  const name = (await first.textContent())!.trim();
  const before = await tilePixels(page, "Sandscape");
  await page.getByRole("radio", { name: "Forest" }).click();
  await page.waitForTimeout(150);
  await colors.getByRole("radio", { name, exact: true }).click();
  await page.waitForTimeout(150);
  expect(await tilePixels(page, "Sandscape")).toBe(before);
});

test("the reduce-motion card says whether the system's setting is on, as it changes", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(open);
  const card = page.locator("section", {
    has: page.getByRole("heading", { name: "Reduce motion" }),
  });
  await expect(card).toContainText("When Reduce motion is on");
  await expect(card.getByRole("listitem")).toHaveCount(5);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(card).toContainText("Reduce motion is on in System Settings");
  await expect(card).not.toContainText("When Reduce motion");
});
