import type { Label } from "../../../platform/tauri/bindings";
import type { MenuAnchor } from "../../../shared/ui/Menu";

/**
 * The labels the picker lists for what's typed: every word must appear
 * (in any order, any case), sorted by name.
 */
export function filterLabels(labels: Label[], text: string): Label[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return labels
    .filter((l) => {
      const name = l.name.toLowerCase();
      return words.every((w) => name.includes(w));
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/**
 * The name a new label would get from what's typed: the text as typed,
 * spaces around a "/" included, without the spaces at either end. Null
 * when there's nothing typed, a part between slashes is empty, or a label
 * of that name exists already (any case).
 */
export function newLabelName(labels: Pick<Label, "name">[], text: string): string | null {
  const name = text.trim();
  if (!name || name.split("/").some((part) => !part.trim())) return null;
  const taken = labels.some((l) => l.name.toLowerCase() === name.toLowerCase());
  return taken ? null : name;
}

/** How far the picker keeps from the window's edges. */
const MARGIN = 8;

/**
 * Where the picker goes for an anchor: below it, its left or right edge on
 * the anchor's point (the other way round when it doesn't fit), moved up
 * until it fits, and always inside the window, also after the window has
 * shrunk under a point it opened at.
 */
export function pickerPlace(
  at: MenuAnchor,
  size: { width: number; height: number },
  window: { width: number; height: number },
): { left: number; top: number } {
  let left = at.align === "end" ? at.x - size.width : at.x;
  if (left + size.width > window.width - MARGIN) left = at.x - size.width;
  left = Math.min(left, window.width - MARGIN - size.width);
  const top = Math.min(at.y, window.height - MARGIN - size.height);
  return { left: Math.max(MARGIN, left), top: Math.max(MARGIN, top) };
}
