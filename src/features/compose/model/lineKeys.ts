import { primaryKey } from "../../../shared/lib/platform";

/** The address lines that start closed, behind a button on the To line. */
export type ExtraLine = "cc" | "bcc";

/** Gmail's shortcuts for them, in accelerator form (`accelLabel`). */
export const LINE_ACCELS: Record<ExtraLine, string> = {
  cc: "Cmd+Shift+C",
  bcc: "Cmd+Shift+B",
};

/** The same, as `aria-keyshortcuts` names them. */
export function lineKeyshortcuts(line: ExtraLine, mac: boolean): string {
  return `${mac ? "Meta" : "Control"}+Shift+${line === "cc" ? "C" : "B"}`;
}

/**
 * The line a key press opens: Cmd+Shift+C for Cc and Cmd+Shift+B for Bcc
 * (Ctrl elsewhere), as in Gmail. The closed lines' buttons stay out of the
 * Tab order, so Tab goes from To to the subject; these keep them in reach.
 */
export function lineForKey(
  e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "metaKey" | "ctrlKey">,
  mac?: boolean,
): ExtraLine | null {
  if (!e.shiftKey || e.altKey || !primaryKey(e, mac)) return null;
  const key = e.key.toLowerCase();
  return key === "c" ? "cc" : key === "b" ? "bcc" : null;
}

const LAYER = "dialog, [popover]";

/**
 * Whether a key press came from a dialog or popover opened over the
 * composer (Discard's confirmation, the link editor), rather than from the
 * composer itself: Cc and Bcc's shortcuts must not open a line behind it.
 * `owner` is the element handling the key (the form, or the template
 * editor's own dialog).
 */
export function fromNestedLayer(target: EventTarget | null, owner: Element): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(LAYER) !== owner.closest(LAYER);
}
