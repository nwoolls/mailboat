import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type MessageId,
  type MessageMeta,
  type ThreadId,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys, useAccounts, useThread, useUnsubscribeFill } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import {
  listName,
  unsubscribeConfirm,
  unsubscribedHint,
  unsubscribedToast,
  unsubscribeHint,
  unsubscribeShown,
} from "../model/unsubscribe";

/**
 * Unsubscribe beside Details on an open email from a mailing list the app
 * can leave, or "Unsubscribed" once it's left (owner, 2026-12-17: mockup
 * A). An email cached before sync kept the list headers asks Gmail for
 * them once it's open.
 */
export function UnsubscribeLink({
  threadId,
  message,
  open,
  onUnsubscribe,
}: {
  /** The open conversation, whose cached copy learns the answer. */
  threadId: ThreadId;
  message: MessageMeta;
  open: boolean;
  onUnsubscribe: () => void;
}) {
  useUnsubscribeFill(threadId, message, open);
  const shown = unsubscribeShown(message.unsubscribe);
  if (!shown) return null;
  if (shown.kind === "done")
    return (
      <span className="shrink-0 px-1 text-content/45" title={unsubscribedHint(shown.at)}>
        Unsubscribed
      </span>
    );
  return (
    <button
      type="button"
      className="shrink-0 rounded px-1 text-content/55 hover:bg-selection hover:text-content"
      title={unsubscribeHint(shown.offer, listName(message.from))}
      onClick={onUnsubscribe}
    >
      Unsubscribe
    </button>
  );
}

/**
 * Asks before unsubscribing, every time: it can't be undone, and the words
 * say what will happen (a request, an email, a page). A failure stays in
 * the dialog, so trying again is the same button.
 */
export function UnsubscribeDialog({
  email,
  onClose,
}: {
  email: { threadId: ThreadId; messageId: MessageId };
  onClose: () => void;
}) {
  const message = useThread(email.threadId).data?.messages.find((m) => m.id === email.messageId);
  return message ? <Confirm threadId={email.threadId} message={message} onClose={onClose} /> : null;
}

function Confirm({
  threadId,
  message,
  onClose,
}: {
  threadId: ThreadId;
  message: MessageMeta;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const address = accounts.data?.find((a) => a.id === message.accountId)?.email ?? null;
  const list = listName(message.from);
  const shown = unsubscribeShown(message.unsubscribe);
  const run = useMutation({
    mutationFn: () => unwrap(commands.messageUnsubscribe(message.id)),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: keys.thread(threadId) });
      onClose();
      const toast =
        result === "unsubscribed" && shown?.kind === "offered"
          ? unsubscribedToast(shown.offer, list)
          : null;
      if (toast) showToast({ message: toast });
    },
  });
  // Left meanwhile (another email of the list), or no longer offered.
  if (shown?.kind !== "offered") return null;
  const copy = unsubscribeConfirm(shown.offer, list, address);
  return (
    <ConfirmDialog
      title={copy.title}
      confirmLabel={copy.confirmLabel}
      busy={run.isPending}
      error={run.error ? `Couldn’t unsubscribe: ${run.error.message}` : null}
      onConfirm={() => run.mutate()}
      onCancel={onClose}
    >
      <p>{copy.body}</p>
    </ConfirmDialog>
  );
}
