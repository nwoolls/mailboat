import type { ReactNode } from "react";
import type { MutedIcon } from "../../../shared/ui/icons";

/**
 * A line above a conversation, with what to do about it: that it's muted,
 * or why it's in To Reply or Waiting. Edged and padded like the email cards
 * and the AI summary under it, so they all share the same edges.
 */
export function ConversationNotice({
  icon: Icon,
  children,
  action,
  onAction,
}: {
  icon: typeof MutedIcon;
  children: ReactNode;
  action: string;
  onAction: () => void;
}) {
  return (
    <div
      role="note"
      className="message-card mb-2 flex items-center gap-1.5 rounded-[10px] px-4 py-2 text-xs text-content/70 ring-1 ring-stroke ring-inset"
    >
      <Icon size={13} strokeWidth={2} className="shrink-0 text-content/50" aria-hidden />
      <span className="min-w-0">{children}</span>
      <button
        type="button"
        className="ml-auto shrink-0 pl-3 text-accent hover:underline"
        onClick={onAction}
      >
        {action}
      </button>
    </div>
  );
}
