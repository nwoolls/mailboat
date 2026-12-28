import type { ReactNode } from "react";
import { showToast } from "../../../shared/lib/toast";

/** Something made from an email, above it in the invitation card's style. */
export function MadeCard({
  icon,
  title,
  line,
  openLabel,
  open,
}: {
  icon: ReactNode;
  title: string;
  line: string;
  openLabel: string;
  /** Opens it in the browser; null until it's there, after its Undo. */
  open: (() => Promise<unknown>) | null;
}) {
  return (
    <div className="message-notice-strong mb-3 flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-[13px]">
      <span className="shrink-0 text-content/55">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="selectable truncate font-medium" title={title}>
          {title}
        </div>
        <div className="mt-0.5 text-xs text-content/60">{line}</div>
      </div>
      {open && (
        <button
          type="button"
          onClick={() =>
            void open().catch((e: Error) => showToast({ tone: "error", message: e.message }))
          }
          className="shrink-0 rounded-md bg-content/8 px-3 py-1 text-xs text-content/80 transition-colors duration-[120ms] hover:bg-content/12 hover:text-content"
        >
          {openLabel}
        </button>
      )}
    </div>
  );
}
