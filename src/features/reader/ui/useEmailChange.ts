import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import type {
  OpenedMessage,
  ThreadDetail,
  ThreadId,
  ThreadPage,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { type EmailChange, withEmailChange, withEmailRow } from "../model/emailChanges";

/** The queue every email change waits in (`scope`). */
const EMAIL_CHANGES = "email-changes";

export type EmailChangeVars = { threadId: ThreadId; change: EmailChange };

function run({ change }: EmailChangeVars): Promise<null> {
  switch (change.kind) {
    case "read":
      return unwrap(commands.messagesSetRead(change.ids, change.read));
    case "trash":
      return unwrap(commands.messagesSetTrashed(change.ids, change.trashed, change.toInbox));
    case "labels":
      return unwrap(
        commands.messagesChangeLabels(
          change.ids,
          change.add.map((l) => l.id),
          change.remove.map((l) => l.id),
        ),
      );
  }
}

/**
 * Changes some emails of one conversation, each alone (`EmailChange`).
 * The reader and the conversation's row in the lists follow at once. If
 * Gmail refuses, Rust has already put its cache back, and reading the
 * conversation and the lists again (on settling, either way) shows that.
 * Nothing saved is written back over them: a later change, made while
 * this one waited, would be lost with it (code review).
 *
 * The changes go to Rust one after another, in the order made, so a label
 * added and at once removed can't reach Gmail the other way round, nor one
 * change's undoing on failure land over a later one (code review). Each
 * still shows at once.
 */
export function useEmailChange() {
  const qc = useQueryClient();
  return useMutation<null, Error, EmailChangeVars>({
    scope: { id: EMAIL_CHANGES },
    mutationFn: run,
    onMutate: async ({ threadId, change }) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      await qc.cancelQueries({ queryKey: keys.thread(threadId) });
      const next = withEmailChange(qc.getQueryData<ThreadDetail>(keys.thread(threadId)), change);
      if (next) {
        qc.setQueryData(keys.thread(threadId), next);
        for (const [key, data] of qc.getQueriesData<InfiniteData<ThreadPage>>({
          queryKey: ["threads"],
        }))
          qc.setQueryData(key, withEmailRow(data, next.thread));
      }
      // An email in the Trash loses its shipment card and follows the
      // Trash's image rule; reading it again (onSettled) brings back what
      // applies.
      if (change.kind === "trash")
        for (const id of change.ids)
          qc.setQueryData<OpenedMessage>(keys.message(id), (o) => o && { ...o, shipment: null });
    },
    onSettled: (_data, _error, { change }) => {
      if (change.kind === "trash") void qc.invalidateQueries({ queryKey: ["message"] });
      // The conversation and the lists are read again once the last change
      // waiting has settled: before that, Rust doesn't have the later ones
      // yet, and reading would show them undone for a moment.
      const waiting = qc.isMutating({
        predicate: (m) => m.options.scope?.id === EMAIL_CHANGES,
      });
      if (waiting > 1) return;
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["thread"] });
      void qc.invalidateQueries({ queryKey: keys.unreadCounts });
    },
  });
}
