import { describe, expect, it } from "vitest";
import type { ThreadPage, ThreadSummary } from "../../../platform/tauri/bindings";
import { withAction } from "./threadActions";
import { keepReadRows, type KeptPage, type ListData, withKept } from "./unreadList";

// Made-up rows: ids and times only matter here.
const row = (id: number, at: number, unread = true): ThreadSummary =>
  ({
    id,
    accountId: 1,
    subject: `Subject ${id}`,
    snippet: "",
    senders: [],
    lastMessageAt: at,
    messageCount: 1,
    unread,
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
  }) as unknown as ThreadSummary;

const list = (...pages: ThreadSummary[][]): ListData => ({
  pages: pages.map((threads): ThreadPage => ({ threads, nextCursor: null })),
  pageParams: pages.map(() => null),
});
const shown = (data: ListData) => data.pages.flatMap((p) => p.threads);
const ids = (data: ListData) => shown(data).map((t) => t.id);
const unreadView = { kind: "system", label: "unread" } as const;

describe("the Unread list keeps what was read during the visit", () => {
  it("keeps a conversation a refresh leaves out, shown as read, in its place", () => {
    // Opened: the list marks it read at once (the app's own update)…
    const opened = keepReadRows(
      list([row(1, 300), row(2, 200), row(3, 100)]),
      withAction(
        list([row(1, 300), row(2, 200), row(3, 100)]),
        new Set([2 as never]),
        { kind: "read", read: true },
        unreadView,
      )!,
    );
    // …then the refresh brings only what is unread.
    const refreshed = keepReadRows(opened, list([row(1, 300), row(3, 100)]));
    expect(ids(refreshed)).toEqual([1, 2, 3]);
    expect(shown(refreshed)[1]!.unread).toBe(false);
  });

  it("puts kept rows back in order across pages, and at the end", () => {
    const before = list([row(1, 500), row(2, 400)], [row(3, 300), row(4, 100, false)]);
    const after = keepReadRows(before, list([row(1, 500)], [row(3, 300)]));
    expect(after.pages.map((p) => p.threads.map((t) => t.id))).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("takes the app's own updates as they are: Trash removes, Mark unread shows at once", () => {
    const start = list([row(1, 300), row(2, 200, false)]);
    const trashed = keepReadRows(
      start,
      withAction(start, new Set([2 as never]), { kind: "trash", trashed: true }, unreadView)!,
    );
    expect(ids(trashed)).toEqual([1]);
    // No marker left in the cached data.
    expect("local" in trashed).toBe(false);
    const unread = keepReadRows(
      start,
      withAction(start, new Set([2 as never]), { kind: "read", read: false }, unreadView)!,
    );
    expect(shown(unread)[1]!.unread).toBe(true);
  });

  it("restores a failed action's snapshot without losing rows", () => {
    const before = list([row(1, 300), row(2, 200, false)]);
    const optimistic = keepReadRows(
      before,
      withAction(before, new Set([2 as never]), { kind: "star", starred: true }, unreadView)!,
    );
    expect(shown(optimistic)[1]!.starred).toBe(true);
    // The rollback writes the snapshot back (not a local update).
    const rolledBack = keepReadRows(optimistic, before);
    expect(ids(rolledBack)).toEqual([1, 2]);
    expect(shown(rolledBack)[1]!.starred).toBe(false);
  });

  it("starts fresh with no earlier list (the view was left and forgotten)", () => {
    const first = list([row(1, 300)]);
    expect(keepReadRows(undefined, first)).toBe(first);
  });

  it("keeps unchanged rows the same objects (no needless re-render)", () => {
    const a = row(1, 300);
    const prev = list([a]);
    const next = keepReadRows(prev, list([{ ...a }]));
    expect(shown(next)[0]).toBe(a);
  });
});

/** Pages that say more come after them (a cursor), as loaded ones do. */
const paged = (...pages: ThreadSummary[][]): ListData => ({
  pages: pages.map((threads, i) => ({
    threads,
    nextCursor:
      i < pages.length - 1 || threads.length > 0
        ? { lastMessageAt: 0, threadId: 0 as never }
        : null,
  })),
  pageParams: pages.map(() => null),
});

// Code review, round 3.
describe("the Unread list across pages and senders", () => {
  it("doesn't keep a row a newer one pushed to the next page, nor show it twice", () => {
    const before = paged([row(1, 300), row(2, 200), row(3, 100)]);
    // A newer conversation arrived: the first page now ends at 2, and 3
    // (still unread) is on the next page, not read.
    const refreshed = keepReadRows(before, paged([row(0, 400), row(1, 300), row(2, 200)]));
    expect(ids(refreshed)).toEqual([0, 1, 2]);
    // The next page brings it, once, unread.
    const more = keepReadRows(refreshed, {
      ...refreshed,
      pages: [...refreshed.pages, { threads: [row(3, 100)], nextCursor: null }],
      pageParams: [...refreshed.pageParams, null],
    });
    expect(ids(more)).toEqual([0, 1, 2, 3]);
    expect(shown(more).at(-1)!.unread).toBe(true);
  });

  it("keeps a row already read even when a newer arrival pushes it past the refresh", () => {
    // 3 was read here (the app's own update), then two newer ones arrived.
    const before = paged([row(1, 300), row(2, 200), row(3, 100, false)]);
    const refreshed = keepReadRows(before, paged([row(0, 400), row(1, 300), row(2, 200)]));
    expect(ids(refreshed)).toEqual([0, 1, 2, 3]);
    expect(shown(refreshed).at(-1)!.unread).toBe(false);
  });

  it("shows a conversation once when the next page brings back one kept as read", () => {
    const kept = paged([row(1, 300), row(2, 200, false)]);
    const more = keepReadRows(kept, {
      ...kept,
      pages: [...kept.pages, { threads: [row(2, 200)], nextCursor: null }],
      pageParams: [...kept.pageParams, null],
    });
    expect(ids(more)).toEqual([1, 2]);
    expect(shown(more)[1]!.unread).toBe(true);
  });

  it("shows a kept row's senders as read too", () => {
    const withSender = {
      ...row(2, 200),
      senders: [{ name: "Maya Chen", email: "maya@x.example", unread: true }],
    } as unknown as ThreadSummary;
    const kept = keepReadRows(list([row(1, 300), withSender]), list([row(1, 300)]));
    expect(shown(kept)[1]!.senders.map((s) => s.unread)).toEqual([false]);
  });
});

describe("a saved search for unread mail keeps only what was read", () => {
  it("keeps a row read during the visit and lets an unread one that left go", () => {
    // Row 2 was read here; row 3, still unread, left for another reason
    // (archived from an `in:inbox is:unread` search).
    const prev = list([row(1, 30), row(2, 20, false), row(3, 10)]);
    const next = list([row(1, 30)]);
    expect(ids(keepReadRows(prev, next, true))).toEqual([1, 2]);
    // Unread itself keeps both, as before.
    expect(ids(keepReadRows(prev, next))).toEqual([1, 2, 3]);
  });
});

describe("the kept rows read again with the list", () => {
  const carrying = (data: ListData, asked: number[], rows: ThreadSummary[]): ListData => ({
    ...data,
    pages: data.pages.map((p, i) => (i === 0 ? ({ ...p, kept: { asked, rows } } as KeptPage) : p)),
  });

  it("take the cache's copy, drop one not returned, and keep a row read since as it is", () => {
    const prev = list([row(4, 400, false), row(3, 300, false), row(2, 200, false), row(1, 100)]);
    const starred = { ...row(4, 400, false), starred: true };
    // 4 and 3 were asked for; 2 was read after the list asked.
    const next = keepReadRows(prev, carrying(list([row(1, 100)]), [4, 3], [starred]));
    expect(shown(next).map((t) => [t.id, t.starred])).toEqual([
      [4, true],
      [2, false],
      [1, false],
    ]);
  });

  it("aren't stored, on a first load either", () => {
    const first = keepReadRows(undefined, carrying(list([row(1, 100)]), [], []));
    expect(first.pages.some((p) => "kept" in p)).toBe(false);
  });

  it("keep the sign-in code a row showed while it has the same emails, never in Spam", () => {
    const coded = (id: number, at: number) =>
      ({ ...row(id, at, false), signInCode: "123456" }) as ThreadSummary;
    const prev = list([coded(4, 400), coded(3, 300), coded(2, 200), row(1, 100)]);
    const asIs = { ...coded(4, 400), signInCode: null };
    // A reply at the same moment as the newest email: one more email.
    const replied = { ...coded(3, 300), signInCode: null, messageCount: 2 };
    const spam = { ...coded(2, 200), signInCode: null, inSpam: true };
    const next = keepReadRows(
      prev,
      carrying(list([row(1, 100)]), [4, 3, 2], [asIs, replied, spam]),
    );
    expect(shown(next).map((t) => [t.id, t.signInCode])).toEqual([
      [4, "123456"],
      [3, null],
      [2, null],
      [1, null],
    ]);
  });
});

describe("a refused Mark unread on a kept row, in a saved search for unread mail", () => {
  // Code review: the cached row still looked unread, so it wasn't asked
  // for; the cache had put it back to read, so the search didn't list it,
  // and the saved search dropped it as one that left while unread.
  it("keeps the row, read, once the list is read again", async () => {
    const prev = list([row(2, 200), row(1, 100)]);
    const cache = new Map([[2, row(2, 200, false)]]);
    const first = await withKept({ threads: [], nextCursor: null }, prev, (wanted) =>
      Promise.resolve(wanted.flatMap((id) => (cache.has(id) ? [cache.get(id)!] : []))),
    );
    const next = keepReadRows(
      prev,
      { pages: [{ ...first, threads: [row(1, 100)] }], pageParams: [null] },
      true,
    );
    expect(shown(next).map((t) => [t.id, t.unread])).toEqual([
      [2, false],
      [1, true],
    ]);
  });
});

describe("a first page asks for every row its cached list holds", () => {
  const page: ThreadPage = { threads: [row(1, 100)], nextCursor: null };

  it("read or unread, and carries what comes back", async () => {
    const asked: number[][] = [];
    const ask = (wanted: number[]) => {
      asked.push(wanted);
      return Promise.resolve([row(3, 300, false)]);
    };
    const cached = list([row(3, 300, false), row(2, 200)], [row(1, 100)]);
    const first = await withKept(page, cached, ask as never);
    expect(asked).toEqual([[3, 2, 1]]);
    expect(first.kept).toEqual({ asked: [3, 2, 1], rows: [row(3, 300, false)] });
  });

  it("asks nothing on a first load", async () => {
    const ask = () => Promise.reject(new Error("asked"));
    expect(await withKept(page, undefined, ask)).toBe(page);
  });
});
