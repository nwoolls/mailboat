import { describe, expect, it } from "vitest";
import type {
  Label,
  ThreadDetail,
  ThreadId,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import {
  changesOpenedEmails,
  actionLabel,
  actionMessage,
  partlyRefusedMessage,
  deleteKeyAction,
  inverse,
  labelState,
  labelToggle,
  labelUndo,
  leavesView,
  markPartlyTrashed,
  moveAfterRemoval,
  leavingAfterUndo,
  movedBackMessage,
  moveTo,
  nextAfterRemoval,
  rowLeavesView,
  selectionAfterUndo,
  toggleFor,
  undoActions,
  undoMessage,
  updateSummary,
  withoutLeaving,
  withAction,
  withDetailAction,
} from "./threadActions";
import { MUTE_LABEL } from "./mute";

const thread = (id: number, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id,
  accountId: 1,
  subject: "s",
  snippet: "",
  senders: [],
  lastMessageAt: 0,
  messageCount: 1,
  unread: false,
  starred: false,
  hasAttachments: false,
  inInbox: true,
  inTrash: false,
  labelIds: [],
  onlyDraft: false,
  inSent: false,
  inSpam: false,
  signInCode: null,
  muted: false,
  important: false,
  nudge: null,
  ...over,
});

const label = (id: number, name: string, accountId = 1): Label => ({
  id,
  accountId,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});

const inbox = { kind: "system", label: "inbox" } as const;
const page = (...threads: ThreadSummary[]) => ({
  pages: [{ threads, nextCursor: null }],
  pageParams: [null],
});

describe("toggleFor", () => {
  // Move to Inbox on a conversation in Trash is Gmail's move: out of the
  // Trash and into the Inbox (owner's choice, 2026-11-12).
  it("offers Move to Inbox for a conversation in Trash, which takes it out of the Trash", () => {
    const trashed = thread(1, { inInbox: false, inTrash: true });
    const action = toggleFor("archive", [trashed]);
    expect(action).toEqual({ kind: "archive", archived: false });
    const moved = updateSummary(action!, trashed);
    expect([moved.inInbox, moved.inTrash]).toEqual([true, false]);
    expect(leavesView(action!, { kind: "system", label: "trash" })).toBe(true);
  });

  it("does the action unless every conversation already has it", () => {
    const starred = thread(1, { starred: true });
    const plain = thread(2);
    expect(toggleFor("star", [starred, plain])).toEqual({ kind: "star", starred: true });
    expect(toggleFor("star", [starred])).toEqual({ kind: "star", starred: false });
    expect(toggleFor("read", [thread(1, { unread: true })])).toEqual({ kind: "read", read: true });
    expect(toggleFor("archive", [thread(1, { inInbox: false })])).toEqual({
      kind: "archive",
      archived: false,
    });
    expect(toggleFor("trash", [thread(1, { inTrash: true })])).toEqual({
      kind: "trash",
      trashed: false,
    });
    expect(toggleFor("trash", [])).toBeNull();
  });
});

describe("deleteKeyAction", () => {
  it("trashes or archives, and never brings conversations back", () => {
    expect(deleteKeyAction("trash", [thread(1)])).toEqual({ kind: "trash", trashed: true });
    expect(deleteKeyAction("trash", [thread(1, { inTrash: true })])).toBeNull();
    expect(deleteKeyAction("archive", [thread(1)])).toEqual({ kind: "archive", archived: true });
    expect(deleteKeyAction("archive", [thread(1, { inInbox: false })])).toBeNull();
    expect(deleteKeyAction("trash", [])).toBeNull();
  });
});

describe("a conversation only partly in the Trash", () => {
  // The Trash view lists a conversation when any of its emails is there,
  // but its summary says inTrash only when all of them are.
  const whole = thread(1, { inInbox: false, inTrash: true });
  const partly = thread(2, { inTrash: false });

  it("is marked in the Trash view only", () => {
    const rows = markPartlyTrashed([whole, partly], true);
    expect(rows.map((t) => t.partlyTrashed)).toEqual([undefined, true]);
    expect(rows[0]).toBe(whole);
    expect(markPartlyTrashed([whole, partly], false)).toEqual([whole, partly]);
  });

  it("gets no Trash action there, alone or selected with others", () => {
    const [w, p] = markPartlyTrashed([whole, partly], true) as [ThreadSummary, ThreadSummary];
    expect(toggleFor("trash", [p])).toBeNull();
    expect(toggleFor("trash", [w, p])).toBeNull();
    expect(toggleFor("trash", [w])).toEqual({ kind: "trash", trashed: false });
    expect(deleteKeyAction("trash", [p])).toBeNull();
    expect(deleteKeyAction("trash", [w, p])).toBeNull();
    // Other actions stay.
    expect(toggleFor("star", [p])).toEqual({ kind: "star", starred: true });
    expect(deleteKeyAction("archive", [p])).toEqual({ kind: "archive", archived: true });
  });

  it("stays in the Trash view after Move to Inbox, which takes the whole one out", () => {
    const trash = { kind: "system", label: "trash" } as const;
    const toInbox = { kind: "archive", archived: false } as const;
    expect(rowLeavesView(toInbox, trash, partly)).toBe(false);
    expect(rowLeavesView(toInbox, trash, whole)).toBe(true);
    // Elsewhere, as `leavesView` says.
    expect(rowLeavesView(toInbox, { kind: "archive" }, partly)).toBe(true);
    expect(rowLeavesView({ kind: "trash", trashed: false }, trash, whole)).toBe(true);
    const data = { pages: [{ threads: [whole, partly], nextCursor: null }], pageParams: [null] };
    const next = withAction(data, new Set([1, 2] as ThreadId[]), toInbox, trash)!;
    expect(next.pages[0]!.threads).toEqual([{ ...partly, inInbox: true }]);
  });
});

describe("leavesView", () => {
  it("takes a muted conversation out of To Reply and Waiting", () => {
    const mute = { kind: "mute", muted: true } as const;
    expect(leavesView(mute, { kind: "toReply" })).toBe(true);
    expect(leavesView(mute, { kind: "waiting" })).toBe(true);
    // Archived ones stay: the question still waits.
    expect(leavesView({ kind: "archive", archived: true }, { kind: "toReply" })).toBe(false);
  });

  it("knows which views lose a conversation", () => {
    expect(leavesView({ kind: "archive", archived: true }, inbox)).toBe(true);
    expect(
      leavesView(
        { kind: "archive", archived: true },
        { kind: "inboxCategory", category: "social" },
      ),
    ).toBe(true);
    expect(leavesView({ kind: "archive", archived: true }, { kind: "allMail" })).toBe(false);
    expect(leavesView({ kind: "archive", archived: false }, { kind: "archive" })).toBe(true);
    expect(leavesView({ kind: "trash", trashed: true }, { kind: "allMail" })).toBe(true);
    expect(leavesView({ kind: "trash", trashed: true }, { kind: "system", label: "trash" })).toBe(
      false,
    );
    expect(leavesView({ kind: "trash", trashed: false }, { kind: "system", label: "trash" })).toBe(
      true,
    );
    expect(leavesView({ kind: "star", starred: false }, { kind: "system", label: "starred" })).toBe(
      true,
    );
    const work = label(7, "Work");
    expect(
      leavesView({ kind: "labels", add: [], remove: [work] }, { kind: "userLabel", labelId: 7 }),
    ).toBe(true);
    expect(
      leavesView({ kind: "labels", add: [], remove: [work] }, { kind: "userLabel", labelId: 8 }),
    ).toBe(false);
    expect(leavesView({ kind: "read", read: true }, { kind: "system", label: "unread" })).toBe(
      false,
    );
  });

  // Settings → Viewing → "Include Spam and Trash": such a search shows them,
  // so moving a conversation to or out of Trash or Spam keeps it in the
  // results. Undoing a restore there moved on to the next conversation and
  // opened the preview the person had collapsed.
  it("keeps conversations in a search that includes Spam and Trash", () => {
    const everywhere = { kind: "search", text: "plans", withSpamTrash: true } as const;
    for (const action of [
      { kind: "trash", trashed: true },
      { kind: "trash", trashed: false },
      { kind: "spam", spam: true },
      { kind: "spam", spam: false },
    ] as const)
      expect(leavesView(action, everywhere), JSON.stringify(action)).toBe(false);
    // An ordinary search leaves them out.
    const ordinary = { kind: "search", text: "plans" } as const;
    expect(leavesView({ kind: "trash", trashed: true }, ordinary)).toBe(true);
    expect(leavesView({ kind: "spam", spam: true }, ordinary)).toBe(true);
  });
});

// Gmail drops INBOX when it trashes a conversation, and untrash doesn't
// bring it back (checked by the owner in Gmail, 2026-11-12).
describe("updateSummary for Trash", () => {
  it("takes a trashed conversation out of the Inbox, and a restore leaves it out", () => {
    const trashed = updateSummary({ kind: "trash", trashed: true }, thread(1, { inInbox: true }));
    expect([trashed.inTrash, trashed.inInbox]).toEqual([true, false]);
    const restored = updateSummary({ kind: "trash", trashed: false }, trashed);
    expect([restored.inTrash, restored.inInbox]).toEqual([false, false]);
  });
});

describe("withAction", () => {
  it("drops rows that leave the view and leaves the original untouched", () => {
    const data = page(thread(1), thread(2));
    const next = withAction(data, new Set([2]), { kind: "archive", archived: true }, inbox)!;
    expect(next.pages[0]!.threads.map((t) => t.id)).toEqual([1]);
    expect(data.pages[0]!.threads).toHaveLength(2);
  });

  it("updates rows that stay", () => {
    const next = withAction(
      page(thread(1, { unread: true }), thread(2, { unread: true })),
      new Set([2]),
      { kind: "read", read: true },
      inbox,
    )!;
    expect(next.pages[0]!.threads.map((t) => t.unread)).toEqual([true, false]);
  });

  // In a search that includes Spam and Trash, a conversation moved to
  // either stays, showing where it is now, so Restore / Not spam is on
  // offer (code review).
  it("keeps a row moved to Trash or Spam in a search that includes them", () => {
    const everywhere = { kind: "search", text: "plans", withSpamTrash: true } as const;
    const trashed = withAction(
      page(thread(1)),
      new Set([1]),
      { kind: "trash", trashed: true },
      everywhere,
    )!.pages[0]!.threads;
    expect(trashed.map((t) => [t.id, t.inTrash])).toEqual([[1, true]]);
    expect(toggleFor("trash", trashed)).toEqual({ kind: "trash", trashed: false });
    const spammed = withAction(
      page(thread(1)),
      new Set([1]),
      { kind: "spam", spam: true },
      everywhere,
    )!.pages[0]!.threads;
    expect(spammed.map((t) => [t.id, t.inSpam])).toEqual([[1, true]]);
    expect(toggleFor("spam", spammed)).toEqual({ kind: "spam", spam: false });
  });
});

describe("withDetailAction", () => {
  const message = (id: number, unread: boolean) => ({
    ...thread(1),
    id,
    threadId: 1,
    from: { name: null, email: "a@x" },
    to: [],
    cc: [],
    bcc: [],
    internalDate: id,
    unread,
    draft: false,
    trashed: false,
    inInbox: true,
    labelIds: [],
    unsubscribe: { state: "none" as const },
    reaction: null,
    canReact: false,
  });
  const detail: ThreadDetail = {
    thread: thread(1, { unread: true }),
    labels: [label(7, "Work")],
    messages: [message(10, false), message(11, true)],
  };

  it("marks every message read or unread", () => {
    const next = withDetailAction(detail, { kind: "read", read: false })!;
    expect(next.thread.unread).toBe(true);
    expect(next.messages.every((m) => m.unread)).toBe(true);
  });

  it("adds and removes labels of the thread's own account only", () => {
    const next = withDetailAction(detail, {
      kind: "labels",
      add: [label(8, "Abroad"), label(9, "Other account", 2)],
      remove: [label(7, "Work")],
    })!;
    expect(next.labels.map((l) => l.name)).toEqual(["Abroad"]);
    expect(next.messages.map((m) => m.labelIds)).toEqual([[8], [8]]);
  });

  it("adds a label to every email, also when one of them already has it", () => {
    // A selection where another conversation lacks it adds it to this one
    // too, whose summary already lists it (code review).
    const partly: ThreadDetail = {
      ...detail,
      messages: [{ ...message(10, false), labelIds: [7] }, message(11, true)],
    };
    const next = withDetailAction(partly, { kind: "labels", add: [label(7, "Work")], remove: [] })!;
    expect(next.messages.map((m) => m.labelIds)).toEqual([[7], [7]]);
  });

  // Each email's own flags, which the per-email actions read (an email's
  // Undo goes back to the Inbox only if that email was there).
  it("moves every email to the Trash and back", () => {
    const trashed = withDetailAction(detail, { kind: "trash", trashed: true })!;
    expect(trashed.messages.map((m) => [m.trashed, m.inInbox])).toEqual([
      [true, false],
      [true, false],
    ]);
    const back = withDetailAction(trashed, { kind: "trash", trashed: false })!;
    expect(back.messages.every((m) => !m.trashed)).toBe(true);
  });

  it("archives every email, and Move to Inbox takes one in the Trash out", () => {
    const archived = withDetailAction(detail, { kind: "archive", archived: true })!;
    expect(archived.messages.every((m) => !m.inInbox)).toBe(true);
    const inTrash: ThreadDetail = {
      ...detail,
      thread: { ...detail.thread, inTrash: true },
      messages: detail.messages.map((m) => ({ ...m, trashed: true, inInbox: false })),
    };
    const moved = withDetailAction(inTrash, { kind: "archive", archived: false })!;
    expect(moved.messages.map((m) => [m.trashed, m.inInbox])).toEqual([
      [false, true],
      [false, true],
    ]);
  });

  it("takes every email out of the Inbox as spam", () => {
    const spam = withDetailAction(detail, { kind: "spam", spam: true })!;
    expect(spam.messages.every((m) => !m.inInbox)).toBe(true);
  });
});

describe("undo and messages", () => {
  it("inverts actions", () => {
    expect(inverse({ kind: "archive", archived: true })).toEqual({
      kind: "archive",
      archived: false,
    });
    const a = label(1, "A");
    expect(inverse({ kind: "labels", add: [a], remove: [] })).toEqual({
      kind: "labels",
      add: [],
      remove: [a],
    });
  });

  it("describes what happened", () => {
    expect(actionMessage({ kind: "archive", archived: true }, 1)).toBe("Conversation archived");
    expect(actionMessage({ kind: "trash", trashed: true }, 3)).toBe(
      "3 conversations moved to Trash",
    );
    expect(actionMessage({ kind: "labels", add: [label(1, "Work")], remove: [] }, 1)).toBe(
      "Labeled “Work”",
    );
    expect(actionMessage({ kind: "star", starred: true }, 1)).toBeNull();
  });
});

describe("partlyRefusedMessage", () => {
  it("says how many of the conversations Gmail refused, and why", () => {
    expect(partlyRefusedMessage({ kind: "archive", archived: true }, 1, 3, "offline")).toBe(
      "Couldn’t archive 1 of 3 conversations: offline",
    );
    expect(
      partlyRefusedMessage({ kind: "labels", add: [label(1, "Work")], remove: [] }, 2, 5, "no"),
    ).toBe("Couldn’t change labels on 2 of 5 conversations: no");
    expect(partlyRefusedMessage({ kind: "archive", archived: false }, 1, 2, "no")).toBe(
      "Couldn’t move 1 of 2 conversations to Inbox: no",
    );
    expect(partlyRefusedMessage({ kind: "read", read: true }, 1, 2, "no")).toBe(
      "Couldn’t mark 1 of 2 conversations as read: no",
    );
  });
});

describe("nextAfterRemoval", () => {
  const list = [thread(1), thread(2), thread(3), thread(4)];
  it("opens the next conversation below, else above", () => {
    expect(nextAfterRemoval(list, new Set([2]), 2)).toBe(3);
    expect(nextAfterRemoval(list, new Set([2, 3]), 2)).toBe(4);
    expect(nextAfterRemoval(list, new Set([3, 4]), 4)).toBe(2);
    expect(nextAfterRemoval(list, new Set([1, 2, 3, 4]), 1)).toBeNull();
  });
  it("keeps the open conversation if it stays", () => {
    expect(nextAfterRemoval(list, new Set([3]), 1)).toBe(1);
    expect(nextAfterRemoval(list, new Set([3]), 1, "none")).toBe(1);
  });
  it("can open the one above instead, else below", () => {
    expect(nextAfterRemoval(list, new Set([3]), 3, "above")).toBe(2);
    expect(nextAfterRemoval(list, new Set([2, 3]), 3, "above")).toBe(1);
    expect(nextAfterRemoval(list, new Set([1]), 1, "above")).toBe(2);
  });
  it("can open nothing", () => {
    expect(nextAfterRemoval(list, new Set([2]), 2, "none")).toBeNull();
  });
});

describe("labels in the picker", () => {
  const work = label(7, "Work");
  it("shows all, some or none", () => {
    expect(labelState([thread(1, { labelIds: [7] }), thread(2, { labelIds: [7] })], work)).toBe(
      "all",
    );
    expect(labelState([thread(1, { labelIds: [7] }), thread(2)], work)).toBe("some");
    expect(labelState([thread(1)], work)).toBe("none");
  });
  it("adds unless every conversation has it", () => {
    expect(labelToggle([thread(1, { labelIds: [7] }), thread(2)], work)).toEqual({
      kind: "labels",
      add: [work],
      remove: [],
    });
    expect(labelToggle([thread(1, { labelIds: [7] })], work)).toEqual({
      kind: "labels",
      add: [],
      remove: [work],
    });
  });
  it("updates rows' labels", () => {
    const next = withAction(
      page(thread(1, { labelIds: [3] })),
      new Set([1]),
      { kind: "labels", add: [work], remove: [label(3, "Old")] },
      inbox,
    )!;
    expect(next.pages[0]!.threads[0]!.labelIds).toEqual([7]);
  });
});

describe("spam", () => {
  it("reports spam unless all are spam, and leaves or returns to the view", () => {
    const a = toggleFor("spam", [thread(1), thread(2, { inSpam: true })]);
    expect(a).toEqual({ kind: "spam", spam: true });
    expect(toggleFor("spam", [thread(1, { inSpam: true })])).toEqual({ kind: "spam", spam: false });
    expect(leavesView({ kind: "spam", spam: true }, { kind: "system", label: "inbox" })).toBe(true);
    expect(leavesView({ kind: "spam", spam: false }, { kind: "system", label: "spam" })).toBe(true);
    expect(inverse({ kind: "spam", spam: true })).toEqual({ kind: "spam", spam: false });
    expect(updateSummary({ kind: "spam", spam: true }, thread(1, { inInbox: true }))).toMatchObject(
      {
        inSpam: true,
        inInbox: false,
      },
    );
  });
});

it("menu items say what they'd do now", () => {
  expect(actionLabel({ kind: "archive", archived: false })).toBe("Move to Inbox");
  expect(actionLabel({ kind: "spam", spam: true })).toBe("Report spam");
  expect(actionLabel(toggleFor("star", [thread(1, { starred: true })])!)).toBe("Unstar");
});

const id = (n: number) => n as ThreadId;

describe("selection after undo", () => {
  it("reopens the conversation that was open when it was archived", () => {
    expect(selectionAfterUndo(id(1), [id(1)], id(2))).toBe(1);
  });

  it("doesn't open a conversation that wasn't open (a swipe, or Inbox Zero)", () => {
    expect(selectionAfterUndo(null, [id(1)], null)).toBeNull();
    expect(selectionAfterUndo(id(3), [id(1)], id(3))).toBe(3);
  });
});

const ids = (...n: number[]) => new Set(n.map(id));

describe("moveAfterRemoval", () => {
  const list = [thread(1), thread(2), thread(3), thread(4)];

  it("with a preview showing, previews the next conversation", () => {
    expect(
      moveAfterRemoval(list, ids(2), { previewed: id(2), selected: null, previewing: true }),
    ).toEqual({ previewed: 3, selected: null });
  });

  // Owner request, 2026-11-09: after collapsing the preview by hand,
  // archiving reopened it on the next conversation, though moving with the
  // keyboard leaves it collapsed. The next one is chosen the same way, and
  // selected without being previewed.
  it("with the preview collapsed, selects the next conversation without previewing it", () => {
    // Collapsed with its button or Esc: the conversation stays chosen.
    expect(
      moveAfterRemoval(list, ids(2), { previewed: id(2), selected: null, previewing: false }),
    ).toEqual({ previewed: null, selected: 3 });
    // Moved to with j/k while collapsed.
    expect(
      moveAfterRemoval(list, ids(3), { previewed: null, selected: id(3), previewing: false }),
    ).toEqual({ previewed: null, selected: 4 });
    // Settings → Viewing: the one above.
    expect(
      moveAfterRemoval(
        list,
        ids(2),
        { previewed: id(2), selected: null, previewing: false },
        "above",
      ),
    ).toEqual({ previewed: null, selected: 1 });
    // Several removed at once, the collapsed one among them.
    expect(
      moveAfterRemoval(list, ids(2, 3), { previewed: id(2), selected: null, previewing: false }),
    ).toEqual({ previewed: null, selected: 4 });
    // Settings → Viewing: go back to the list.
    expect(
      moveAfterRemoval(
        list,
        ids(2),
        { previewed: id(2), selected: null, previewing: false },
        "none",
      ),
    ).toEqual({ previewed: null, selected: null });
  });

  it("leaves the choice alone when another conversation is removed", () => {
    expect(
      moveAfterRemoval(list, ids(4), { previewed: id(2), selected: null, previewing: false }),
    ).toEqual({ previewed: 2, selected: null });
  });
});

// Owner, 2026-11-12: Move to Inbox on a conversation in Trash takes it out of
// the Trash and into the Inbox, so Undo puts it back in the Trash (which also
// takes it out of the Inbox), not into the archive.
describe("undoActions", () => {
  const toInbox = { kind: "archive", archived: false } as const;
  /** Each conversation's row before the action. */
  const was = (...rows: ThreadSummary[]) => new Map(rows.map((t) => [t.id, t]));
  it("puts conversations moved out of the Trash back in it, and archives the rest", () => {
    expect(
      undoActions(
        toInbox,
        [id(1), id(2)],
        was(thread(1, { inInbox: false }), thread(2, { inTrash: true, inInbox: false })),
      ),
    ).toEqual([
      { action: { kind: "trash", trashed: true }, ids: [id(2)] },
      { action: { kind: "archive", archived: true }, ids: [id(1)] },
    ]);
  });
  it("undoes anything else with its inverse", () => {
    expect(undoActions({ kind: "star", starred: true }, [id(1)], was(thread(1)))).toEqual([
      { action: { kind: "star", starred: false }, ids: [id(1)] },
    ]);
    expect(undoActions(toInbox, [id(1)], was(thread(1, { inInbox: false })))).toEqual([
      { action: { kind: "archive", archived: true }, ids: [id(1)] },
    ]);
  });
  it("leaves alone the conversations the action found already done", () => {
    // In All Mail: 1 was in the Inbox, 2 was already archived.
    expect(
      undoActions(
        { kind: "archive", archived: true },
        [id(1), id(2)],
        was(thread(1), thread(2, { inInbox: false })),
      ),
    ).toEqual([{ action: { kind: "archive", archived: false }, ids: [id(1)] }]);
    // 3 was already wholly in the Trash.
    expect(
      undoActions(
        { kind: "trash", trashed: true },
        [id(1), id(3)],
        was(thread(1), thread(3, { inTrash: true, inInbox: false })),
      ),
    ).toEqual([
      { action: { kind: "trash", trashed: false }, ids: [id(1)] },
      { action: toInbox, ids: [id(1)] },
    ]);
    expect(
      undoActions(
        { kind: "read", read: true },
        [id(1), id(5)],
        was(thread(1, { unread: true }), thread(5)),
      ),
    ).toEqual([{ action: { kind: "read", read: false }, ids: [id(1)] }]);
  });
  it("undoes an action that sets a flag some emails already had, as before", () => {
    // A row shows Spam, the Inbox or a star when any of its emails has it,
    // so the action may still have changed the others.
    expect(
      undoActions({ kind: "star", starred: true }, [id(4)], was(thread(4, { starred: true }))),
    ).toEqual([{ action: { kind: "star", starred: false }, ids: [id(4)] }]);
    expect(undoActions(toInbox, [id(1)], was(thread(1)))).toEqual([
      { action: { kind: "archive", archived: true }, ids: [id(1)] },
    ]);
    // Not spam also moves to the Inbox, which a row without Spam may lack.
    expect(
      undoActions({ kind: "spam", spam: false }, [id(5)], was(thread(5, { inInbox: false }))),
    ).toEqual([{ action: { kind: "spam", spam: true }, ids: [id(5)] }]);
    // A row shows the Trash only when every email is there.
    expect(undoActions({ kind: "trash", trashed: false }, [id(6)], was(thread(6)))).toEqual([
      { action: { kind: "trash", trashed: true }, ids: [id(6)] },
    ]);
  });
  it("takes conversations back out of the Trash, and to the Inbox if they were there", () => {
    // Gmail's untrash leaves the Inbox out. 1 was in the Inbox, 2 archived.
    const before = was(thread(1), thread(2, { inInbox: false }));
    const toTrash = { kind: "trash", trashed: true } as const;
    expect(undoActions(toTrash, [id(1), id(2)], before)).toEqual([
      { action: { kind: "trash", trashed: false }, ids: [id(1), id(2)] },
      { action: toInbox, ids: [id(1)] },
    ]);
    expect(undoActions(toTrash, [id(2)], before)).toEqual([
      { action: { kind: "trash", trashed: false }, ids: [id(2)] },
    ]);
    // Restore's Undo is only back to the Trash.
    expect(
      undoActions(
        { kind: "trash", trashed: false },
        [id(3)],
        was(thread(3, { inTrash: true, inInbox: false })),
      ),
    ).toEqual([{ action: toTrash, ids: [id(3)] }]);
  });
  it("undoes a conversation whose state before isn't known, as before", () => {
    expect(undoActions({ kind: "archive", archived: true }, [id(9)], new Map())).toEqual([
      { action: { kind: "archive", archived: false }, ids: [id(9)] },
    ]);
    // Out of the Trash only: it may not have been in the Inbox.
    expect(undoActions({ kind: "trash", trashed: true }, [id(9)], new Map())).toEqual([
      { action: { kind: "trash", trashed: false }, ids: [id(9)] },
    ]);
  });
});

describe("Mark as important", () => {
  const plain = thread(1);
  const marked = thread(2, { important: true });
  const mark = { kind: "important", important: true } as const;
  const unmark = { kind: "important", important: false } as const;
  it("marks unless every conversation already is, and says so", () => {
    expect(toggleFor("important", [plain, marked])).toEqual(mark);
    expect(toggleFor("important", [marked])).toEqual(unmark);
    expect(actionLabel(unmark)).toBe("Mark as not important");
    expect(actionMessage(mark, 1)).toBe("Conversation marked important");
    expect(actionMessage(unmark, 3)).toBe("3 conversations marked not important");
  });
  it("leaves only the Important view, when unmarked", () => {
    const view = { kind: "system", label: "important" } as const;
    expect(leavesView(unmark, view)).toBe(true);
    expect(leavesView(mark, view)).toBe(false);
    expect(leavesView(unmark, inbox)).toBe(false);
    expect(updateSummary(mark, plain)).toEqual({ ...plain, important: true });
  });
  it("is undone by the other, on the ones it changed", () => {
    const before = new Map([
      [id(1), plain],
      [id(2), marked],
    ]);
    expect(undoActions(mark, [id(1), id(2)], before)).toEqual([{ action: unmark, ids: [id(1)] }]);
    expect(undoActions(unmark, [id(1), id(2)], before)).toEqual([{ action: mark, ids: [id(2)] }]);
    expect(undoMessage(mark, [id(1)], before)).toBe("Conversation marked not important");
  });
});

describe("Mute", () => {
  const unmuted = thread(1, { inInbox: true });
  const muted = thread(2, { muted: true, inInbox: false });
  it("mutes unless every conversation already is, and says so briefly", () => {
    expect(toggleFor("mute", [unmuted, muted])).toEqual({ kind: "mute", muted: true });
    expect(toggleFor("mute", [muted])).toEqual({ kind: "mute", muted: false });
    expect(actionLabel({ kind: "mute", muted: false })).toBe("Unmute");
    expect(actionMessage({ kind: "mute", muted: true }, 1)).toBe("Conversation muted");
    expect(actionMessage({ kind: "mute", muted: false }, 3)).toBe("3 conversations unmuted");
  });
  it("archives as it mutes, and unmuting leaves the conversation where it is", () => {
    expect(leavesView({ kind: "mute", muted: true }, inbox)).toBe(true);
    expect(leavesView({ kind: "mute", muted: false }, inbox)).toBe(false);
    expect(updateSummary({ kind: "mute", muted: true }, unmuted)).toMatchObject({
      muted: true,
      inInbox: false,
    });
    expect(updateSummary({ kind: "mute", muted: false }, muted)).toMatchObject({
      muted: false,
      inInbox: false,
    });
  });
  it("is undone by unmuting the ones it muted, and moving back to the Inbox the ones that were there", () => {
    // 1 was in the Inbox, 2 was already muted: only 1 is unmuted and moved back.
    expect(
      undoActions(
        { kind: "mute", muted: true },
        [id(1), id(2)],
        new Map([
          [id(1), thread(1, { inInbox: true })],
          [id(2), thread(2, { muted: true, inInbox: false })],
        ]),
      ),
    ).toEqual([
      { action: { kind: "mute", muted: false }, ids: [id(1)] },
      { action: { kind: "archive", archived: false }, ids: [id(1)] },
    ]);
    expect(
      undoActions(
        { kind: "mute", muted: true },
        [id(2)],
        new Map([[id(2), thread(2, { muted: true, inInbox: false })]]),
      ),
    ).toEqual([]);
  });
  it("Undo of Unmute leaves alone one that wasn't muted, in the Inbox or not", () => {
    const unmute = { kind: "mute", muted: false } as const;
    const before = new Map([
      [id(1), thread(1, { muted: false, inInbox: true })],
      [id(2), thread(2, { muted: true, inInbox: true })],
    ]);
    expect(undoActions(unmute, [id(1)], before)).toEqual([]);
    expect(undoActions(unmute, [id(1), id(2)], before)).toEqual([
      { action: { kind: "mute", muted: true }, ids: [id(2)] },
      { action: { kind: "archive", archived: false }, ids: [id(2)] },
    ]);
  });
  it("Undo of Unmute leaves the Inbox only if it wasn't there", () => {
    const steps = undoActions(
      { kind: "mute", muted: false },
      [id(1), id(2)],
      new Map([
        [id(1), thread(1, { muted: true, inInbox: true })],
        [id(2), thread(2, { muted: true, inInbox: false })],
      ]),
    );
    expect(leavingAfterUndo(steps, (action) => leavesView(action, inbox))).toEqual(
      new Set([id(2)]),
    );
  });
  it("an Undo pressed before Gmail answers says its last step, or nothing", () => {
    const row = new Map([[id(1), thread(1, { inInbox: true })]]);
    const mute = { kind: "mute", muted: true } as const;
    const archive = { kind: "archive", archived: true } as const;
    expect(undoMessage(mute, [id(1)], row)).toBe("Conversation moved to Inbox");
    // One back to the Trash, one archived: a line for both.
    expect(
      undoMessage(
        { kind: "archive", archived: false },
        [id(1), id(2)],
        new Map([
          [id(1), thread(1, { inInbox: false, inTrash: true })],
          [id(2), thread(2, { inInbox: false })],
        ]),
      ),
    ).toBe("2 conversations moved back");
    expect(undoMessage({ kind: "spam", spam: true }, [id(1)], row)).toBe("Conversation moved back");
    expect(undoMessage(archive, [id(1), id(2)])).toBe("2 conversations moved to Inbox");
    expect(
      undoMessage(archive, [id(1)], new Map([[id(1), thread(1, { inInbox: false })]])),
    ).toBeNull();
  });
  it("undoes Unmute only on the ones that were muted", () => {
    // 2 was muted, 3 wasn't, and 4 has no row noted (undone as before).
    expect(
      undoActions(
        { kind: "mute", muted: false },
        [id(2), id(3), id(4)],
        new Map([
          [id(2), thread(2, { muted: true, inInbox: false })],
          [id(3), thread(3, { inInbox: false })],
        ]),
      ),
    ).toEqual([{ action: { kind: "mute", muted: true }, ids: [id(2), id(4)] }]);
  });
  it("undoes Unmute by muting again, and keeps in the Inbox one that was there", () => {
    expect(
      undoActions(
        { kind: "mute", muted: false },
        [id(2), id(3)],
        new Map([
          [id(2), thread(2, { muted: true, inInbox: true })],
          [id(3), thread(3, { muted: true, inInbox: false })],
        ]),
      ),
    ).toEqual([
      { action: { kind: "mute", muted: true }, ids: [id(2), id(3)] },
      { action: { kind: "archive", archived: false }, ids: [id(2)] },
    ]);
  });
});

describe("changesOpenedEmails", () => {
  it("is true for moves into or out of Spam and Trash only", () => {
    expect(changesOpenedEmails({ kind: "spam", spam: true })).toBe(true);
    expect(changesOpenedEmails({ kind: "trash", trashed: false })).toBe(true);
    expect(changesOpenedEmails({ kind: "archive", archived: true })).toBe(false);
    expect(changesOpenedEmails({ kind: "read", read: true })).toBe(false);
  });
});

describe("labelUndo", () => {
  const travel = label(3, "Travel");
  const receipts = label(4, "Receipts");
  it("takes an added label off only the emails it went on, and puts a removed one back on those it left", () => {
    expect(
      labelUndo(
        [
          { thread: 7, label: 3, added: true, messages: [71, 73], alreadyOn: false },
          { thread: 8, label: 4, added: false, messages: [80], alreadyOn: false },
        ],
        [travel, receipts],
      ),
    ).toEqual([
      {
        threadId: 7,
        ids: [71, 73],
        add: [],
        remove: [travel],
        row: { kind: "labels", add: [], remove: [travel] },
      },
      {
        threadId: 8,
        ids: [80],
        add: [receipts],
        remove: [],
        row: { kind: "labels", add: [receipts], remove: [] },
      },
    ]);
  });
  it("leaves the row's label alone when another email of the conversation had it", () => {
    expect(
      labelUndo([{ thread: 7, label: 3, added: true, messages: [72], alreadyOn: true }], [travel]),
    ).toEqual([{ threadId: 7, ids: [72], add: [], remove: [travel], row: null }]);
  });
  it("skips a label the action didn't name and a change with no emails", () => {
    expect(
      labelUndo(
        [
          { thread: 7, label: 9, added: true, messages: [71], alreadyOn: false },
          { thread: 8, label: 3, added: true, messages: [], alreadyOn: false },
        ],
        [travel],
      ),
    ).toEqual([]);
  });
});

describe("Move to a label", () => {
  const work = label(7, "Work");
  const travel = label(8, "Travel");
  const muted = label(9, MUTE_LABEL);
  const move = (rows = [thread(1)]) => moveTo(travel, rows, [work, travel, muted]);

  // As Gmail's Move to does (owner, 2026-12-24).
  it("takes the place of every label and the Inbox, but not of Mute", () => {
    const row = updateSummary(move(), thread(1, { labelIds: [7, 9], muted: true, starred: true }));
    expect(row).toMatchObject({ labelIds: [9, 8], inInbox: false, muted: true, starred: true });
    // Already on it: once, still.
    expect(updateSummary(move(), thread(1, { labelIds: [8, 7] })).labelIds).toEqual([8]);
  });

  it("leaves the Inbox, Spam, Trash and other labels' views, and stays elsewhere", () => {
    const leaves = (view: Parameters<typeof leavesView>[1]) => leavesView(move(), view);
    expect(leaves(inbox)).toBe(true);
    expect(leaves({ kind: "inboxCategory", category: "social" })).toBe(true);
    expect(leaves({ kind: "system", label: "spam" })).toBe(true);
    expect(leaves({ kind: "userLabel", labelId: 7 })).toBe(true);
    expect(leaves({ kind: "userLabel", labelId: 8 })).toBe(false);
    expect(leaves({ kind: "userLabel", labelId: 9 })).toBe(false);
    expect(leaves({ kind: "allMail" })).toBe(false);
    expect(leaves({ kind: "system", label: "starred" })).toBe(false);
    // One only partly in the Trash keeps its deleted emails there.
    const trash = { kind: "system", label: "trash" } as const;
    expect(rowLeavesView(move(), trash, thread(1, { inTrash: true }))).toBe(true);
    expect(rowLeavesView(move(), trash, thread(1))).toBe(false);
  });

  it("changes each email of an open conversation", () => {
    const detail = {
      thread: thread(1, { labelIds: [7, 9] }),
      labels: [work, muted],
      messages: [
        { id: 1, labelIds: [7], inInbox: true, trashed: false },
        { id: 2, labelIds: [9], inInbox: true, trashed: true },
        { id: 3, labelIds: [], inInbox: false, trashed: false, draft: true },
      ],
    } as unknown as ThreadDetail;
    const next = withDetailAction(detail, move())!;
    // An unsent draft gets no label, as in Gmail.
    expect(next.messages.pop()).toEqual(detail.messages[2]);
    expect(next.labels.map((l) => l.id).toSorted()).toEqual([8, 9]);
    expect(next.messages.map((m) => m.labelIds)).toEqual([[8], [9, 8]]);
    expect(next.messages.map((m) => [m.inInbox, m.trashed])).toEqual([
      [false, false],
      [false, true],
    ]);
  });

  it("shows opened emails again only when it takes them out of Spam or the Trash", () => {
    expect(changesOpenedEmails(move())).toBe(false);
    expect(changesOpenedEmails(move([thread(1, { inSpam: true })]))).toBe(true);
  });

  it("says where they went", () => {
    expect(actionMessage(move(), 1)).toBe("Conversation moved to “Travel”");
    expect(actionMessage(move(), 3)).toBe("3 conversations moved to “Travel”");
    expect(movedBackMessage(1)).toBe("Conversation moved back");
    expect(partlyRefusedMessage(move(), 1, 3, "no")).toBe(
      "Couldn’t move 1 of 3 conversations to “Travel”: no",
    );
  });
});

describe("withoutLeaving", () => {
  const rows = [thread(1), thread(2)];
  const away = new Set([thread(1).id]);
  it("hides a conversation being sent and archived from the Inbox only", () => {
    expect(withoutLeaving(rows, away, { kind: "system", label: "inbox" })).toEqual([rows[1]]);
    const tab = { kind: "inboxCategory", category: "primary" } as const;
    expect(withoutLeaving(rows, away, tab)).toEqual([rows[1]]);
    expect(withoutLeaving(rows, away, { kind: "allMail" })).toBe(rows);
  });
  it("keeps the same rows when none is leaving", () => {
    expect(withoutLeaving(rows, new Set(), { kind: "system", label: "inbox" })).toBe(rows);
  });
});
