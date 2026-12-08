import {
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import type {
  LabelChanged,
  MailView,
  OpenedMessage,
  ThreadDetail,
  ThreadId,
  ThreadPage,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys, refreshImageRules } from "../../../shared/lib/queries";
import { withEmailChange } from "../../reader/model/emailChanges";
import {
  changesOpenedEmails,
  labelUndo,
  type ThreadAction,
  withAction,
  withDetailAction,
} from "../model/threadActions";

/**
 * `exact`: an Undo of a label change, put back only on the emails the
 * change touched (`labelUndo`); `action` is then its inverse.
 */
export type ActionVars = {
  ids: ThreadId[];
  action: ThreadAction;
  exact?: readonly LabelChanged[];
};

/** The emails an exact label Undo changes, with the labels it names. */
const exactUndo = (exact: readonly LabelChanged[], action: ThreadAction) =>
  action.kind === "labels" ? labelUndo(exact, [...action.add, ...action.remove]) : [];
/**
 * What an action changed, to put back if Gmail refuses: each query's key,
 * its data before, the query itself, so a rollback only writes into the
 * query it came from, and the data the action wrote there.
 */
type Snapshot = [QueryKey, unknown, Query | undefined, unknown][];

/**
 * Puts a failed action's snapshot back, into the queries it came from only:
 * one removed meanwhile (the Unread list, forgotten when the person left
 * it) stays gone rather than coming back with the old rows, even if a new
 * visit has since made a query with the same key (code review). And only
 * where the data is still what the action wrote: a list another action has
 * changed since, or that has loaded more pages, keeps that, as the old copy
 * would undo it. Reading the lists again (`onSettled`) brings the failed
 * conversations back there, as the cache put them back when Gmail refused.
 */
export function rollback(qc: QueryClient, snapshot: Snapshot) {
  for (const [key, data, query, written] of snapshot) {
    if (
      qc.getQueryCache().find({ queryKey: key, exact: true }) === query &&
      qc.getQueryData(key) === written
    ) {
      qc.setQueryData(key, data);
    }
  }
}

/**
 * Runs the action in Rust. A label change answers with the emails it
 * changed, for its Undo (`labelUndo`); the rest answer nothing.
 */
function run({ ids, action, exact }: ActionVars): Promise<LabelChanged[] | null> {
  // Sent at once, all together, like any action. Each settles before the
  // action does, so the lists are read again only once Rust has put back
  // any email Gmail refused (code review); the first refusal is reported.
  if (exact)
    return Promise.allSettled(
      exactUndo(exact, action).map((u) =>
        unwrap(
          commands.messagesChangeLabels(
            u.ids,
            u.add.map((l) => l.id),
            u.remove.map((l) => l.id),
          ),
        ),
      ),
    ).then((results) => {
      const refused = results.find((r) => r.status === "rejected");
      if (refused) throw refused.reason;
      return null;
    });
  switch (action.kind) {
    case "read":
      return unwrap(commands.threadsSetRead(ids, action.read));
    case "archive":
      return unwrap(commands.threadsSetArchived(ids, action.archived));
    case "star":
      return unwrap(commands.threadsSetStarred(ids, action.starred));
    case "trash":
      return unwrap(commands.threadsSetTrashed(ids, action.trashed));
    case "spam":
      return unwrap(commands.threadsSetSpam(ids, action.spam));
    case "labels":
      return unwrap(
        commands.threadsChangeLabels(
          ids,
          action.add.map((l) => l.id),
          action.remove.map((l) => l.id),
        ),
      );
  }
}

/**
 * Runs an action on conversations. The screen updates immediately (rows
 * leave the views they no longer belong in); if Gmail refuses, the
 * previous state comes back. Rust routes each thread to its own account.
 */
export function useThreadAction() {
  const qc = useQueryClient();
  return useMutation<LabelChanged[] | null, Error, ActionVars, Snapshot>({
    mutationFn: run,
    onMutate: async ({ ids, action, exact }) => {
      await qc.cancelQueries({ queryKey: ["threads"] });
      const lists = qc.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: ["threads"] });
      const cache = qc.getQueryCache();
      const query = (key: QueryKey) => cache.find({ queryKey: key, exact: true });
      const before: [QueryKey, unknown, Query | undefined][] = [
        ...lists.map(([key, data]): [QueryKey, unknown, Query | undefined] => [
          key,
          data,
          query(key),
        ]),
        ...ids.map((id): [QueryKey, unknown, Query | undefined] => [
          keys.thread(id),
          qc.getQueryData(keys.thread(id)),
          query(keys.thread(id)),
        ]),
      ];
      if (exact) {
        // Each conversation's row as its emails will be: it keeps a label
        // another email still has, and leaves a view it no longer belongs in.
        const undo = exactUndo(exact, action);
        for (const [key, data] of lists) {
          const view = key[2] as MailView | undefined;
          if (view)
            qc.setQueryData(
              key,
              undo.reduce(
                (d, u) => (u.row ? withAction(d, new Set([u.threadId]), u.row, view) : d),
                data,
              ),
            );
        }
        for (const { threadId, ids: emails, add, remove } of undo)
          qc.setQueryData<ThreadDetail>(keys.thread(threadId), (d) =>
            withEmailChange(d, { kind: "labels", ids: emails, add, remove }),
          );
        return before.map(([key, data, q]): Snapshot[number] => [
          key,
          data,
          q,
          qc.getQueryData(key),
        ]);
      }
      const set = new Set(ids);
      for (const [key, data] of lists) {
        // keys.threads puts the view third.
        const view = key[2] as MailView | undefined;
        if (view) qc.setQueryData(key, withAction(data, set, action, view));
      }
      for (const id of ids) {
        // A shipment card goes at once from an email moved to Spam or
        // Trash; reading the email again (onSettled) brings it back if the
        // move fails or the email comes out again.
        if (changesOpenedEmails(action))
          for (const m of qc.getQueryData<ThreadDetail>(keys.thread(id))?.messages ?? [])
            qc.setQueryData<OpenedMessage>(
              keys.message(m.id),
              (o) => o && { ...o, shipment: null },
            );
        qc.setQueryData<ThreadDetail>(keys.thread(id), (d) => withDetailAction(d, action));
      }
      // What each query holds now, to tell later whether anything else has
      // changed it.
      return before.map(([key, data, q]): Snapshot[number] => [key, data, q, qc.getQueryData(key)]);
    },
    onError: (_error, _vars, snapshot) => rollback(qc, snapshot ?? []),
    onSettled: (_data, _error, { action }) => {
      if (changesOpenedEmails(action)) void refreshImageRules(qc);
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["thread"] });
      void qc.invalidateQueries({ queryKey: keys.unreadCounts });
    },
  });
}
