import type { Nudge } from "../../../platform/tauri/bindings";
import { useDismissNudge } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ReplyIcon, WaitingIcon } from "../../../shared/ui/icons";
import { nudgeWords } from "../../mailbox/model/nudges";
import { ConversationNotice } from "./ConversationNotice";

/**
 * Above a conversation in To Reply or Waiting (`mail_core::nudges`): why
 * it's there, and the way to take it out. Dismissing is about its last
 * email, so a later one can bring the conversation back.
 */
export function NudgeBanner({ nudge, readOnly }: { nudge: Nudge; readOnly: boolean }) {
  const dismiss = useDismissNudge();
  const words = nudgeWords(nudge);
  const icon = nudge.kind === "reply" ? ReplyIcon : WaitingIcon;
  if (readOnly)
    return (
      <ConversationNotice icon={icon} action={words.dismiss}>
        {words.line}
      </ConversationNotice>
    );
  const set = (dismissed: boolean) =>
    dismiss(nudge, dismissed).catch((e: unknown) => {
      showToast({
        tone: "error",
        message: `Couldn’t save: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    });
  return (
    <ConversationNotice
      icon={icon}
      action={words.dismiss}
      onAction={() =>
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
      {words.line}
    </ConversationNotice>
  );
}
