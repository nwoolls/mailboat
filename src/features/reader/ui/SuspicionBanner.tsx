import type { MessageId, Suspicion } from "../../../platform/tauri/bindings";
import { useDismissSuspicion, useSuspicion } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { EMAIL_LOADING_ATTR } from "../model/emailLoading";
import { WarningIcon } from "../../../shared/ui/icons";

/**
 * At the top of an email whose sender looks like one the person knows, or
 * whose link goes elsewhere than it says (`mail::suspicious`). Dismissing
 * is about this email only (owner, 2026-12-29: mockup C).
 */
export function SuspicionBanner({
  messageId,
  headersKnown,
  onReportSpam,
  readOnly,
}: {
  messageId: MessageId;
  /** Until its mailing-list headers are read, an email's links aren't judged. */
  headersKnown: boolean;
  /** None while the next conversation loads and this one is on its way out. */
  onReportSpam?: () => void;
  /** Only the warning: nothing to press. */
  readOnly: boolean;
}) {
  const { data: suspicion, isLoading } = useSuspicion(messageId, headersKnown);
  const dismiss = useDismissSuspicion(messageId);
  // The line makes the email taller, so the reader waits for the answer
  // before it stops landing on the first unread email (`useLandOn`).
  if (isLoading) return <span hidden {...{ [EMAIL_LOADING_ATTR]: "" }} />;
  if (!suspicion) return null;
  const set = (dismissed: boolean) =>
    dismiss(dismissed).catch((e: unknown) => {
      showToast({
        tone: "error",
        message: `Couldn’t save: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    });
  return (
    <div
      role="note"
      aria-label="Warning"
      className="mb-3 flex items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 px-3 py-1.5 text-xs text-content/70"
    >
      <WarningIcon size={14} strokeWidth={2} className="mt-px shrink-0 text-danger" aria-hidden />
      {/* An address is never cut off: it wraps, wherever it must. */}
      <span className="selectable min-w-0 flex-1 [overflow-wrap:anywhere]">
        <Words suspicion={suspicion} />
      </span>
      {!readOnly && (
        <>
          <button
            type="button"
            className="shrink-0 text-accent hover:underline"
            disabled={!onReportSpam}
            onClick={onReportSpam}
          >
            Report spam
          </button>
          <button
            type="button"
            className="shrink-0 text-content/55 hover:text-content hover:underline"
            onClick={() =>
              void set(true).then(
                () =>
                  showToast({
                    message: "Warning dismissed",
                    action: {
                      label: "Undo",
                      undo: true,
                      run: () => void set(false).catch(() => {}),
                    },
                  }),
                () => {},
              )
            }
          >
            Dismiss
          </button>
        </>
      )}
    </div>
  );
}

function Words({ suspicion: s }: { suspicion: Suspicion }) {
  const strong = "font-semibold text-content";
  return s.kind === "imitates" ? (
    <>
      <strong className={strong}>{s.domain}</strong> isn’t {s.known}, which you know.
    </>
  ) : (
    <>
      A link says {s.shown} but goes to <strong className={strong}>{s.goesTo}</strong>.
    </>
  );
}
