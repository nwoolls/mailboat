import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  type AccountId,
  commands,
  type MessageId,
  type MessageMeta,
  type ThreadId,
  type UnsubscribeKind,
  type UnsubscribeResult,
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
      <>
        <span className="shrink-0 px-1 text-content/45" title={unsubscribedHint(shown.at)}>
          Unsubscribed
        </span>
        {/* The date, for a screen reader: the tooltip is out of its reach. */}
        <span className="sr-only">{unsubscribedHint(shown.at)}</span>
      </>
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
  // What was offered when the dialog opened stays: an email moved to Spam
  // meanwhile doesn't make the dialog vanish (and come back later on its
  // own); the app checks again when confirmed, and says why it can't.
  const [offer] = useState<UnsubscribeKind | null>(() => {
    const shown = unsubscribeShown(message.unsubscribe);
    return shown?.kind === "offered" ? shown.offer : null;
  });
  // Nothing to offer from the start: done here, so it can't open later.
  useEffect(() => {
    if (offer === null) onClose();
  }, [offer, onClose]);
  if (offer === null) return null;
  return (
    <UnsubscribeConfirm
      messageId={message.id}
      accountId={message.accountId}
      list={listName(message.from)}
      offer={offer}
      onDone={() => void qc.invalidateQueries({ queryKey: keys.thread(threadId) })}
      onClose={onClose}
    />
  );
}

/**
 * The confirmation itself, for an email's list (the reader) or a list's
 * newest email (the Subscriptions view): the same words either way.
 */
export function UnsubscribeConfirm({
  messageId,
  accountId,
  list,
  offer,
  onDone,
  onClose,
}: {
  messageId: MessageId;
  accountId: AccountId;
  list: string;
  offer: UnsubscribeKind;
  onDone: (result: UnsubscribeResult) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const address = accounts.data?.find((a) => a.id === accountId)?.email ?? null;
  const run = useMutation({
    mutationFn: () => unwrap(commands.messageUnsubscribe(messageId)),
    onSuccess: (result) => {
      onDone(result);
      // Read now, not when the Subscriptions view next opens: it would open
      // on its old answer, with the list just left still there to leave.
      if (result === "unsubscribed")
        void qc.invalidateQueries({ queryKey: ["subscriptions"], refetchType: "all" });
      onClose();
      const toast = result === "unsubscribed" ? unsubscribedToast(offer, list) : null;
      if (toast) showToast({ message: toast });
    },
  });
  const copy = unsubscribeConfirm(offer, list, address);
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
