import { accelLabel, IS_MAC } from "../../../shared/lib/platform";
import { type ExtraLine, LINE_ACCELS, lineKeyshortcuts } from "../model/lineKeys";

const LABELS: Record<ExtraLine, string> = { cc: "Cc", bcc: "Bcc" };

/**
 * The button on the To line that opens Cc or Bcc. Out of the Tab order, so
 * Tab goes from To to the subject (or the text), as in Gmail; its shortcut
 * (shown in the tooltip) reaches it from the keyboard.
 */
export function LineToggle({ line, onOpen }: { line: ExtraLine; onOpen: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      title={`Add ${LABELS[line]} (${accelLabel(LINE_ACCELS[line])})`}
      aria-keyshortcuts={lineKeyshortcuts(line, IS_MAC)}
      className="rounded px-1.5 py-0.5 text-content/50 hover:bg-selection hover:text-content"
      onClick={(e) => {
        // Not the line's click, which would move the focus to the To box.
        e.stopPropagation();
        onOpen();
      }}
    >
      {LABELS[line]}
    </button>
  );
}
