import { useEffect } from "react";
import { accelLabel, IS_MAC } from "../lib/platform";

export type ToastData = {
  /** New for every toast, so the timer and entrance restart. */
  id: number;
  message: string;
  tone?: "error";
  /** The button. `undo` marks an Undo, which z and the system's undo key
   *  also run, and which shows that key. */
  action?: { label: string; run: () => void; undo?: boolean };
  /** How long it stays up, if not the usual few seconds. */
  ms?: number;
  /** Let a long message wrap instead of being cut off with an ellipsis. */
  wrap?: boolean;
};

/** How long a toast stays up. */
const TOAST_MS = 6000;

/**
 * One line at the bottom of the window after an action, with an optional
 * button (Undo). Replaced by the next toast; fades after a few seconds.
 * Announced to screen readers as a status update.
 */
export function Toast({ toast, onDismiss }: { toast: ToastData | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(onDismiss, toast.ms ?? TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast, onDismiss]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-5 z-50 flex justify-center"
    >
      {toast && (
        <div
          key={toast.id}
          className={`toast pointer-events-auto flex max-w-[min(560px,90vw)] items-center gap-3 rounded-lg py-2 pr-2 pl-3.5 text-[13px] ${
            toast.tone === "error" ? "text-danger" : "text-content"
          }`}
        >
          <span className={`selectable min-w-0 ${toast.wrap ? "" : "truncate"}`}>
            {toast.message}
          </span>
          {toast.action && (
            <button
              type="button"
              className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 font-medium text-accent hover:bg-selection"
              aria-keyshortcuts={toast.action.undo ? (IS_MAC ? "Meta+Z" : "Control+Z") : undefined}
              onClick={() => {
                toast.action!.run();
                onDismiss();
              }}
            >
              {toast.action.label}
              {toast.action.undo && (
                <kbd aria-hidden className="keycap">
                  {accelLabel("Cmd+Z")}
                </kbd>
              )}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            className="shrink-0 rounded-md px-1.5 py-0.5 text-content/45 hover:bg-selection hover:text-content"
            onClick={onDismiss}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
