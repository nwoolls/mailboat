import { describe, expect, it } from "vitest";
import type { InfiniteData } from "@tanstack/react-query";
import type {
  Label,
  MessageMeta,
  ThreadDetail,
  ThreadPage,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import {
  type EmailChange,
  deleteTakesConversation,
  emailChangeMessage,
  foldedEmails,
  foldedLine,
  readerItems,
  undoEmailChange,
  unreadFromHere,
  withEmailChange,
  withEmailRow,
} from "./emailChanges";

const email = (id: number, over: Partial<MessageMeta> = {}): MessageMeta => ({
  id,
  accountId: 1,
  threadId: 1,
  from: { name: "Maya Chen", email: "maya@x.example" },
  to: [],
  cc: [],
  bcc: [],
  subject: "Venue walkthrough",
  snippet: "",
  internalDate: id * 1000,
  unread: false,
  starred: false,
  hasAttachments: false,
  draft: false,
  trashed: false,
  inInbox: true,
  labelIds: [],
  unsubscribe: { state: "none" },
  reaction: null,
  canReact: false,
  ...over,
});

const label = (id: number, name: string): Label => ({
  id,
  accountId: 1,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});

describe("Mark unread from here", () => {
  it("takes the email and the later ones by date, leaving drafts and unread ones", () => {
    const messages = [
      email(1),
      email(2),
      email(3, { unread: true }),
      email(4, { draft: true }),
      email(5),
    ];
    expect(unreadFromHere(messages, 2)).toEqual([2, 5]);
  });

  it("takes in emoji reactions, though the reader folds them", () => {
    const messages = [email(1), email(2), email(3, { reaction: { emoji: "👍", on: 1 } })];
    expect(unreadFromHere(messages, 2)).toEqual([2, 3]);
    expect(deleteTakesConversation([messages[0]!, messages[2]!], 1)).toBe(false);
  });

  it("goes by date, not by the order given", () => {
    const messages = [email(3), email(1), email(2)];
    expect(unreadFromHere(messages, 2)).toEqual([3, 2]);
  });

  it("is nothing for an email that has gone", () => {
    expect(unreadFromHere([email(1)], 9)).toEqual([]);
  });
});

describe("folded emails", () => {
  const messages = [email(1), email(2, { trashed: true }), email(3, { trashed: true }), email(4)];

  it("folds the deleted ones outside the Trash, and the rest in it", () => {
    expect([...foldedEmails(messages, false)]).toEqual([2, 3]);
    expect([...foldedEmails(messages, true)]).toEqual([1, 4]);
  });

  it("folds nothing when it would fold every email", () => {
    const all = [email(1, { trashed: true }), email(2, { trashed: true })];
    expect(foldedEmails(all, false).size).toBe(0);
    expect(foldedEmails([email(1)], true).size).toBe(0);
  });

  it("never folds a draft", () => {
    const withDraft = [email(1), email(2, { trashed: true }), email(3, { draft: true })];
    expect([...foldedEmails(withDraft, true)]).toEqual([1]);
  });

  it("stands each run of folded emails in for one line", () => {
    const items = readerItems(messages, new Set([2, 3]));
    expect(items).toEqual([
      { kind: "email", email: messages[0] },
      { kind: "folded", ids: [2, 3] },
      { kind: "email", email: messages[3] },
    ]);
  });

  it("says what the line stands for", () => {
    expect(foldedLine(1, false)).toBe("1 deleted email");
    expect(foldedLine(2, false)).toBe("2 deleted emails");
    expect(foldedLine(1, true)).toBe("1 email not in Trash");
    expect(foldedLine(3, true)).toBe("3 emails not in Trash");
  });
});

describe("Delete this email", () => {
  it("takes the conversation when no other email is left outside the Trash", () => {
    const messages = [email(1, { trashed: true }), email(2), email(3, { draft: true })];
    expect(deleteTakesConversation(messages, 2)).toBe(true);
    expect(deleteTakesConversation([email(1), email(2)], 2)).toBe(false);
  });

  it("is undone back into the Inbox only if it was there", () => {
    const change: EmailChange = { kind: "trash", ids: [2], trashed: true, toInbox: false };
    expect(undoEmailChange(change, [email(2)])).toEqual({
      ...change,
      trashed: false,
      toInbox: true,
    });
    expect(undoEmailChange(change, [email(2, { inInbox: false })])).toEqual({
      ...change,
      trashed: false,
      toInbox: false,
    });
  });

  it("says so in its toast", () => {
    expect(emailChangeMessage({ kind: "trash", ids: [2], trashed: true, toInbox: false })).toBe(
      "Email moved to Trash",
    );
    expect(emailChangeMessage({ kind: "trash", ids: [2], trashed: false, toInbox: true })).toBe(
      "Email moved to Inbox",
    );
  });

  it("in the Trash view, shows the deleted email with the line for the others", () => {
    const messages = [email(1), email(2, { trashed: true }), email(3)];
    const items = readerItems(messages, foldedEmails(messages, true));
    expect(items).toEqual([
      { kind: "folded", ids: [1] },
      { kind: "email", email: messages[1] },
      { kind: "folded", ids: [3] },
    ]);
  });
});

describe("an email's change, at once", () => {
  const travel = label(7, "Travel");
  const work = label(8, "Work");
  const detail: ThreadDetail = {
    thread: {
      id: 1,
      accountId: 1,
      subject: "Venue walkthrough",
      snippet: "",
      senders: [],
      lastMessageAt: 2000,
      messageCount: 2,
      unread: false,
      starred: false,
      hasAttachments: false,
      inInbox: true,
      inTrash: false,
      inSpam: false,
      inSent: false,
      labelIds: [8],
      onlyDraft: false,
      signInCode: null,
      muted: false,
      important: false,
      nudge: null,
    },
    labels: [work],
    messages: [email(1, { labelIds: [8] }), email(2)],
  };

  it("marks the conversation unread with its emails", () => {
    const next = withEmailChange(detail, { kind: "read", ids: [2], read: false })!;
    expect(next.messages.map((m) => m.unread)).toEqual([false, true]);
    expect(next.thread.unread).toBe(true);
  });

  it("keeps a conversation's label while another email has it", () => {
    const added = withEmailChange(detail, { kind: "labels", ids: [2], add: [travel], remove: [] })!;
    expect(added.messages[1]!.labelIds).toEqual([7]);
    expect(added.labels.map((l) => l.name)).toEqual(["Travel", "Work"]);
    expect(added.thread.labelIds).toEqual([7, 8]);
    // Both emails have Travel now; taking it off one keeps it on the
    // conversation.
    const both = withEmailChange(added, { kind: "labels", ids: [1], add: [travel], remove: [] })!;
    const one = withEmailChange(both, { kind: "labels", ids: [2], add: [], remove: [travel] })!;
    expect(one.labels.map((l) => l.name)).toEqual(["Travel", "Work"]);
    expect(one.thread.labelIds).toEqual([7, 8]);
    // Work was only on the first email; taking it off drops it.
    const removed = withEmailChange(one, { kind: "labels", ids: [1], add: [], remove: [work] })!;
    expect(removed.labels.map((l) => l.name)).toEqual(["Travel"]);
    expect(removed.thread.labelIds).toEqual([7]);
  });

  it("puts the conversation in the Trash only when every email is", () => {
    const one = withEmailChange(detail, {
      kind: "trash",
      ids: [2],
      trashed: true,
      toInbox: false,
    })!;
    expect(one.messages[1]).toMatchObject({ trashed: true, inInbox: false });
    expect(one.thread).toMatchObject({ inTrash: false, inInbox: true });
    const back = withEmailChange(one, { kind: "trash", ids: [2], trashed: false, toInbox: true })!;
    expect(back.messages[1]).toMatchObject({ trashed: false, inInbox: true });
  });
});

describe("the row after an email's change", () => {
  // Archived a moment ago, which the reader's copy doesn't have yet.
  const row = { id: 1, unread: false, inInbox: false, inTrash: false, labelIds: [5], senders: [] };
  const pages = {
    pages: [{ threads: [row] }],
    pageParams: [],
  } as unknown as InfiniteData<ThreadPage>;
  const reader = {
    id: 1,
    unread: true,
    inInbox: true,
    inTrash: true,
    labelIds: [6],
    senders: [{ email: "maya@x.example" }],
  } as unknown as ThreadSummary;
  const after = (change: EmailChange) => withEmailRow(pages, reader, change)!.pages[0]!.threads;
  const trash = (trashed: boolean, toInbox: boolean): EmailChange => ({
    kind: "trash",
    ids: [7],
    trashed,
    toInbox,
  });

  it("changes only what that kind of change shows in", () => {
    expect(after({ kind: "read", ids: [7], read: false })).toEqual([
      { ...row, unread: true, senders: reader.senders },
    ]);
    expect(after({ kind: "labels", ids: [7], add: [], remove: [] })).toEqual([
      { ...row, labelIds: [6] },
    ]);
  });

  it("doesn't put an archived conversation in the Inbox by deleting an email", () => {
    expect(after(trash(true, false))).toEqual([{ ...row, inTrash: true }]);
    expect(after(trash(false, false))).toEqual([{ ...row, inTrash: true }]);
    expect(after(trash(false, true))).toEqual([{ ...row, inTrash: true, inInbox: true }]);
  });
});
