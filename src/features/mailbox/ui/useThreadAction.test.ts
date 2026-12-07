import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ThreadId, ThreadPage, ThreadSummary } from "../../../platform/tauri/bindings";
import { withAction } from "../model/threadActions";
import { keepReadRows, type ListData } from "../model/unreadList";
import { rollback } from "./useThreadAction";

// Code review: a failed action's rollback wrote the Unread list back after
// the person had left it (and the list had been forgotten), so the next
// visit merged with the old rows.
const none = new Set<ThreadId>();

describe("rollback", () => {
  const key = ["threads", "all|system:unread", { kind: "system", label: "unread" }];

  it("puts the snapshot back into the query it came from", () => {
    const qc = new QueryClient();
    qc.setQueryData(key, "before");
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    qc.setQueryData(key, "optimistic");
    rollback(qc, [[key, "before", query, "optimistic"]], none);
    expect(qc.getQueryData(key)).toBe("before");
  });

  it("leaves a query removed meanwhile gone, and a new one with the same key alone", () => {
    const qc = new QueryClient();
    qc.setQueryData(key, "before");
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    qc.removeQueries({ queryKey: key });
    rollback(qc, [[key, "before", query, "optimistic"]], none);
    expect(qc.getQueryData(key)).toBeUndefined();
    // A new visit made a new query with the same key, holding by chance what
    // the action wrote: only the query's identity tells them apart.
    qc.setQueryData(key, "optimistic");
    rollback(qc, [[key, "before", query, "optimistic"]], none);
    expect(qc.getQueryData(key)).toBe("optimistic");
  });

  // A failed action wrote back the whole list as it was before, taking
  // back another action's change made since (a conversation archived after
  // came back) or pages loaded since.
  it("in a list changed since, puts back only the refused action's rows", () => {
    const qc = new QueryClient();
    const inbox = { kind: "system", label: "inbox" } as const;
    const inboxKey = ["threads", "all|system:inbox", inbox];
    const row = (id: number, at: number) =>
      ({ id, lastMessageAt: at, starred: false }) as unknown as ThreadSummary;
    const before: ListData = {
      pages: [{ threads: [row(2, 200), row(1, 100)], nextCursor: null } as ThreadPage],
      pageParams: [null],
    };
    qc.setQueryData(inboxKey, before);
    const query = qc.getQueryCache().find({ queryKey: inboxKey, exact: true });
    const starred = { kind: "star", starred: true } as const;
    qc.setQueryData(inboxKey, withAction(before, new Set([2 as ThreadId]), starred, inbox));
    const written = qc.getQueryData(inboxKey);
    const later = withAction(written as ListData, new Set([1 as ThreadId]), starred, inbox);
    qc.setQueryData(inboxKey, later);
    rollback(qc, [[inboxKey, before, query, written]], new Set([2 as ThreadId]));
    const rows = qc.getQueryData<ListData>(inboxKey)!.pages.flatMap((p) => p.threads);
    expect(rows.map((t) => [t.id, t.starred])).toEqual([
      [2, false],
      [1, true],
    ]);
  });

  // Code review: the Unread list keeps rows read during the visit from its
  // own copy, so reading it again never corrected a kept row. Two stars on
  // its way, the first refused: the first row kept its refused star.
  it("in the Unread list, a refused star leaves its kept row, and the later star stays", () => {
    const qc = new QueryClient();
    const unread = { kind: "system", label: "unread" } as const;
    const unreadKey = ["threads", "all|system:unread", unread];
    qc.setQueryDefaults(unreadKey, {
      structuralSharing: (prev: unknown, next: unknown) =>
        keepReadRows(prev as ListData | undefined, next as ListData),
    });
    const row = (id: number, at: number, read: boolean) =>
      ({
        id,
        lastMessageAt: at,
        unread: !read,
        starred: false,
        labelIds: [],
        senders: [],
      }) as unknown as ThreadSummary;
    const page = (threads: ThreadSummary[]): ListData => ({
      pages: [{ threads, nextCursor: null } as ThreadPage],
      pageParams: [null],
    });
    // 2 was read during the visit; the list kept it.
    qc.setQueryData(unreadKey, page([row(2, 200, true), row(1, 100, false)]));
    const query = qc.getQueryCache().find({ queryKey: unreadKey, exact: true });
    const act = (id: number) => {
      const before = qc.getQueryData<ListData>(unreadKey);
      qc.setQueryData(
        unreadKey,
        withAction(before, new Set([id as ThreadId]), { kind: "star", starred: true }, unread),
      );
      return [unreadKey, before, query, qc.getQueryData(unreadKey)] as const;
    };
    const first = act(2);
    act(1);
    rollback(qc, [[...first]], new Set([2 as ThreadId]));
    // Read again: the server lists only what is unread, 1, starred.
    qc.setQueryData(unreadKey, page([{ ...row(1, 100, false), starred: true }]));
    const rows = qc.getQueryData<ListData>(unreadKey)!.pages.flatMap((p) => p.threads);
    expect(rows.map((t) => [t.id, t.starred])).toEqual([
      [2, false],
      [1, true],
    ]);
  });
});
