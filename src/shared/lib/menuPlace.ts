/** How far a menu keeps from the window's edges. */
export const MENU_MARGIN = 8;

/**
 * Where a menu's top goes for a point at `y`: below the point, or above it
 * when it only fits there. When it fits on neither side, it covers the point,
 * moved up just enough to stay inside the window, as macOS's menus do. A menu
 * is never taller than the window (`Menu` caps it and scrolls).
 */
export function menuTop(y: number, height: number, windowHeight: number): number {
  const lowest = windowHeight - MENU_MARGIN - height;
  if (y <= lowest) return Math.max(MENU_MARGIN, y);
  if (y - height >= MENU_MARGIN) return Math.min(y - height, lowest);
  return Math.max(MENU_MARGIN, lowest);
}
