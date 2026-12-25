import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import type {
  OpenedMessage,
  ThreadDetail,
  ThreadId,
  ThreadPage,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys, readAgainWhenIdle, refreshImageRules } from "../../../shared/lib/queries";
import { mailChanges } from "../../mailbox/model/accountQueue";
import { rowDoubts } from "../../mailbox/model/rowDoubts";
import { accountOf } from "../../mailbox/ui/useThreadAction";
import { type EmailChange, withEmailChange, withEmailRow } from "../model/emailChanges";

export type EmailChangeVars = { threadId: ThreadId; change: EmailChange };

function send({ change }: EmailChangeVars): Promise<null> {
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
 * The changes go to Rust one after another per account, in the order
 * made, with the account's conversation actions (`mailChanges`), so a
 * label added and at once removed can't reach Gmail the other way round,
 * nor one change's undoing on failure land over a later one (code review).
 * Each still shows at once.
 */
export function useEmailChange() {
  const qc = useQueryClient();
  return useMutation<null, Error, EmailChangeVars>({
    mutationFn: (vars) => mailChanges.run(accountOf(qc, vars.threadId) ?? null, () => send(vars)),
    // As a conversation's actions: offline, the request waits for the
    // connection instead of failing (`useThreadAction`).
    networkMode: "online",
    onMutate: async (vars) => {
      const { threadId, change } = vars;
      rowDoubts.started(vars, [threadId], change.kind);
      // Before the lists change: the request finds the account.
      accountOf(qc, threadId);
      await qc.cancelQueries({ queryKey: ["threads"] });
      await qc.cancelQueries({ queryKey: keys.thread(threadId) });
      const next = withEmailChange(qc.getQueryData<ThreadDetail>(keys.thread(threadId)), change);
      if (next) {
        qc.setQueryData(keys.thread(threadId), next);
        for (const [key, data] of qc.getQueriesData<InfiniteData<ThreadPage>>({
          queryKey: ["threads"],
        }))
          qc.setQueryData(key, withEmailRow(data, next.thread, change.kind));
      }
      // An email in the Trash loses its shipment card and follows the
      // Trash's image rule; reading it again (onSettled) brings back what
      // applies.
      if (change.kind === "trash")
        for (const id of change.ids)
          qc.setQueryData<OpenedMessage>(keys.message(id), (o) => o && { ...o, shipment: null });
    },
    onSettled: (_data, _error, vars) => {
      const { change } = vars;
      // Even when it went through: the row was worked out from the reader's
      // copy of the conversation, which can be behind.
      rowDoubts.settled(vars, [vars.threadId]);
      if (change.kind === "trash") void refreshImageRules(qc);
      readAgainWhenIdle(qc);
    },
  });
}
