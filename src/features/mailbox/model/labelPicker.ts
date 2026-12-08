import type { Label } from "../../../platform/tauri/bindings";
import type { MenuAnchor } from "../../../shared/ui/Menu";
import { labelPath } from "../../accounts/model/labelTree";

/** How a label reads in the picker: its sidebar path, "Acme / Review". */
export function pickerName(label: Pick<Label, "name">): string {
  return labelPath(label.name).join(" / ") || label.name;
}

/**
 * The labels the picker lists for what's typed: every word must appear
 * (in any order, any case), sorted by name.
 */
export function filterLabels(labels: Label[], text: string): Label[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return labels
    .filter((l) => {
      const name = pickerName(l).toLowerCase();
      return words.every((w) => name.includes(w));
    })
    .toSorted((a, b) => pickerName(a).localeCompare(pickerName(b)));
}

/**
 * The name a new label would get from what's typed, or null when there's
 * nothing typed or a label of that name exists already (any case).
 */
export function newLabelName(labels: Pick<Label, "name">[], text: string): string | null {
  const name = text
    .split("/")
    .map((part) => part.trim())
    .join("/")
    .trim();
  if (!name || name.split("/").some((part) => !part)) return null;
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
