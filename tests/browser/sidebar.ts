import { expect, type Page } from "@playwright/test";

/** Sidebar folds (`Fold`, a grid whose rows transition) still opening or closing. */
export const foldsMoving = (page: Page) =>
  page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(
          (a) =>
            a.playState === "running" &&
            (a.effect as KeyframeEffect | null)?.target instanceof Element &&
            ((a.effect as KeyframeEffect).target as Element).matches("nav .grid"),
        ).length,
  );

/**
 * Opens one of the views under More (All Mail, Spam, Trash…). The views
 * slide in as the fold opens, so a click before it stops can land where the
 * view was a moment earlier and miss it (docs/ROADMAP.md → Flaky tests).
 */
export async function openMoreView(page: Page, name: string) {
  const nav = page.locator("nav").first();
  const more = nav.getByRole("button", { name: "More", exact: true });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => foldsMoving(page)).toBe(0);
  await nav.getByRole("button", { name, exact: true }).click();
}
