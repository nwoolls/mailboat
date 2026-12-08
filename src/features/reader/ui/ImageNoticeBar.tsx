import type { ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { refreshImageRules } from "../../../shared/lib/queries";
import type { ImageNotice } from "../model/imageNotice";

/**
 * Saves a per-sender image choice. Everything that shows mail under the
 * image rule (open emails, quotes, reopened drafts) sits under "message",
 * so it all follows the choice at once.
 */
export function useSenderImages() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ email, allow }: { email: string; allow: boolean }) =>
      unwrap(commands.senderAllowImages(email, allow)),
    onSuccess: () => refreshImageRules(qc),
  });
}

/**
 * The line about an email's remote images (`imageNotice`): the reader's,
 * and the same in a quote and above a reopened draft. A lighter layer
 * inside the card, always one line (the whole text in its tooltip).
 */
export function ImageNoticeBar({
  notice,
  onAction,
  pending = false,
  trailing,
  className = "",
}: {
  notice: ImageNotice;
  onAction: (action: NonNullable<ImageNotice["action"]>) => void;
  pending?: boolean;
  /** More at the right, after the action (the reader's color switch). */
  trailing?: ReactNode;
  className?: string;
}) {
  const action = notice.action;
  return (
    <div
      className={`flex items-center gap-3 rounded-lg px-3 py-1.5 text-xs ${
        notice.quiet ? "message-notice text-content/50" : "message-notice-strong text-content/70"
      } ${className}`}
    >
      <span className="min-w-0 truncate" title={notice.text}>
        {notice.text}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-3">
        {action && (
          <button
            type="button"
            title={action.hint}
            className={`shrink-0 disabled:opacity-50 ${
              notice.quiet ? "hover:text-content hover:underline" : "text-accent hover:underline"
            }`}
            disabled={pending}
            onClick={() => onAction(action)}
          >
            {action.label}
          </button>
        )}
        {trailing && (
          <span className="text-content/50">
            {action && <span className="mr-3 text-content/25">·</span>}
            {trailing}
          </span>
        )}
      </span>
    </div>
  );
}
