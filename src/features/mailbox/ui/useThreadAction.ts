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
  Label,
  LabelChanged,
  MailView,
  MovedEmail,
  OpenedMessage,
  ThreadBefore,
  ThreadDetail,
  ThreadId,
  ThreadPage,
  ThreadsChanged,
} from "../../../platform/tauri/bindings";
import { IpcError, unwrap } from "../../../platform/tauri/ipc";
import { keys, readAgainWhenIdle, refreshImageRules } from "../../../shared/lib/queries";
import { withEmailChange } from "../../reader/model/emailChanges";
import { byAccount, mailChanges } from "../model/accountQueue";
import {
  actionVerb,
  changesOpenedEmails,
  labelUndo,
  type StateBefore,
  type ThreadAction,
  undoActions,
  undoneByEmail,
  undoVerb,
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
  /**
   * Whether Undo was pressed already, asked once Gmail has answered an
   * account's part. That part then undoes itself before giving up its place
   * in the account's queue, so a change made after Undo can't reach Gmail
   * between the two.
   */
  undoPressed?: () => boolean;
  /**
   * Asked once the action's turn in the account's queue has come, just
   * before Gmail is: if it fails, so does the action, with nothing sent.
   */
  check?: () => Promise<void>;
  /** An Undo of `action` (`undoneByEmail`): each email's labels put back as they were. */
  undoMove?: readonly MovedEmail[];
};

/**
 * What an action did, every account's part together. Gmail takes each
 * conversation on its own, so it can take some and refuse others: then
 * `error` says why, and Undo puts back only `changed` (`labels`, for a
 * label change; `moved`, for a move). An action that changed nothing fails instead.
 */
export type ActionDone = {
  changed: ThreadId[];
  refused: ThreadId[];
  error: Error | null;
  /** Each conversation as Rust had it just before, for Undo (`undoActions`). */
  before: ReadonlyMap<ThreadId, StateBefore>;
  labels: LabelChanged[];
  moved: MovedEmail[];
  /** Those whose part undid itself (`undoPressed`), so Undo leaves them out. */
  undone: ThreadId[];
  /** Why an account's part couldn't undo itself. */
  undoFailed: UndoFailed | null;
};

/** An Undo Gmail refused: "Couldn’t <verb>: <error>". */
type UndoFailed = { verb: string; error: Error };

const nothingDone = (): ActionDone => ({
  changed: [],
  refused: [],
  error: null,
  before: new Map(),
  labels: [],
  moved: [],
  undone: [],
  undoFailed: null,
});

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
 * Each conversation's account, as last found. A conversation never changes
 * account, and an action takes its rows off the lists before its request
 * leaves (`onMutate`), so the request, or a later Undo, asks here.
 */
const accounts = new Map<ThreadId, number>();

/**
 * The account a conversation belongs to: from what the app has loaded, or
 * from when it was last found there. Each action looks its conversations up
 * first thing, before it changes any list.
 */
export function accountOf(qc: QueryClient, id: ThreadId): number | undefined {
  const found = (account: number) => {
    accounts.set(id, account);
    return account;
  };
  const detail = qc.getQueryData<ThreadDetail>(keys.thread(id));
  if (detail) return found(detail.thread.accountId);
  for (const [, data] of qc.getQueriesData<InfiniteData<ThreadPage>>({ queryKey: ["threads"] }))
    for (const page of data?.pages ?? [])
      for (const row of page.threads) if (row.id === id) return found(row.accountId);
  return accounts.get(id);
}

const byThread = (before: readonly ThreadBefore[]) => new Map(before.map((b) => [b.thread, b]));

/**
 * Waits for every account's part, so the lists are read again only once
 * Rust has put back what Gmail refused (code review), and puts their
 * answers together. A part that failed outright refused all its
 * conversations. Fails with the first refusal only when nothing changed.
 */
async function settleAll(
  parts: { ids: ThreadId[]; request: Promise<ThreadsChanged> }[],
): Promise<ActionDone> {
  const results = await Promise.allSettled(parts.map((p) => p.request));
  const done = nothingDone();
  const before: ThreadBefore[] = [];
  results.forEach((result, i) => {
    if (result.status === "rejected") {
      done.refused.push(...parts[i]!.ids);
      done.error ??= result.reason as Error;
      return;
    }
    const { changed, refused, error, labels, moved } = result.value;
    before.push(...result.value.before);
    done.changed.push(...changed);
    done.refused.push(...refused);
    done.labels.push(...labels);
    done.moved.push(...moved);
    if (error) done.error ??= new IpcError(error);
  });
  if (done.error && done.changed.length === 0) throw done.error;
  return { ...done, before: byThread(before) };
}

/** One account's part of an action, sent to Rust. */
function send(ids: ThreadId[], action: ThreadAction): Promise<ThreadsChanged> {
  switch (action.kind) {
    case "read":
      return unwrap(commands.threadsSetRead(ids, action.read));
    case "archive":
      return unwrap(commands.threadsSetArchived(ids, action.archived));
    case "star":
      return unwrap(commands.threadsSetStarred(ids, action.starred));
    case "important":
      return unwrap(commands.threadsSetImportant(ids, action.important));
    case "trash":
      return unwrap(commands.threadsSetTrashed(ids, action.trashed));
    case "spam":
      return unwrap(commands.threadsSetSpam(ids, action.spam));
    case "mute":
      return unwrap(commands.threadsSetMuted(ids, action.muted));
    case "move":
      return unwrap(commands.threadsMoveToLabel(ids, action.to.id));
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
 * Undoes what an account's part changed, one request after another. Each is
 * sent even when an earlier one fails, as Mute's Undo is two actions. Runs
 * inside the part's place in the queue, so it doesn't take one of its own.
 */
async function sendUndo(
  qc: QueryClient,
  action: ThreadAction,
  done: ThreadsChanged,
): Promise<UndoFailed | null> {
  const steps: { verb: string; request: () => Promise<unknown> }[] = undoneByEmail(action)
    ? done.moved.length > 0
      ? [
          {
            verb: undoVerb(action),
            request: () =>
              unwrap(commands.threadsUndoMove(done.moved)).finally(() => {
                // As for the actions below.
                if (changesOpenedEmails(action)) void refreshImageRules(qc);
              }),
          },
        ]
      : []
    : action.kind === "labels"
      ? exactUndo(done.labels, action).map((u) => ({
          verb: actionVerb(action),
          request: () => changeLabels(u),
        }))
      : undoActions(action, done.changed, byThread(done.before)).map((undo) => ({
          verb: actionVerb(undo.action),
          request: async () => {
            try {
              const { error } = await send(undo.ids, undo.action);
              if (error) throw new IpcError(error);
            } finally {
              // Undo of Move to Inbox can put a conversation back in the
              // Trash. Not left to `onSettled`, which waits for every
              // account and sees only the action (code review).
              if (changesOpenedEmails(undo.action)) void refreshImageRules(qc);
            }
          },
        }));
  let failed: UndoFailed | null = null;
  for (const { verb, request } of steps) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- in order, as Gmail gets every change
      await request();
    } catch (e) {
      failed ??= { verb, error: e as Error };
    }
  }
  return failed;
}

/** One step of an exact label Undo (`labelUndo`), sent to Rust. */
const changeLabels = (u: ReturnType<typeof labelUndo>[number]) =>
  unwrap(
    commands.messagesChangeLabels(
      u.ids,
      u.add.map((l) => l.id),
      u.remove.map((l) => l.id),
    ),
  );

/**
 * Runs the action in Rust, split by account: each account's part waits
 * for that account's earlier changes (`mailChanges`), so Gmail gets them in
 * the order they were made. It answers with what changed (`ActionDone`);
 * a label change also with the emails it changed, for its Undo
 * (`labelUndo`).
 */
async function run(
  qc: QueryClient,
  { ids, action, exact, undoMove, undoPressed, check }: ActionVars,
): Promise<ActionDone> {
  if (undoMove) {
    // A move is within one account, its label's; a spam report can span
    // several.
    const results = await Promise.allSettled(
      [...new Set(undoMove.map((m) => m.account))].map((account) =>
        mailChanges.run(account, () =>
          unwrap(commands.threadsUndoMove(undoMove.filter((m) => m.account === account))),
        ),
      ),
    );
    const refused = results.find((r) => r.status === "rejected");
    if (refused) throw refused.reason;
    return nothingDone();
  }
  if (exact) {
    // An exact Undo changes emails, each request alone; any refusal fails
    // it, and nothing is undone again from it.
    const results = await Promise.allSettled(
      exactUndo(exact, action).map((u) =>
        // A label belongs to the conversation's account.
        mailChanges.run(
          (u.add[0] ?? u.remove[0])?.accountId ?? accountOf(qc, u.threadId) ?? null,
          () => changeLabels(u),
        ),
      ),
    );
    const refused = results.find((r) => r.status === "rejected");
    if (refused) throw refused.reason;
    return nothingDone();
  }
  const parts = byAccount(ids, (id) => accountOf(qc, id));
  if (action.kind === "labels") {
    // A label applies to its own account's conversations only. Rust refuses
    // one whose account has none here; it still does, as nothing is sent.
    const stray = [...action.add, ...action.remove].find(
      (l) => !parts.has(l.accountId) && !parts.has(null),
    );
    if (stray)
      throw new Error(`label ${stray.id} belongs to an account with no selected conversation`);
  }
  const undone: ThreadId[] = [];
  let undoFailed: UndoFailed | null = null;
  const sendPart = async (part: ThreadId[], partAction: ThreadAction) => {
    await check?.();
    const result = await send(part, partAction);
    if (undoPressed?.()) {
      undone.push(...result.changed);
      const failed = await sendUndo(qc, partAction, result);
      undoFailed ??= failed;
    }
    return result;
  };
  const done = await settleAll(
    [...parts].flatMap(([account, part]) => {
      let partAction = action;
      if (action.kind === "labels" && account !== null) {
        const own = (l: Label) => l.accountId === account;
        partAction = { ...action, add: action.add.filter(own), remove: action.remove.filter(own) };
        if (partAction.add.length + partAction.remove.length === 0) return [];
      }
      return [{ ids: part, request: mailChanges.run(account, () => sendPart(part, partAction)) }];
    }),
  );
  return { ...done, undone, undoFailed };
}

/**
 * Runs an action on conversations. The screen updates immediately (rows
 * leave the views they no longer belong in); if Gmail refuses all of it,
 * the previous state comes back. If it refuses only some, reading the
 * lists again (`onSettled`) brings those back, as Rust put them back.
 * Rust routes each thread to its own account.
 */
export function useThreadAction() {
  const qc = useQueryClient();
  return useMutation<ActionDone, Error, ActionVars, Snapshot>({
    mutationFn: (vars) => run(qc, vars),
    // Offline, the change shows at once and its request waits for the
    // connection (TanStack's default), rather than failing and being
    // undone. The app's other mutations run offline (`createQueryClient`).
    networkMode: "online",
    onMutate: async ({ ids, action, exact, undoMove }) => {
      // The conversations left the lists they'd come back to, so there's
      // nothing to change ahead: they're read again once it's done.
      if (undoMove) return [];
      // Before any list loses its rows: the request finds their accounts.
      for (const id of ids) accountOf(qc, id);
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
      readAgainWhenIdle(qc);
      // The first Mute in an account makes its label, which the sidebar
      // lists, even when the archiving that follows fails.
      if (action.kind === "mute" && action.muted)
        void qc.invalidateQueries({ queryKey: ["labels"] });
    },
  });
}
