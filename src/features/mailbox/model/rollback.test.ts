import { describe, expect, it } from "vitest";
import type { ThreadId, ThreadPage, ThreadSummary } from "../../../platform/tauri/bindings";
import { withRowsBack } from "./rollback";
import { withAction } from "./threadActions";
import type { ListData } from "./unreadList";

// Made-up rows: ids, times and the star only matter here.
const row = (id: number, at: number): ThreadSummary =>
  ({
    id,
    accountId: 1,
    subject: `Subject ${id}`,
    snippet: "",
    senders: [],
    lastMessageAt: at,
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
  }) as unknown as ThreadSummary;
const list = (...pages: ThreadSummary[][]): ListData => ({
  pages: pages.map((threads): ThreadPage => ({ threads, nextCursor: null })),
  pageParams: pages.map(() => null),
});
const shown = (data: ListData) => data.pages.flatMap((p) => p.threads);
const inbox = { kind: "system", label: "inbox" } as const;
const one = (id: number) => new Set([id as ThreadId]);
const star = { kind: "star", starred: true } as const;
const trash = { kind: "trash", trashed: true } as const;

describe("a refused action's rows go back into a list changed since", () => {
  const before = list([row(3, 300), row(2, 200), row(1, 100)]);

  it("a row as the action left it gets its old copy back; a later change stays", () => {
    const written = withAction(before, one(3), star, inbox)!;
    // A later action starred 1.
    const now = withAction(written, one(1), star, inbox)!;
    const back = shown(withRowsBack(now, before, written, one(3)));
    expect(back.map((t) => [t.id, t.starred])).toEqual([
      [3, false],
      [2, false],
      [1, true],
    ]);
  });

  it("a row changed since by a later action on the same conversation keeps that", () => {
    const written = withAction(before, one(3), star, inbox)!;
    const now = withAction(written, one(3), { kind: "read", read: false }, inbox)!;
    expect(withRowsBack(now, before, written, one(3))).toBe(now);
  });

  it("a row the action took out goes back in its place, once", () => {
    const written = withAction(before, one(2), trash, inbox)!;
    const now = withAction(written, one(1), star, inbox)!;
    const back = withRowsBack(now, before, written, one(2));
    expect(shown(back).map((t) => t.id)).toEqual([3, 2, 1]);
    // Already back (a list read again): not twice.
    const again = list([row(3, 300), row(2, 200), row(1, 100)]);
    expect(withRowsBack(again, before, written, one(2))).toBe(again);
  });

  it("a row taken out by a later action too stays out", () => {
    const written = withAction(before, one(2), star, inbox)!;
    const now = withAction(written, one(2), trash, inbox)!;
    expect(withRowsBack(now, before, written, one(2))).toBe(now);
  });
});
