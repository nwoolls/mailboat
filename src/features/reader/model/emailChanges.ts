import type { InfiniteData } from "@tanstack/react-query";
import type {
  Label,
  MessageId,
  MessageMeta,
  ThreadDetail,
  ThreadPage,
  ThreadSummary,
} from "../../../platform/tauri/bindings";

/**
 * A change to some emails of one conversation, each alone (an email's own
 * menu), rather than to the whole conversation. Rust routes it to the
 * emails' account and works the conversation's row out again.
 */
export type EmailChange =
  | { kind: "read"; ids: MessageId[]; read: boolean }
  | { kind: "trash"; ids: MessageId[]; trashed: boolean; toInbox: boolean }
  | { kind: "labels"; ids: MessageId[]; add: Label[]; remove: Label[] };

type Meta = Pick<MessageMeta, "id" | "internalDate" | "unread" | "draft">;

/**
 * "Mark unread from here": the email and every later one (by date, as
 * Gmail does, whatever order the reader shows them in), drafts left out.
 * Only those still read change, so Undo marks only them read again.
 */
export function unreadFromHere(messages: Meta[], id: MessageId): MessageId[] {
  const here = messages.find((m) => m.id === id);
  if (!here) return [];
  return messages
    .filter(
      (m) =>
        !m.draft &&
        !m.unread &&
        (m.internalDate > here.internalDate ||
          (m.internalDate === here.internalDate && m.id >= id)),
    )
    .map((m) => m.id);
}

/**
 * The emails the reader folds into a line, as Gmail does: outside the
 * Trash, the ones in it ("1 deleted email"); in the Trash, the ones that
 * aren't. Drafts are never folded. When that would fold every email, none
 * is: a conversation wholly in the Trash, opened from a search, shows all.
 */
export function foldedEmails(
  messages: Pick<MessageMeta, "id" | "trashed" | "draft">[],
  inTrashView: boolean,
): Set<MessageId> {
  const real = messages.filter((m) => !m.draft);
  const folded = real.filter((m) => m.trashed !== inTrashView);
  return folded.length === real.length ? new Set() : new Set(folded.map((m) => m.id));
}

/** One email in the reader, or a line standing for folded ones in a row. */
export type ReaderItem<M> = { kind: "email"; email: M } | { kind: "folded"; ids: MessageId[] };

/** The emails in the order shown, each run of folded ones as one line. */
export function readerItems<M extends { id: MessageId }>(
  shown: M[],
  folded: ReadonlySet<MessageId>,
): ReaderItem<M>[] {
  const items: ReaderItem<M>[] = [];
  for (const m of shown) {
    if (!folded.has(m.id)) {
      items.push({ kind: "email", email: m });
      continue;
    }
    const last = items.at(-1);
    if (last?.kind === "folded") last.ids.push(m.id);
    else items.push({ kind: "folded", ids: [m.id] });
  }
  return items;
}

/** The words on a folded line. */
export function foldedLine(count: number, inTrashView: boolean): string {
  const emails = count === 1 ? "1 email" : `${count} emails`;
  return inTrashView
    ? `${emails} not in Trash`
    : count === 1
      ? "1 deleted email"
      : `${count} deleted emails`;
}

/**
 * Whether deleting this email leaves no other email of the conversation
 * outside the Trash: then the whole conversation goes, as its own Move to
 * Trash does (it moves on to the next one, and its drafts go with it).
 */
export function deleteTakesConversation(
  messages: Pick<MessageMeta, "id" | "trashed" | "draft">[],
  id: MessageId,
): boolean {
  return messages.every((m) => m.id === id || m.draft || m.trashed);
}

/** What Undo runs: the change the other way. */
export function undoEmailChange(
  change: EmailChange,
  before: Pick<MessageMeta, "id" | "inInbox">[],
): EmailChange {
  switch (change.kind) {
    case "read":
      return { ...change, read: !change.read };
    case "trash":
      // Back where each was: in the Inbox if it was there.
      return {
        ...change,
        trashed: !change.trashed,
        toInbox: !change.trashed
          ? false
          : before.some((m) => change.ids.includes(m.id) && m.inInbox),
      };
    case "labels":
      return { ...change, add: change.remove, remove: change.add };
  }
}

const quoted = (labels: Label[]) => labels.map((l) => `“${l.name}”`).join(", ");

/** The toast after a change, or null where the reader shows it in place. */
export function emailChangeMessage(change: EmailChange): string | null {
  switch (change.kind) {
    case "read":
      return null;
    case "trash":
      return change.trashed
        ? "Email moved to Trash"
        : change.toInbox
          ? "Email moved to Inbox"
          : "Email restored from Trash";
    case "labels": {
      const parts = [
        change.add.length > 0 && `Email labeled ${quoted(change.add)}`,
        change.remove.length > 0 && `Removed ${quoted(change.remove)} from the email`,
      ].filter(Boolean);
      return parts.length > 0 ? parts.join(" · ") : null;
    }
  }
}

/** A verb for an error ("Couldn’t …"). */
export function emailChangeVerb(change: EmailChange): string {
  switch (change.kind) {
    case "read":
      return change.read ? "mark the email read" : "mark the emails unread";
    case "trash":
      return change.trashed
        ? "move the email to Trash"
        : change.toInbox
          ? "move the email to the Inbox"
          : "restore the email";
    case "labels":
      return "change the email’s labels";
  }
}

/**
 * The open conversation as it will be after the change, so the reader
 * and the list's row follow at once (the conversation's flags are its
 * emails' together, as Rust works them out).
 */
export function withEmailChange(
  detail: ThreadDetail | undefined,
  change: EmailChange,
): ThreadDetail | undefined {
  if (!detail) return detail;
  const ids = new Set(change.ids);
  const messages = detail.messages.map((m): MessageMeta => {
    if (!ids.has(m.id)) return m;
    switch (change.kind) {
      case "read":
        return { ...m, unread: !change.read };
      case "trash":
        return change.trashed
          ? { ...m, trashed: true, inInbox: false }
          : { ...m, trashed: false, inInbox: m.inInbox || change.toInbox };
      case "labels": {
        const removed = new Set(change.remove.map((l) => l.id));
        const kept = m.labelIds.filter((l) => !removed.has(l));
        const added = change.add.map((l) => l.id).filter((l) => !kept.includes(l));
        return { ...m, labelIds: [...kept, ...added] };
      }
    }
  });
  const onSome = new Set(messages.flatMap((m) => m.labelIds));
  const known = [...detail.labels, ...(change.kind === "labels" ? change.add : [])];
  const labels = known
    .filter((l, i) => onSome.has(l.id) && known.findIndex((k) => k.id === l.id) === i)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return {
    ...detail,
    messages,
    labels,
    thread: {
      ...detail.thread,
      unread: messages.some((m) => m.unread),
      // Each sender bold while any of their emails is unread, as Rust works
      // it out (`refresh_thread`).
      senders: detail.thread.senders.map((s) => ({
        ...s,
        unread: messages.some(
          (m) => m.unread && m.from.email.toLowerCase() === s.email.toLowerCase(),
        ),
      })),
      inInbox: messages.some((m) => m.inInbox),
      inTrash: messages.length > 0 && messages.every((m) => m.trashed),
      labelIds: [...onSome].toSorted((a, b) => a - b),
    },
  };
}

/**
 * Cached list pages with the conversation's row as the changed
 * conversation has it (`withEmailChange`), but only in what this kind of
 * change shows in: the reader may have read the conversation before an
 * earlier change to it reached Rust, and the row already shows that one.
 */
export function withEmailRow(
  data: InfiniteData<ThreadPage> | undefined,
  thread: ThreadSummary,
  change: EmailChange,
): InfiniteData<ThreadPage> | undefined {
  if (!data) return data;
  const { unread, senders, inInbox, inTrash, labelIds } = thread;
  const changed = (t: ThreadSummary): ThreadSummary => {
    switch (change.kind) {
      case "read":
        return { ...t, unread, senders };
      case "labels":
        return { ...t, labelIds };
      // Deleting an email can only take the conversation out of the Inbox,
      // and restoring one only puts it there when asked to.
      case "trash":
        return {
          ...t,
          inTrash,
          inInbox: change.trashed ? t.inInbox && inInbox : t.inInbox || change.toInbox,
        };
    }
  };
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      threads: page.threads.flatMap((t) => [t.id === thread.id ? changed(t) : t]),
    })),
  };
}
