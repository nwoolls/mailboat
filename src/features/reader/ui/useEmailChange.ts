import {
  type InfiniteData,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import type {
  OpenedMessage,
  ThreadDetail,
  ThreadId,
  ThreadPage,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { rollback } from "../../mailbox/ui/useThreadAction";
import { type EmailChange, withEmailChange, withEmailRow } from "../model/emailChanges";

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
 * The reader and the conversation's row in the lists follow at once; if
 * Gmail refuses, they go back. Rows that leave or join a view do so when
 * the lists are read again, right after.
 */
export function useEmailChange() {
  const qc = useQueryClient();
  return useMutation<null, Error, EmailChangeVars, [QueryKey, unknown, ReturnType<typeof find>][]>({
    mutationFn: run,
    onMutate: async ({ threadId, change }) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      await qc.cancelQueries({ queryKey: keys.thread(threadId) });
      const lists = qc.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: ["threads"] });
      const snapshot: [QueryKey, unknown, ReturnType<typeof find>][] = [
        ...lists.map(([key, data]): [QueryKey, unknown, ReturnType<typeof find>] => [
          key,
          data,
          find(qc, key),
        ]),
        [
          keys.thread(threadId),
          qc.getQueryData(keys.thread(threadId)),
          find(qc, keys.thread(threadId)),
        ],
      ];
      const next = withEmailChange(qc.getQueryData<ThreadDetail>(keys.thread(threadId)), change);
      if (next) {
        qc.setQueryData(keys.thread(threadId), next);
        for (const [key, data] of lists) qc.setQueryData(key, withEmailRow(data, next.thread));
      }
      // An email in the Trash loses its shipment card and follows the
      // Trash's image rule; reading it again (onSettled) brings back what
      // applies.
      if (change.kind === "trash")
        for (const id of change.ids)
          qc.setQueryData<OpenedMessage>(keys.message(id), (o) => o && { ...o, shipment: null });
      return snapshot;
    },
    onError: (_error, _vars, snapshot) => rollback(qc, snapshot ?? []),
    onSettled: (_data, _error, { change }) => {
      if (change.kind === "trash") void qc.invalidateQueries({ queryKey: ["message"] });
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["thread"] });
      void qc.invalidateQueries({ queryKey: keys.unreadCounts });
    },
  });
}

function find(qc: ReturnType<typeof useQueryClient>, key: QueryKey) {
  return qc.getQueryCache().find({ queryKey: key, exact: true });
}
