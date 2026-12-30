import { onlineManager, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AccountId,
  Label,
  MessageId,
  OlderLoaded,
  ThreadId,
  ThreadsChanged,
} from "../platform/tauri/bindings";

// What each command the tests reach answers, as Rust would on success.
const answers: Record<string, unknown> = {
  threadsSetTrashed: {
    changed: [1],
    refused: [],
    error: null,
    before: [],
    labels: [],
    moved: [],
  } satisfies ThreadsChanged,
  threadsSetArchived: {
    changed: [1],
    refused: [],
    error: null,
    before: [],
    labels: [],
    moved: [],
  } satisfies ThreadsChanged,
  threadsMoveToLabel: {
    changed: [1],
    refused: [],
    error: null,
    before: [],
    labels: [],
    moved: [
      { account: 1, thread: 1, gmailMessageId: "m1", added: ["Label_2"], removed: ["INBOX"] },
    ],
  } satisfies ThreadsChanged,
  threadsChangeLabels: {
    changed: [1],
    refused: [],
    error: null,
    before: [],
    labels: [{ thread: 1, label: 2, added: true, messages: [11], alreadyOn: false }],
    moved: [],
  } satisfies ThreadsChanged,
  messagesChangeLabels: null,
  threadsUndoMove: null,
  messagesSetRead: null,
  threadsLoadOlder: { added: 0, exhausted: true, failed: 0 } satisfies OlderLoaded,
  cacheClear: null,
  accountRemove: { revoked: true },
};
// Commands that fail instead, with the error Rust would give.
const errors: Record<string, { kind: string; message: string }> = {
  threadGet: { kind: "not_found", message: "not found: thread" },
  messageSearchDocument: { kind: "network", message: "could not reach Gmail" },
  messageBcc: { kind: "network", message: "could not reach Gmail" },
};
const called = vi.fn();
vi.mock("../platform/tauri/bindings", () => ({
  commands: new Proxy(
    {},
    {
      get:
        (_target, name: string) =>
        (...args: unknown[]) => {
          called(name, ...args);
          const error = errors[name];
          if (error) return Promise.resolve({ status: "error", error });
          return Promise.resolve({ status: "ok", data: answers[name] ?? null });
        },
    },
  ),
  events: new Proxy({}, { get: () => ({ listen: () => Promise.resolve(() => {}) }) }),
}));

// As in the app's window, so queries that run only there (`useThread`) run.
vi.mock("../platform/tauri/ipc", async (original) => ({
  ...(await original<typeof import("../platform/tauri/ipc")>()),
  IS_TAURI: true,
}));

const { createQueryClient } = await import("./queryClient");
const { useThreadAction } = await import("../features/mailbox/ui/useThreadAction");
const { useEmailChange } = await import("../features/reader/ui/useEmailChange");
const { useOlderMail } = await import("../features/mailbox/ui/useOlderMail");
const { ALL_INBOXES } = await import("../features/mailbox/model/views");
const {
  keys,
  searchDocumentQuery,
  useAccounts,
  useClearCache,
  useLicense,
  useMessageBcc,
  useThread,
} = await import("../shared/lib/queries");
const { useRemoveAccount } = await import("../features/accounts/ui/useRemoveAccount");

function wrapper() {
  const client = createQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  onlineManager.setOnline(true);
  called.mockReset();
});

// The app's other mutations run offline (queryClient.test.ts); an action on
// mail waits for the connection instead, so it reaches Gmail once it's back
// rather than failing and being undone, and so does loading older mail,
// which goes on by itself (code review).
describe("mail requests while the computer is offline", () => {
  it("a conversation's action waits for the connection, then goes", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThreadAction(), { wrapper: wrapper() });
    act(() =>
      result.current.mutate({ ids: [1 as ThreadId], action: { kind: "archive", archived: true } }),
    );
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(called).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(called).toHaveBeenCalledWith("threadsSetArchived", [1], true);
  });

  it("an action's check waits for the connection too, and can stop it", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThreadAction(), { wrapper: wrapper() });
    const check = vi.fn(() => Promise.reject(new Error("a new email came in")));
    act(() =>
      result.current.mutate({
        ids: [1 as ThreadId],
        action: { kind: "archive", archived: true },
        check,
      }),
    );
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(check).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.error?.message).toBe("a new email came in"));
    expect(called).not.toHaveBeenCalledWith("threadsSetArchived", [1], true);
  });

  // Independent review: Undo ran after the second move, and put the
  // conversation back in the Inbox.
  it("a move, its Undo and a second move go in that order", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThreadAction(), { wrapper: wrapper() });
    const to = (id: number): Label => ({
      id,
      accountId: 1,
      gmailLabelId: `Label_${id}`,
      name: `Label ${id}`,
      kind: "user",
      colorBg: null,
      colorFg: null,
      sidebar: "show",
      onConversations: true,
    });
    const ids = [1 as ThreadId];
    let pressed = false;
    act(() => {
      result.current.mutate({
        ids,
        action: { kind: "move", to: to(2), keep: [], fromSpamTrash: false },
        undoPressed: () => pressed,
      });
      pressed = true;
      result.current.mutate({
        ids,
        action: { kind: "move", to: to(3), keep: [], fromSpamTrash: false },
      });
    });
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(called).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(called.mock.calls.map(([name, , label]) => [name, label])).toEqual([
      ["threadsMoveToLabel", 2],
      ["threadsUndoMove", undefined],
      ["threadsMoveToLabel", 3],
    ]);
  });

  // The same for the actions whose Undo is the inverse, and for labels,
  // whose Undo names the emails that changed.
  it("an action, its Undo and the action again go in that order", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThreadAction(), { wrapper: wrapper() });
    const label: Label = {
      id: 2,
      accountId: 1,
      gmailLabelId: "Label_2",
      name: "Label 2",
      kind: "user",
      colorBg: null,
      colorFg: null,
      sidebar: "show",
      onConversations: true,
    };
    const ids = [1 as ThreadId];
    const pressed = () => true;
    act(() => {
      const archive = { kind: "archive", archived: true } as const;
      const add = { kind: "labels" as const, add: [label], remove: [] };
      result.current.mutate({ ids, action: archive, undoPressed: pressed });
      result.current.mutate({ ids, action: archive });
      result.current.mutate({ ids, action: add, undoPressed: pressed });
      result.current.mutate({ ids, action: add });
    });
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(called.mock.calls).toEqual([
      ["threadsSetArchived", [1], true],
      ["threadsSetArchived", [1], false],
      ["threadsSetArchived", [1], true],
      ["threadsChangeLabels", [1], [2], []],
      ["messagesChangeLabels", [11], [], [2]],
      ["threadsChangeLabels", [1], [2], []],
    ]);
  });

  // Code review: the Undo puts it back in the Trash, whose images follow
  // stricter rules, so an email's first read, begun under the Inbox's rule,
  // is dropped even when it answers last.
  it("Undo of Move to Inbox, back to the Trash, reads an email being opened again", async () => {
    const client = createQueryClient();
    const reads: ((rule: string) => void)[] = [];
    const { result } = renderHook(
      () => ({
        action: useThreadAction(),
        email: useQuery({
          queryKey: keys.message(7 as MessageId),
          queryFn: () => new Promise<string>((done) => reads.push(done)),
          staleTime: Infinity,
        }),
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(reads).toHaveLength(1));
    const id = 1 as ThreadId;
    // Rust had it in the Trash before the move.
    const archived = answers["threadsSetArchived"] as ThreadsChanged;
    const flags = {
      unread: false,
      starred: false,
      inInbox: false,
      inSpam: false,
      muted: false,
      important: false,
    };
    answers["threadsSetArchived"] = {
      ...archived,
      before: [{ thread: id, ...flags, inTrash: true }],
    } satisfies ThreadsChanged;
    await act(() =>
      result.current.action.mutateAsync({
        ids: [id],
        action: { kind: "archive", archived: false },
        undoPressed: () => true,
      }),
    );
    answers["threadsSetArchived"] = archived;
    expect(called).toHaveBeenCalledWith("threadsSetTrashed", [1], true);
    await waitFor(() => expect(reads).toHaveLength(2));
    act(() => {
      reads[1]!("the Trash's rule");
      reads[0]!("the Inbox's rule");
    });
    await waitFor(() => expect(result.current.email.data).toBe("the Trash's rule"));
  });

  it("an email's change waits for the connection, then goes", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useEmailChange(), { wrapper: wrapper() });
    act(() =>
      result.current.mutate({
        threadId: 1 as ThreadId,
        change: { kind: "read", ids: [2 as MessageId], read: true },
      }),
    );
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(called).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(called).toHaveBeenCalledWith("messagesSetRead", [2], true);
  });

  it("loading older mail waits for the connection, then goes", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useOlderMail(ALL_INBOXES), { wrapper: wrapper() });
    act(() => result.current.load());
    await waitFor(() => expect(result.current.status).toBe("loading"));
    // The account list is read from this computer.
    expect(called.mock.calls.filter(([name]) => name !== "accountsList")).toEqual([]);
    act(() => onlineManager.setOnline(true));
    // Gmail said there's nothing older: the list stops asking.
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.status).toBe("idle");
    expect(called).toHaveBeenCalledWith("threadsLoadOlder", ALL_INBOXES.accounts, ALL_INBOXES.view);
  });

  it("nothing older is asked again once the list covers another account", async () => {
    const two = (inAll: boolean) => [
      { id: 1, active: true, inAll: true },
      { id: 2, active: true, inAll },
    ];
    answers.accountsList = two(false);
    const { result } = renderHook(
      () => ({ older: useOlderMail(ALL_INBOXES), accounts: useAccounts() }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.accounts.data).toHaveLength(2));
    act(() => result.current.older.load());
    await waitFor(() => expect(result.current.older.busy).toBe(false));
    expect(result.current.older.available).toBe(false);
    // Back in All accounts (Settings → Accounts).
    answers.accountsList = two(true);
    await act(() => result.current.accounts.refetch());
    await waitFor(() => expect(result.current.older.available).toBe(true));

    // Asked for offline, and left out again before it went.
    act(() => onlineManager.setOnline(false));
    act(() => result.current.older.load());
    answers.accountsList = two(false);
    await act(() => result.current.accounts.refetch());
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.older.busy).toBe(false));
    answers.accountsList = two(true);
    await act(() => result.current.accounts.refetch());
    await waitFor(() => expect(result.current.older.available).toBe(true));
    delete answers.accountsList;
  });
});

// Clearing the cache offline would leave nothing to read until the
// connection is back, and take the conversations a waiting action needs
// (code review), so it refuses before anything is deleted.
describe("clearing the cache", () => {
  it("refuses while the computer is offline, without asking Rust", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useClearCache(), { wrapper: wrapper() });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toMatch(/offline\. Nothing was cleared/);
    expect(called).not.toHaveBeenCalledWith("cacheClear");
  });

  it("says so at once, without reading anything again", async () => {
    onlineManager.setOnline(false);
    // A query shown behind Settings that read once, and whose next read
    // needs Gmail: offline, that read fails and its retry waits for the
    // connection.
    let reads = 0;
    const { result } = renderHook(
      () => ({
        shown: useQuery({
          queryKey: ["original", 1],
          queryFn: () =>
            reads++ === 0 ? Promise.resolve("read") : Promise.reject(new Error("offline")),
          retryDelay: 0,
        }),
        clear: useClearCache(),
      }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.shown.data).toBe("read"));
    act(() => result.current.clear.mutate());
    // Reading everything again would wait on that retry, holding the
    // dialog on "Clearing…" until the connection is back.
    await waitFor(() => expect(result.current.clear.isError).toBe(true));
    expect(reads).toBe(1);
  });

  it("doesn't wait for what's read again after clearing", async () => {
    // A query shown behind Settings whose next read runs as the connection
    // goes: it fails, and its retry waits for the connection.
    let reads = 0;
    const { result } = renderHook(
      () => ({
        shown: useQuery({
          queryKey: ["original", 1],
          queryFn: () => {
            reads += 1;
            if (reads === 1) return Promise.resolve("read");
            // Once: the retry, run when the next test is back online, succeeds.
            if (reads === 2) {
              onlineManager.setOnline(false);
              return Promise.reject(new Error("offline"));
            }
            return Promise.resolve("read again");
          },
          retryDelay: 0,
        }),
        clear: useClearCache(),
      }),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.shown.data).toBe("read"));
    act(() => result.current.clear.mutate());
    await waitFor(() => expect(result.current.clear.isSuccess).toBe(true));
    expect(called).toHaveBeenCalledWith("cacheClear");
    expect(reads).toBe(2);
    // The dialog finished while that read still waits for its retry.
    expect(result.current.shown.isError).toBe(false);
    expect(result.current.shown.data).toBe("read");
  });

  it("clears while online", async () => {
    const { result } = renderHook(() => useClearCache(), { wrapper: wrapper() });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(called).toHaveBeenCalledWith("cacheClear");
  });
});

// The open conversation gone from the cache (cleared, or removed by a sync)
// closes on its not_found error (Shell). Offline, a retry would wait for
// the connection with no error set, and the reader would stay open on it
// (code review), so that error isn't retried.
describe("a conversation gone from the cache", () => {
  it("fails at once while the computer is offline", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThread(1 as ThreadId), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.fetchStatus).toBe("idle");
    expect(called.mock.calls.filter(([name]) => name === "threadGet")).toHaveLength(1);
  });
});

// Details asks Gmail for an older sent email's Bcc. A retry paused offline
// would ask once the connection is back, even after Details had closed
// (review), so a failure isn't retried; opening Details again asks again.
describe("an email's Bcc", () => {
  it("isn't asked after Details close, once the connection is back", async () => {
    onlineManager.setOnline(false);
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useMessageBcc(7 as MessageId, open),
      { wrapper: wrapper(), initialProps: { open: true } },
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.fetchStatus).toBe("idle");
    rerender({ open: false });
    act(() => onlineManager.setOnline(true));
    await new Promise((done) => setTimeout(done, 0));
    expect(result.current.fetchStatus).toBe("idle");
    expect(called.mock.calls.filter(([name]) => name === "messageBcc")).toHaveLength(1);
  });
});

// Settings → Privacy waits for the license, a local read: were its retry to
// wait for the connection, the page would stay blank offline (review).
describe("the license", () => {
  it("is read again after a failure while the computer is offline", async () => {
    onlineManager.setOnline(false);
    errors.licenseStatus = { kind: "database", message: "locked" };
    try {
      const { result } = renderHook(() => useLicense(), { wrapper: wrapper() });
      await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 4000 });
      expect(result.current.fetchStatus).toBe("idle");
      expect(called.mock.calls.filter(([name]) => name === "licenseStatus")).toHaveLength(2);
    } finally {
      delete errors.licenseStatus;
    }
  });
});

// Find reads every email of a conversation: one that isn't downloaded would
// otherwise keep it waiting for the connection, saying nothing (review).
describe("an email's text for Find", () => {
  it("fails at once while the computer is offline", async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    await expect(client.fetchQuery(searchDocumentQuery(7 as MessageId))).rejects.toThrow();
    expect(called.mock.calls.filter(([name]) => name === "messageSearchDocument")).toHaveLength(1);
  });

  it("goes when its account is removed", async () => {
    const client = createQueryClient();
    client.setQueryData(keys.searchDocument(7 as MessageId), "<p>The deposit</p>");
    const { result } = renderHook(() => useRemoveAccount(() => {}), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await act(() => result.current.mutateAsync(1 as AccountId));
    expect(client.getQueryData(keys.searchDocument(7 as MessageId))).toBeUndefined();
  });
});
