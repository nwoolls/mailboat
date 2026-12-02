/**
 * Minimizing the compose card shrinks it into its tab along the bottom,
 * and restoring grows it back out of the tab, so the eye can follow where
 * it went (from the top left, it used to vanish at once). The card is
 * mapped straight onto the tab's box, so its width and height change
 * together the whole way. Keeping its proportions and fitting the tab's
 * width made it arrive tall and then collapse at the end (owner, 2026-12-01).
 * A longer trip takes longer, but not in proportion (`motionMs`).
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * How long the card takes grows with the square root of how far it goes,
 * as with something that speeds up steadily: a longer trip takes longer,
 * but not in proportion. A fixed time made a card near its tab crawl and one
 * across the window race; a fixed speed made a short trip abrupt (owner,
 * 2026-12-01). A card at the top left of a laptop-sized window reaches its
 * tab in about a fifth of a second.
 */
const MS_PER_ROOT_PX = 6;

/** Even a card already beside its tab takes long enough to see. */
const MIN_MS = 140;

/** How long the card takes between `card` and `tab`. */
export function motionMs(card: Box, tab: Box): number {
  // The corner that travels farthest sets the pace.
  const far = Math.max(
    Math.hypot(tab.left - card.left, tab.top - card.top),
    Math.hypot(tab.left + tab.width - card.left - card.width, tab.top - card.top),
    Math.hypot(tab.left - card.left, tab.top + tab.height - card.top - card.height),
    Math.hypot(
      tab.left + tab.width - card.left - card.width,
      tab.top + tab.height - card.top - card.height,
    ),
  );
  return Math.max(MIN_MS, Math.round(MS_PER_ROOT_PX * Math.sqrt(far)));
}

/**
 * Even speed in and out. The app's ease-out covers most of the way at once
 * and then crawls, which read as a pause before the card landed.
 */
export const CARD_MOTION_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

/**
 * The transform that draws `card` over `tab`'s box, with the origin at the
 * card's top left.
 */
export function shrinkOnto(card: Box, tab: Box): string {
  const sx = tab.width / Math.max(1, card.width);
  const sy = tab.height / Math.max(1, card.height);
  const x = tab.left - card.left;
  const y = tab.top - card.top;
  return `translate(${round(x)}px, ${round(y)}px) scale(${round(sx, 1000)}, ${round(sy, 1000)})`;
}

/**
 * Where the tab will be when there isn't one to measure: the lower right,
 * where the tabs line up.
 */
export function cornerTab(viewport: { width: number; height: number }): Box {
  return {
    left: viewport.width - 16 - 224,
    top: viewport.height - 16 - 36,
    width: 224,
    height: 36,
  };
}

function round(n: number, by = 10): number {
  return Math.round(n * by) / by;
}
