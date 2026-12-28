import type { Nudge, ThreadId } from "../../../platform/tauri/bindings";
import { useDismissNudge } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ReplyIcon, WaitingIcon } from "../../../shared/ui/icons";
import { nudgeWords } from "../../mailbox/model/nudges";

/**
 * Above a conversation in To Reply or Waiting (`mail_core::nudges`): why
 * it's there, and the way to take it out. Dismissing is about its last
 * email, so a later one can bring the conversation back.
 */
export function NudgeBanner({ thread, nudge }: { thread: ThreadId; nudge: Nudge }) {
  const dismiss = useDismissNudge();
  const words = nudgeWords(nudge);
  const Icon = nudge.kind === "reply" ? ReplyIcon : WaitingIcon;
  const set = (dismissed: boolean) =>
    dismiss(thread, nudge, dismissed).catch((e: unknown) => {
      showToast({
        tone: "error",
        message: `Couldn’t save: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    });
  return (
    <div
      role="note"
      className="message-notice-strong mx-4 mb-3 flex items-center gap-3 rounded-lg px-3 py-1.5 text-xs text-content/70"
    >
      <Icon size={14} strokeWidth={2} className="shrink-0 text-content/50" aria-hidden />
      <span className="min-w-0">{words.line}</span>
      <button
        type="button"
        className="ml-auto shrink-0 text-accent hover:underline"
        onClick={() =>
          void set(true).then(
            () =>
              showToast({
                message: words.dismissed,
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
        {words.dismiss}
      </button>
    </div>
  );
}
