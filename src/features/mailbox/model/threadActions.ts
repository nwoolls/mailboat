import type { InfiniteData } from "@tanstack/react-query";
import type {
  Label,
  LabelChanged,
  LabelId,
  MailView,
  MessageId,
  ThreadDetail,
  ThreadId,
  ThreadPage,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import { isMuteLabel } from "./mute";

/** Something done to one or more conversations. Rust routes each to its account. */
export type ThreadAction =
  | { kind: "read"; read: boolean }
  | { kind: "archive"; archived: boolean }
  | { kind: "star"; starred: boolean }
  | { kind: "important"; important: boolean }
  | { kind: "trash"; trashed: boolean }
  | { kind: "spam"; spam: boolean }
  | { kind: "mute"; muted: boolean }
  | { kind: "labels"; add: Label[]; remove: Label[] }
  /**
   * Move to a label: it takes the place of every other label and the Inbox,
   * and of Spam and the Trash, as Gmail's Move to does. `keep` is what stays
   * (the mute label), and `fromSpamTrash` whether any came from either.
   */
  | { kind: "move"; to: Label; keep: LabelId[]; fromSpamTrash: boolean };

type Flags = Pick<ThreadSummary, "unread" | "starred" | "inInbox" | "inTrash" | "inSpam"> &
  Partial<Pick<ThreadSummary, "muted" | "important">> & {
    partlyTrashed?: true;
  };

/**
 * The Trash view's rows, with each conversation only some of whose emails
 * are in the Trash marked `partlyTrashed`: it gets no Trash action there.
 * Move to Trash would send the rest of it to the Trash, and a Restore's
 * Undo would send them all; its emails are restored one by one from their
 * own menu. `mayBeTrash` is also true while the list still shows another
 * view's rows on the way to or from the Trash, when there's no telling
 * which are only partly there. Other views' rows are as they are.
 */
export function markPartlyTrashed<T extends Pick<ThreadSummary, "inTrash">>(
  rows: T[],
  mayBeTrash: boolean,
): (T & { partlyTrashed?: true })[] {
  if (!mayBeTrash || rows.every((t) => t.inTrash)) return rows;
  return rows.map((t) => (t.inTrash ? t : { ...t, partlyTrashed: true as const }));
}

/**
 * Whether an action changes how an opened email shows: in Spam and Trash
 * its shipment card goes and its images follow their stricter rules.
 */
export function changesOpenedEmails(action: ThreadAction): boolean {
  return (
    action.kind === "spam" ||
    action.kind === "trash" ||
    (action.kind === "move" && action.fromSpamTrash)
  );
}

/** Moving these conversations to a label; `labels` are their account's. */
export function moveTo(
  to: Label,
  threads: Pick<ThreadSummary, "inTrash" | "inSpam">[],
  labels: readonly Label[],
): ThreadAction {
  return {
    kind: "move",
    to,
    keep: labels.filter(isMuteLabel).map((l) => l.id),
    fromSpamTrash: threads.some((t) => t.inTrash || t.inSpam),
  };
}

/** Whether a label is on all, some or none of these conversations. */
export function labelState(
  threads: Pick<ThreadSummary, "labelIds">[],
  label: Pick<Label, "id">,
): "all" | "some" | "none" {
  const count = threads.filter((t) => t.labelIds.includes(label.id)).length;
  return count === 0 ? "none" : count === threads.length ? "all" : "some";
}

/** Clicking a label in the picker: add it to all, unless all have it. */
export function labelToggle(
  threads: Pick<ThreadSummary, "labelIds">[],
  label: Label,
): ThreadAction {
  return labelState(threads, label) === "all"
    ? { kind: "labels", add: [], remove: [label] }
    : { kind: "labels", add: [label], remove: [] };
}

/**
 * What a toolbar button or key does for these conversations: if any of
 * them still needs the action, do it to all; otherwise undo it for all
 * (e.g. star all unless every one is already starred).
 */
export function toggleFor(
  kind: "read" | "archive" | "star" | "important" | "trash" | "spam" | "mute",
  threads: Flags[],
): ThreadAction | null {
  if (threads.length === 0) return null;
  switch (kind) {
    case "read":
      return { kind, read: threads.some((t) => t.unread) };
    case "archive":
      // A conversation in Trash isn't in the Inbox (as in Gmail), so this
      // offers Move to Inbox, which takes it out of the Trash too.
      return { kind, archived: threads.some((t) => t.inInbox) };
    case "star":
      return { kind, starred: threads.some((t) => !t.starred) };
    case "important":
      return { kind, important: threads.some((t) => !t.important) };
    case "trash":
      if (threads.some((t) => t.partlyTrashed)) return null;
      return { kind, trashed: threads.some((t) => !t.inTrash) };
    case "spam":
      return { kind, spam: threads.some((t) => !t.inSpam) };
    case "mute":
      return { kind, muted: threads.some((t) => !t.muted) };
  }
}

/**
 * What the Delete key does, chosen in Settings → Viewing. Unlike `#` and
 * `e` it never undoes: Delete on conversations already in Trash (or
 * already archived) does nothing rather than bringing them back.
 */
export function deleteKeyAction(
  choice: "trash" | "archive",
  threads: Flags[],
): ThreadAction | null {
  if (choice === "trash")
    return threads.some((t) => !t.inTrash) && !threads.some((t) => t.partlyTrashed)
      ? { kind: "trash", trashed: true }
      : null;
  return threads.some((t) => t.inInbox) ? { kind: "archive", archived: true } : null;
}

/** Does a conversation drop out of this view after the action? */
export function leavesView(action: ThreadAction, view: MailView): boolean {
  // A saved search's rows go when its list is read again, right after the
  // action (a local query): reading its text here would need a second copy
  // of the rules the cache uses (owner, 2026-11-30, after two reviews).
  if (view.kind === "savedSearch" || view.kind === "savedSearchDraft") return false;
  // A category of the Inbox is the Inbox, for what leaves it.
  const system =
    view.kind === "system" ? view.label : view.kind === "inboxCategory" ? "inbox" : null;
  // A search that includes Spam and Trash (Settings → Viewing) shows them:
  // moving to or out of either keeps the conversation in the results.
  const showsSpamTrash = view.kind === "search" && view.withSpamTrash === true;
  switch (action.kind) {
    case "archive":
      // Move to Inbox takes a conversation out of the Trash too.
      return action.archived ? system === "inbox" : view.kind === "archive" || system === "trash";
    case "trash":
      if (showsSpamTrash) return false;
      return action.trashed ? system !== "trash" : system === "trash";
    case "spam":
      if (showsSpamTrash) return false;
      return action.spam ? system !== "spam" : system === "spam";
    case "star":
      return !action.starred && system === "starred";
    case "important":
      return !action.important && system === "important";
    // Muting archives, as Gmail's Mute does; unmuting leaves it where it
    // is (the mute label's own view is read again after the action).
    case "mute":
      return (
        action.muted && (system === "inbox" || view.kind === "toReply" || view.kind === "waiting")
      );
    case "labels":
      return view.kind === "userLabel" && action.remove.some((l) => l.id === view.labelId);
    // Every other label comes off, so it leaves any label's view but the
    // one it moved to (and the mute label's, which stays on).
    case "move":
      if (view.kind === "userLabel")
        return view.labelId !== action.to.id && !action.keep.includes(view.labelId);
      return system === "inbox" || system === "spam" || system === "trash";
    case "read":
      // Opening a conversation marks it read; it stays in Unread until the
      // list refreshes rather than vanishing from under the pointer.
      return false;
  }
}

/**
 * `leavesView` for one row. In the Trash, a move out takes only a
 * conversation wholly in the Trash; one only partly there keeps its deleted
 * emails in the Trash (`set_archived` and `move_to_label` in Rust), so it
 * stays in the view.
 */
export function rowLeavesView(
  action: ThreadAction,
  view: MailView,
  t: Pick<ThreadSummary, "inTrash">,
): boolean {
  if (!leavesView(action, view)) return false;
  const inTrashView = view.kind === "system" && view.label === "trash";
  const movesOut = action.kind === "move" || (action.kind === "archive" && !action.archived);
  return !(movesOut && inTrashView && !t.inTrash);
}

/**
 * The rows without conversations a Send and archive is taking out of the
 * view. They're archived in Gmail only once the reply is sent, and until
 * then the lists keep them, so Undo or a failed send has nothing to put back.
 */
export function withoutLeaving(
  threads: ThreadSummary[],
  leaving: ReadonlySet<ThreadId>,
  view: MailView,
): ThreadSummary[] {
  if (!leavesView({ kind: "archive", archived: true }, view)) return threads;
  return threads.some((t) => leaving.has(t.id))
    ? threads.filter((t) => !leaving.has(t.id))
    : threads;
}

/** What's left of a conversation's or email's labels after a move. */
const movedLabels = (action: Extract<ThreadAction, { kind: "move" }>, had: readonly LabelId[]) => [
  ...had.filter((id) => id !== action.to.id && action.keep.includes(id)),
  action.to.id,
];

/** A list row after the action. */
export function updateSummary(action: ThreadAction, t: ThreadSummary): ThreadSummary {
  switch (action.kind) {
    case "read":
      return {
        ...t,
        unread: !action.read,
        // Everyone's mail in it changes with it (Gmail marks them all).
        senders: t.senders.map((s) => ({ ...s, unread: !action.read })),
      };
    case "archive":
      // Move to Inbox takes it out of the Trash too, as Gmail's move does.
      return { ...t, inInbox: !action.archived, inTrash: action.archived ? t.inTrash : false };
    case "star":
      return { ...t, starred: action.starred };
    case "important":
      return { ...t, important: action.important };
    case "trash":
      // Gmail drops INBOX when it trashes, and untrash leaves it out.
      return { ...t, inTrash: action.trashed, inInbox: action.trashed ? false : t.inInbox };
    case "spam":
      return { ...t, inSpam: action.spam, inInbox: !action.spam };
    case "mute":
      return { ...t, muted: action.muted, inInbox: action.muted ? false : t.inInbox };
    case "move":
      return {
        ...t,
        labelIds: movedLabels(action, t.labelIds),
        inInbox: false,
        inTrash: false,
        inSpam: false,
      };
    case "labels": {
      const removed = new Set(action.remove.map((l) => l.id));
      const kept = t.labelIds.filter((id) => !removed.has(id));
      const added = action.add
        .filter((l) => l.accountId === t.accountId && !kept.includes(l.id))
        .map((l) => l.id);
      return { ...t, labelIds: [...kept, ...added] };
    }
  }
}

/** Cached list pages after the action: rows that leave the view go, others update. */
export function withAction(
  data: InfiniteData<ThreadPage> | undefined,
  ids: ReadonlySet<ThreadId>,
  action: ThreadAction,
  view: MailView,
): (InfiniteData<ThreadPage> & { local?: true }) | undefined {
  if (!data) return data;
  return {
    ...data,
    // The app's own update: the Unread list takes it as it is (unreadList.ts).
    ...(view.kind === "system" && view.label === "unread" && { local: true as const }),
    pages: data.pages.map((page) => ({
      ...page,
      threads: page.threads.flatMap((t) =>
        !ids.has(t.id) ? [t] : rowLeavesView(action, view, t) ? [] : [updateSummary(action, t)],
      ),
    })),
  };
}

/** An open conversation after the action. */
export function withDetailAction(
  detail: ThreadDetail | undefined,
  action: ThreadAction,
): ThreadDetail | undefined {
  if (!detail) return detail;
  const thread = updateSummary(action, detail.thread);
  switch (action.kind) {
    case "read":
      return {
        ...detail,
        thread,
        messages: detail.messages.map((m) => ({ ...m, unread: !action.read })),
      };
    case "star":
      return {
        ...detail,
        thread,
        messages: detail.messages.map((m) => ({ ...m, starred: action.starred })),
      };
    case "labels": {
      const removed = new Set(action.remove.map((l) => l.id));
      const kept = detail.labels.filter((l) => !removed.has(l.id));
      const added = action.add.filter(
        (l) => l.accountId === detail.thread.accountId && !kept.some((k) => k.id === l.id),
      );
      // Each email's own labels too, as `threads.modify` changes every one,
      // including a label the conversation already has on some of its
      // emails (code review).
      const addIds = action.add
        .filter((l) => l.accountId === detail.thread.accountId)
        .map((l) => l.id);
      return {
        ...detail,
        thread,
        labels: [...kept, ...added].toSorted((a, b) => a.name.localeCompare(b.name)),
        messages: detail.messages.map((m) => {
          const own = m.labelIds.filter((l) => !removed.has(l));
          return { ...m, labelIds: [...own, ...addIds.filter((l) => !own.includes(l))] };
        }),
      };
    }
    case "trash":
      return {
        ...detail,
        thread,
        messages: detail.messages.map((m) =>
          action.trashed ? { ...m, trashed: true, inInbox: false } : { ...m, trashed: false },
        ),
      };
    // Each email's Inbox too, which Undo of an email's Delete reads (code
    // review). Move to Inbox takes a conversation wholly in the Trash out.
    case "archive": {
      const out = !action.archived && detail.thread.inTrash;
      return {
        ...detail,
        thread,
        messages: detail.messages.map((m) => ({
          ...m,
          inInbox: !action.archived,
          trashed: out ? false : m.trashed,
        })),
      };
    }
    case "spam":
      return {
        ...detail,
        thread,
        messages: detail.messages.map((m) => ({ ...m, inInbox: !action.spam })),
      };
    case "mute":
      return action.muted
        ? { ...detail, thread, messages: detail.messages.map((m) => ({ ...m, inInbox: false })) }
        : { ...detail, thread };
    case "move":
      return {
        ...detail,
        thread,
        labels: [
          ...detail.labels.filter((l) => l.id !== action.to.id && action.keep.includes(l.id)),
          action.to,
        ].toSorted((a, b) => a.name.localeCompare(b.name)),
        messages: detail.messages.map((m) =>
          // Gmail gives a draft no label but its own.
          m.draft
            ? m
            : {
                ...m,
                labelIds: movedLabels(action, m.labelIds),
                inInbox: false,
                // Only a conversation wholly in the Trash comes out of it.
                trashed: detail.thread.inTrash ? false : m.trashed,
              },
        ),
      };
    default:
      return { ...detail, thread };
  }
}

/** A conversation's state before an action, for Undo: as Rust had it (`ThreadBefore`). */
export type StateBefore = Pick<
  ThreadSummary,
  "unread" | "starred" | "inInbox" | "inTrash" | "inSpam"
> &
  Partial<Pick<ThreadSummary, "muted" | "important">>;

/**
 * Whether a conversation was already as `action` leaves it, so the action
 * changed nothing there and Undo leaves it alone: archiving one already
 * archived, then Undo, doesn't move it to the Inbox. Only an action that
 * only clears a flag can tell: a row's Inbox, star, unread and mute show
 * whether any of its emails has them, so a row without one has none. A
 * row with one may still have emails without it, which the action changed,
 * so Undo puts those back as before. Trash is the other way round: a row
 * shows it only when every email is there. Labels are put back email by
 * email instead (`labelUndo`).
 */
function alreadyDone(action: ThreadAction, was: StateBefore): boolean {
  switch (action.kind) {
    case "read":
      return action.read && !was.unread;
    case "star":
      return !action.starred && !was.starred;
    case "archive":
      return action.archived && !was.inInbox;
    case "trash":
      return action.trashed && was.inTrash;
    // Not spam also moves to the Inbox, so it can change a row without Spam.
    case "spam":
      return false;
    // Rust leaves one already so alone (`set_important`).
    case "important":
      return action.important === (was.important ?? !action.important);
    // Undo of a Mute has always left out the ones muted before (and of an
    // Unmute, those not muted).
    case "mute":
      return action.muted === (was.muted ?? false);
    // Both are put back email by email.
    case "labels":
    case "move":
      return false;
  }
}

/**
 * What Undo runs for `action` on `ids`, the conversations it changed:
 * its inverse, for those that weren't already as it leaves them (`before`,
 * read as it ran; one missing there counts as changed). Except Move to
 * Inbox, which takes conversations in the Trash out of it too: those go
 * back to the Trash, which also takes them out of the Inbox; the rest are
 * archived (owner, 2026-11-12). And Mute, which archives too, so its Undo
 * puts back both what it did: it unmutes the ones that weren't muted, and
 * moves back to the Inbox the ones that were there. Undo of Unmute mutes
 * again the ones that were muted, which archives, so it moves the ones
 * that were in the Inbox back too. Move to Trash also takes them out of the
 * Inbox, and Gmail's untrash doesn't bring that back, so its Undo then
 * moves the ones that were there to the Inbox (found in 0.7.0-beta.3).
 * Undo of Report spam isn't here: it goes email by email (`undoneByEmail`).
 */
export function undoActions(
  action: Exclude<ThreadAction, { kind: "move" }>,
  ids: readonly ThreadId[],
  before: ReadonlyMap<ThreadId, StateBefore> = new Map(),
): { action: ThreadAction; ids: ThreadId[] }[] {
  const changed = ids.filter((i) => {
    const was = before.get(i);
    return !was || !alreadyDone(action, was);
  });
  if (action.kind === "mute") {
    // Undo of Mute moves back every one it archived, muted before or not;
    // Undo of Unmute, those that muting again archives.
    const inbox = (action.muted ? ids : changed).filter((i) => before.get(i)?.inInbox === true);
    return [
      ...(changed.length > 0 ? [{ action: inverse(action), ids: changed }] : []),
      ...(inbox.length > 0
        ? [{ action: { kind: "archive", archived: false } as const, ids: inbox }]
        : []),
    ];
  }
  if (changed.length === 0) return [];
  if (action.kind === "trash" && action.trashed) {
    const inbox = changed.filter((i) => before.get(i)?.inInbox === true);
    return [
      { action: inverse(action), ids: changed },
      ...(inbox.length > 0
        ? [{ action: { kind: "archive", archived: false } as const, ids: inbox }]
        : []),
    ];
  }
  if (action.kind !== "archive" || action.archived)
    return [{ action: inverse(action), ids: changed }];
  const trashed = changed.filter((i) => before.get(i)?.inTrash === true);
  const rest = changed.filter((i) => before.get(i)?.inTrash !== true);
  return [
    ...(trashed.length > 0
      ? [{ action: { kind: "trash", trashed: true } as const, ids: trashed }]
      : []),
    ...(rest.length > 0 ? [{ action: inverse(action), ids: rest }] : []),
  ];
}

/**
 * The conversations an Undo's steps (`undoActions`) take out of the view,
 * once all are done: the last step on each decides, as Undo of Unmute
 * mutes, which archives, and then moves back to the Inbox.
 */
export function leavingAfterUndo(
  steps: readonly { action: ThreadAction; ids: readonly ThreadId[] }[],
  leaves: (action: ThreadAction, id: ThreadId) => boolean,
): Set<ThreadId> {
  const last = new Map(steps.flatMap(({ action, ids }) => ids.map((id) => [id, action] as const)));
  return new Set([...last].filter(([id, action]) => leaves(action, id)).map(([id]) => id));
}

/**
 * Undo of a label change, email by email: each conversation's emails the
 * change touched (`threads_change_labels` says which) get the label back
 * or lose it again, and an email that had it before keeps it. A label not
 * among `labels` (the action's own) is left out. `row` is what the
 * conversation's row shows meanwhile: it loses an added label only when
 * no other email had it, and gets a removed one back.
 */
export function labelUndo(
  changed: readonly LabelChanged[],
  labels: readonly Label[],
): {
  threadId: ThreadId;
  ids: MessageId[];
  add: Label[];
  remove: Label[];
  row: ThreadAction | null;
}[] {
  return changed.flatMap((c) => {
    const label = labels.find((l) => l.id === c.label);
    if (!label || c.messages.length === 0) return [];
    const add = c.added ? [] : [label];
    const remove = c.added ? [label] : [];
    return [
      {
        threadId: c.thread,
        ids: [...c.messages],
        add,
        remove,
        row: c.added && c.alreadyOn ? null : { kind: "labels" as const, add, remove },
      },
    ];
  });
}

/**
 * Whether Undo gives each email back the labels it had, as Rust listed them
 * (`threads_undo_move`), rather than running another action: for a move, and
 * for Report spam, since Not spam would also bring an archived conversation
 * to the Inbox and take out emails that were in Spam before.
 */
export const undoneByEmail = (
  action: ThreadAction,
): action is Extract<ThreadAction, { kind: "move" }> | { kind: "spam"; spam: true } =>
  action.kind === "move" || (action.kind === "spam" && action.spam);

/** What such an Undo does, for "Couldn’t …". */
export const undoVerb = (action: ThreadAction): string =>
  action.kind === "move" ? "undo the move" : "undo the spam report";

/**
 * The action that puts things back (for Undo). A move has none: its Undo
 * gives each email back its own labels (`threads_undo_move`).
 */
export function inverse(action: Exclude<ThreadAction, { kind: "move" }>): ThreadAction {
  switch (action.kind) {
    case "read":
      return { kind: "read", read: !action.read };
    case "archive":
      return { kind: "archive", archived: !action.archived };
    case "star":
      return { kind: "star", starred: !action.starred };
    case "important":
      return { kind: "important", important: !action.important };
    case "trash":
      return { kind: "trash", trashed: !action.trashed };
    case "spam":
      return { kind: "spam", spam: !action.spam };
    case "mute":
      return { kind: "mute", muted: !action.muted };
    case "labels":
      return { kind: "labels", add: action.remove, remove: action.add };
  }
}

const plural = (n: number) => (n === 1 ? "Conversation" : `${n} conversations`);
const quoted = (labels: Label[]) => labels.map((l) => `“${l.name}”`).join(", ");

/**
 * A short line for the toast after an action, or null for actions that
 * show their result in place (read and star change the row itself).
 */
export function actionMessage(action: ThreadAction, count: number): string | null {
  const what = plural(count);
  switch (action.kind) {
    case "archive":
      return action.archived ? `${what} archived` : `${what} moved to Inbox`;
    case "trash":
      return action.trashed ? `${what} moved to Trash` : `${what} restored from Trash`;
    case "spam":
      return action.spam ? `${what} reported as spam` : `${what} marked not spam`;
    // The row doesn't show it, so the toast says it.
    case "important":
      return `${what} marked ${action.important ? "important" : "not important"}`;
    // Short, as the other actions' lines are: the open conversation's
    // banner says what Mute does and that it needs the app open (owner).
    case "mute":
      return action.muted ? `${what} muted` : `${what} unmuted`;
    case "move":
      return `${what} moved to “${action.to.name}”`;
    case "labels": {
      const parts = [
        action.add.length > 0 && `Labeled ${quoted(action.add)}`,
        action.remove.length > 0 && `Removed ${quoted(action.remove)}`,
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(" · ") : null;
    }
    default:
      return null;
  }
}

/** The line after an Undo that goes email by email. */
export const movedBackMessage = (count: number) => `${plural(count)} moved back`;

/** The line for an Undo pressed before Gmail has answered the action. */
export function undoMessage(
  action: ThreadAction,
  ids: readonly ThreadId[],
  before?: ReadonlyMap<ThreadId, StateBefore>,
): string | null {
  // Not "marked not spam": emails that were in Spam before stay there.
  if (undoneByEmail(action)) return movedBackMessage(ids.length);
  if (action.kind === "labels") return actionMessage(inverse(action), ids.length);
  const steps = undoActions(action, ids, before);
  // Undo of Move to Inbox: some back to the Trash, the rest archived.
  if (action.kind === "archive" && steps.length > 1)
    return movedBackMessage(steps.flatMap((s) => s.ids).length);
  const last = steps.at(-1);
  return last ? actionMessage(last.action, last.ids.length) : null;
}

/** A menu item's words for what the action would do now. */
export function actionLabel(action: ThreadAction): string {
  switch (action.kind) {
    case "read":
      return action.read ? "Mark as read" : "Mark as unread";
    case "archive":
      return action.archived ? "Archive" : "Move to Inbox";
    case "star":
      return action.starred ? "Star" : "Unstar";
    case "important":
      return action.important ? "Mark as important" : "Mark as not important";
    case "trash":
      return action.trashed ? "Move to Trash" : "Restore from Trash";
    case "spam":
      return action.spam ? "Report spam" : "Not spam";
    case "mute":
      return action.muted ? "Mute" : "Unmute";
    case "labels":
      return "Labels…";
    case "move":
      return "Move to…";
  }
}

/** Verb for an error line: "Couldn't archive: …". */
export function actionVerb(action: ThreadAction): string {
  switch (action.kind) {
    case "read":
      return action.read ? "mark as read" : "mark as unread";
    case "archive":
      return action.archived ? "archive" : "move to Inbox";
    case "star":
      return action.starred ? "star" : "unstar";
    case "important":
      return action.important ? "mark as important" : "mark as not important";
    case "trash":
      return action.trashed ? "move to Trash" : "restore from Trash";
    case "spam":
      return action.spam ? "report spam" : "mark as not spam";
    case "mute":
      return action.muted ? "mute" : "unmute";
    case "labels":
      return "change labels";
    case "move":
      return `move to “${action.to.name}”`;
  }
}

/**
 * The error line when Gmail refused some of an action's conversations and
 * took the rest: "Couldn’t move 1 of 3 conversations to Inbox: …". The
 * toast keeps Undo for the ones that went through, where the action has one.
 */
export function partlyRefusedMessage(
  action: ThreadAction,
  refused: number,
  total: number,
  error: string,
): string {
  const n = `${refused} of ${total} conversations`;
  const what = (() => {
    switch (action.kind) {
      case "read":
        return `mark ${n} as ${action.read ? "read" : "unread"}`;
      case "archive":
        return action.archived ? `archive ${n}` : `move ${n} to Inbox`;
      case "star":
        return `${action.starred ? "star" : "unstar"} ${n}`;
      case "important":
        return `mark ${n} as ${action.important ? "important" : "not important"}`;
      case "trash":
        return action.trashed ? `move ${n} to Trash` : `restore ${n} from Trash`;
      case "spam":
        return action.spam ? `report ${n} as spam` : `mark ${n} as not spam`;
      case "mute":
        return `${action.muted ? "mute" : "unmute"} ${n}`;
      case "labels":
        return `change labels on ${n}`;
      case "move":
        return `move ${n} to “${action.to.name}”`;
    }
  })();
  return `Couldn’t ${what}: ${error}`;
}

/** What opens when the open conversation leaves the list (Settings → Viewing). */
export type AfterRemoval = "below" | "above" | "none";

/**
 * The conversation to open after some leave the list. The open one stays
 * if it isn't among them. Otherwise, by `after`: the next one below that
 * stays (as Mail does; the default), else the nearest above; the nearest
 * above, else below; or none, back to just the list.
 */
export function nextAfterRemoval(
  threads: Pick<ThreadSummary, "id">[],
  removed: ReadonlySet<ThreadId>,
  current: ThreadId | null,
  after: AfterRemoval = "below",
): ThreadId | null {
  if (current === null) return null;
  if (!removed.has(current)) return current;
  if (after === "none") return null;
  const index = threads.findIndex((t) => t.id === current);
  if (index < 0) return null;
  const below = threads.slice(index + 1);
  const above = threads.slice(0, index).toReversed();
  const order = after === "below" ? [...below, ...above] : [...above, ...below];
  return order.find((t) => !removed.has(t.id))?.id ?? null;
}

/**
 * The previewed and the selected conversation after `removed` leave the
 * view (archived, deleted, moved): each moves on to the next one that
 * stays, as Settings → Viewing says. With the preview collapsed (by hand:
 * its button or Esc), the next one is selected without being previewed,
 * as j/k do then, so the preview stays collapsed (owner request,
 * 2026-11-09).
 */
export function moveAfterRemoval(
  threads: Pick<ThreadSummary, "id">[],
  removed: ReadonlySet<ThreadId>,
  at: { previewed: ThreadId | null; selected: ThreadId | null; previewing: boolean },
  after: AfterRemoval = "below",
): { previewed: ThreadId | null; selected: ThreadId | null } {
  if (!at.previewing && at.previewed !== null && removed.has(at.previewed))
    return { previewed: null, selected: nextAfterRemoval(threads, removed, at.previewed, after) };
  return {
    previewed: nextAfterRemoval(threads, removed, at.previewed, after),
    selected: nextAfterRemoval(threads, removed, at.selected, after),
  };
}

/**
 * What's open after Undo brings conversations back: the one that was open
 * before the action, if it's among them (archiving the open conversation
 * moved on; Undo goes back to it). Otherwise whatever is open now stays,
 * so undoing a swipe on a row that wasn't open doesn't open it.
 */
export function selectionAfterUndo(
  openBefore: ThreadId | null,
  restored: readonly ThreadId[],
  current: ThreadId | null,
): ThreadId | null {
  return openBefore !== null && restored.includes(openBefore) ? openBefore : current;
}
