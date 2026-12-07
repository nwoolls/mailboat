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
  MailView,
  OpenedMessage,
  ThreadDetail,
  ThreadId,
  ThreadPage,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys, refreshImageRules } from "../../../shared/lib/queries";
import { withRowsBack } from "../model/rollback";
import {
  changesOpenedEmails,
  type ThreadAction,
  withAction,
  withDetailAction,
} from "../model/threadActions";

export type ActionVars = { ids: ThreadId[]; action: ThreadAction };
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
 * visit has since made a query with the same key (code review). Where the
 * data is still what the action wrote, the old copy goes back whole. A list
 * changed since (another action, a page loaded) gets back only the failed
 * conversations' rows (`withRowsBack`), as the whole old copy would undo
 * the rest; an open conversation changed since is left to the reading
 * again in `onSettled`.
 */
export function rollback(qc: QueryClient, snapshot: Snapshot, ids: ReadonlySet<ThreadId>) {
  for (const [key, data, query, written] of snapshot) {
    if (qc.getQueryCache().find({ queryKey: key, exact: true }) !== query) continue;
    const now = qc.getQueryData(key);
    if (now === written) qc.setQueryData(key, data);
    else if (key[0] === "threads" && now)
      qc.setQueryData(
        key,
        withRowsBack(
          now as InfiniteData<ThreadPage>,
          data as InfiniteData<ThreadPage> | undefined,
          written as InfiniteData<ThreadPage> | undefined,
          ids,
        ),
      );
  }
}

function run({ ids, action }: ActionVars): Promise<null> {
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
  return useMutation<null, Error, ActionVars, Snapshot>({
    mutationFn: run,
    onMutate: async ({ ids, action }) => {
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
    onError: (_error, { ids }, snapshot) => rollback(qc, snapshot ?? [], new Set(ids)),
    onSettled: (_data, _error, { action }) => {
      if (changesOpenedEmails(action)) void refreshImageRules(qc);
      void qc.invalidateQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries({ queryKey: ["thread"] });
      void qc.invalidateQueries({ queryKey: keys.unreadCounts });
    },
  });
}
