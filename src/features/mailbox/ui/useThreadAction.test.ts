import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { ThreadId, ThreadPage, ThreadSummary } from "../../../platform/tauri/bindings";
import { withAction } from "../model/threadActions";
import { keepReadRows, type KeptPage, type ListData } from "../model/unreadList";
import { rollback } from "./useThreadAction";

// Code review: a failed action's rollback wrote the Unread list back after
// the person had left it (and the list had been forgotten), so the next
// visit merged with the old rows.
describe("rollback", () => {
  const key = ["threads", "all|system:unread", { kind: "system", label: "unread" }];

  it("puts the snapshot back into the query it came from", () => {
    const qc = new QueryClient();
    qc.setQueryData(key, "before");
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    qc.setQueryData(key, "optimistic");
    rollback(qc, [[key, "before", query, "optimistic"]]);
    expect(qc.getQueryData(key)).toBe("before");
  });

  it("leaves a query removed meanwhile gone, and a new one with the same key alone", () => {
    const qc = new QueryClient();
    qc.setQueryData(key, "before");
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    qc.removeQueries({ queryKey: key });
    rollback(qc, [[key, "before", query, "optimistic"]]);
    expect(qc.getQueryData(key)).toBeUndefined();
    // A new visit made a new query with the same key, holding by chance what
    // the action wrote: only the query's identity tells them apart.
    qc.setQueryData(key, "optimistic");
    rollback(qc, [[key, "before", query, "optimistic"]]);
    expect(qc.getQueryData(key)).toBe("optimistic");
  });

  // A failed action wrote back the whole list as it was before, taking
  // back another action's change made since (a conversation archived after
  // came back) or pages loaded since.
  it("leaves a list changed since the action alone", () => {
    const qc = new QueryClient();
    qc.setQueryData(key, "before");
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    qc.setQueryData(key, "optimistic");
    qc.setQueryData(key, "a later action's change");
    rollback(qc, [[key, "before", query, "optimistic"]]);
    expect(qc.getQueryData(key)).toBe("a later action's change");
  });

  // Code review: the Unread list keeps rows read during the visit, which
  // listing it again leaves out, so a refused star on one stayed. They're
  // now read again with the list (`KeptPage`), as the cache has them.
  it("in the Unread list, a refused star on a kept row goes once the list is read again", () => {
    const qc = new QueryClient();
    const unread = { kind: "system", label: "unread" } as const;
    qc.setQueryDefaults(key, {
      structuralSharing: (prev: unknown, next: unknown) =>
        keepReadRows(prev as ListData | undefined, next as ListData),
    });
    const row = (id: number, at: number, read: boolean, starred = false) =>
      ({
        id,
        lastMessageAt: at,
        unread: !read,
        starred,
        labelIds: [],
        senders: [],
      }) as unknown as ThreadSummary;
    const page = (threads: ThreadSummary[], kept?: KeptPage["kept"]): ListData => ({
      pages: [{ threads, nextCursor: null, ...(kept && { kept }) } as ThreadPage],
      pageParams: [null],
    });
    // 3 and 2 were read during the visit; the list kept them.
    qc.setQueryData(key, page([row(3, 300, true), row(2, 200, true), row(1, 100, false)]));
    const query = qc.getQueryCache().find({ queryKey: key, exact: true });
    const act = (id: number) => {
      const before = qc.getQueryData<ListData>(key);
      qc.setQueryData(
        key,
        withAction(before, new Set([id as ThreadId]), { kind: "star", starred: true }, unread),
      );
      return [key, before, query, qc.getQueryData(key)] as [
        typeof key,
        unknown,
        typeof query,
        unknown,
      ];
    };
    const first = act(2);
    act(1);
    // Gmail refuses the first star: the list was changed since, so the
    // rollback leaves it to the list read again.
    rollback(qc, [first]);
    // Read again: the server lists what is unread (1, starred), and the kept
    // rows as the cache has them: 2 unstarred, 3 moved to the Trash since.
    qc.setQueryData(
      key,
      page([row(1, 100, false, true)], {
        asked: [3 as ThreadId, 2 as ThreadId],
        rows: [row(2, 200, true)],
      }),
    );
    const data = qc.getQueryData<ListData>(key)!;
    expect(data.pages.flatMap((p) => p.threads).map((t) => [t.id, t.starred])).toEqual([
      [2, false],
      [1, true],
    ]);
    // The copies read again aren't kept, so a later page can't reuse them.
    expect(data.pages.some((p) => "kept" in p)).toBe(false);
  });
});
