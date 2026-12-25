import { type PointerEvent, useCallback, useRef } from "react";

/**
 * Whether a pointer event is the user moving the pointer: more than a
 * couple of pixels from the last one. WebKit also sends pointer events
 * without movement when the page changes under a still cursor (a list
 * scrolling, a dialog closing), which mustn't count as the user's doing.
 */
export function isRealMove(
  last: { x: number; y: number } | null,
  e: { clientX: number; clientY: number },
): boolean {
  if (!last) return false;
  return Math.abs(e.clientX - last.x) + Math.abs(e.clientY - last.y) > 2;
}

/**
 * Handlers for a list whose highlight follows the pointer and the arrow
 * keys: only the user's own moves reach the rows. Otherwise, when an arrow
 * key scrolls the list, WebKit's event for the row now under a still pointer
 * takes the highlight, and Return acts on that row.
 */
export function useRealMovesOnly() {
  const last = useRef<{ x: number; y: number } | null>(null);
  // Measured from where the pointer entered: the list can also grow or
  // scroll under a pointer that moved, unseen, since it was last in it.
  const onPointerEnter = useCallback((e: PointerEvent) => {
    last.current = { x: e.clientX, y: e.clientY };
  }, []);
  const onPointerMoveCapture = useCallback((e: PointerEvent) => {
    const moved = isRealMove(last.current, e);
    if (!moved) e.stopPropagation();
    // From the last move that counted, so a slow hand's small steps add up.
    if (moved || !last.current) last.current = { x: e.clientX, y: e.clientY };
  }, []);
  return { onPointerEnter, onPointerMoveCapture };
}
