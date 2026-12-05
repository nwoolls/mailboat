import { expect, test } from "@playwright/test";
import { advance, driveTime, holdTime } from "./time";

/**
 * Minimizing the card made it vanish at once, and from the top left the
 * eye couldn't tell where it went (owner report, 2026-12-01). It now
 * shrinks into its tab at the lower right, and grows back out of it.
 */

type Rect = { left: number; top: number; width: number; height: number };

/**
 * Samples a rect on each frame while the test's clock moves on by `ms`
 * after `start` is clicked. The clock is driven (`driveTime`), so the
 * motion is sampled on the same frames however busy the machine is: on
 * real time, a slowed page drew too few frames in the window
 * (docs/ROADMAP.md → Flaky tests).
 */
async function track(
  page: import("@playwright/test").Page,
  selector: string,
  start: string,
  ms: number,
): Promise<(Rect | null)[]> {
  await page.evaluate(
    ([sel, button]) => {
      const seen: (Rect | null)[] = [];
      const w = window as unknown as { __track?: (Rect | null)[] };
      w.__track = seen;
      document.querySelector<HTMLElement>(button)!.click();
      const tick = () => {
        if (w.__track !== seen) return;
        const r = document.querySelector(sel)?.getBoundingClientRect();
        seen.push(r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [selector, start] as const,
  );
  await advance(page, ms);
  return page.evaluate(() => {
    const w = window as unknown as { __track?: (Rect | null)[] };
    const seen = w.__track ?? [];
    delete w.__track;
    return seen;
  });
}

test("the card shrinks into its tab and grows back out of it", async ({ page }) => {
  await driveTime(page);
  await page.goto("/tests/browser/harness.html?mode=card&spot=top-left");
  const card = page.locator("section.compose-card");
  await expect(card).toBeVisible();
  // Past the card's own opening, then time moves only with `track`.
  await holdTime(page);
  const full = (await card.boundingBox())!;

  // Minimized: a still copy travels toward the tab, getting smaller.
  const out = await track(
    page,
    "[data-compose-ghost]",
    'section.compose-card button[aria-label="Minimize"]',
    500,
  );
  const ghost = out.filter((r): r is Rect => r !== null);
  expect(ghost.length).toBeGreaterThan(3);
  const last = ghost.at(-1)!;
  expect(last.width).toBeLessThan(full.width * 0.7);
  expect(last.left).toBeGreaterThan(full.x + 100);
  expect(last.top).toBeGreaterThan(full.y + 100);
  // Width and height shrink together, not the width first: the card's
  // proportions move toward the tab's every frame (owner, 2026-12-01).
  const ratios = ghost.map((r) => r.width / r.height);
  for (let i = 1; i < ratios.length; i++) {
    expect(ratios[i]!, `frame ${i}`).toBeGreaterThanOrEqual(ratios[i - 1]! - 0.01);
  }
  expect(ratios.at(-1)!).toBeGreaterThan(ratios[0]! * 2);
  // Gone once it lands, leaving the tab, which it was headed for. (The
  // copy goes on the animation's finish event, which the browser sends on
  // a frame of its own, so it's waited for rather than read from the last
  // sample.)
  await expect(page.locator("[data-compose-ghost]")).toHaveCount(0);
  await expect(card).toHaveCount(0);
  const tab = page.locator("[data-compose-tab]");
  await expect(tab).toBeVisible();
  const at = (await tab.boundingBox())!;
  const centre = (r: Rect): [number, number] => [r.left + r.width / 2, r.top + r.height / 2];
  const [lx, ly] = centre(last);
  const [fx, fy] = centre({ left: full.x, top: full.y, width: full.width, height: full.height });
  const [tx, ty] = centre({ left: at.x, top: at.y, width: at.width, height: at.height });
  // In its last frames, far closer to the tab than to where it started.
  expect(Math.hypot(tx - lx, ty - ly)).toBeLessThan(Math.hypot(tx - fx, ty - fy) * 0.25);

  // Restored: the card starts small at the tab and ends where it was.
  const back = await track(page, "section.compose-card", "[data-compose-tab] button", 500);
  const grown = back.filter((r): r is Rect => r !== null);
  expect(grown[0]!.width).toBeLessThan(full.width * 0.7);
  expect(grown[0]!.left).toBeGreaterThan(full.x + 100);
  expect(grown.at(-1)).toEqual({
    left: full.x,
    top: full.y,
    width: full.width,
    height: full.height,
  });
});

test("the moving copy is hidden from screen readers and loads no frame again", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&spot=top-left");
  await expect(page.locator("section.compose-card")).toBeVisible();
  const copy = await page.evaluate(() => {
    // A frame, as a signature or a quoted email is shown in the app (not
    // in this harness): copying it would load it again.
    const frame = document.createElement("iframe");
    frame.srcdoc = "<p>Quoted text</p>";
    frame.style.height = "40px";
    document.querySelector("section.compose-card")!.append(frame);
    document
      .querySelector<HTMLElement>('section.compose-card button[aria-label="Minimize"]')!
      .click();
    const ghost = document.querySelector<HTMLElement>("[data-compose-ghost]")!;
    return {
      hidden: ghost.getAttribute("aria-hidden"),
      inert: ghost.inert,
      ids: ghost.querySelectorAll("[id]").length,
      frames: ghost.querySelectorAll("iframe").length,
    };
  });
  expect(copy).toEqual({ hidden: "true", inert: true, ids: 0, frames: 0 });
});

test("restoring before the copy lands removes the copy", async ({ page }) => {
  await page.goto("/tests/browser/harness.html?mode=card&spot=top-left");
  const card = page.locator("section.compose-card");
  await expect(card).toBeVisible();
  await page.waitForTimeout(400);
  const left = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        document
          .querySelector<HTMLElement>('section.compose-card button[aria-label="Minimize"]')!
          .click();
        // Two frames in: the copy is on its way.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>("[data-compose-tab] button")!.click();
            requestAnimationFrame(() =>
              resolve(document.querySelectorAll("[data-compose-ghost]").length),
            );
          }),
        );
      }),
  );
  expect(left).toBe(0);
  await expect(card).toBeVisible();
});

test("with reduced motion, the card goes and comes back without moving", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await driveTime(page);
  await page.goto("/tests/browser/harness.html?mode=card&spot=top-left");
  const card = page.locator("section.compose-card");
  await expect(card).toBeVisible();
  await holdTime(page);
  const full = (await card.boundingBox())!;
  const out = await track(
    page,
    "[data-compose-ghost]",
    'section.compose-card button[aria-label="Minimize"]',
    200,
  );
  expect(out.every((r) => r === null)).toBe(true);
  await expect(card).toHaveCount(0);
  await expect(page.locator("[data-compose-tab]")).toBeVisible();
  const back = await track(page, "section.compose-card", "[data-compose-tab] button", 200);
  // Where it rests from its first frame.
  expect(back[0]).toEqual({
    left: full.x,
    top: full.y,
    width: full.width,
    height: full.height,
  });
  await context.close();
});
