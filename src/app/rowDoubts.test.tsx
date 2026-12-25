import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageId, ThreadId, ThreadsChanged } from "../platform/tauri/bindings";

// What Rust answers a change to conversations; each test sets its own.
let answer: ThreadsChanged;
vi.mock("../platform/tauri/bindings", () => ({
  commands: new Proxy(
    {},
    {
      get: (_target, name: string) => () =>
        Promise.resolve({ status: "ok", data: name.startsWith("threadsSet") ? answer : null }),
    },
  ),
  events: {},
}));

const { createQueryClient } = await import("./queryClient");
const { useThreadAction } = await import("../features/mailbox/ui/useThreadAction");
const { useEmailChange } = await import("../features/reader/ui/useEmailChange");
const { mailChanges } = await import("../features/mailbox/model/accountQueue");
const { rowDoubts } = await import("../features/mailbox/model/rowDoubts");

const [one, two] = [1 as ThreadId, 2 as ThreadId];
const archive = { kind: "archive", archived: true } as const;

/**
 * What the hooks that send changes tell `rowDoubts`, while another
 * account's change keeps the lists from being read again.
 */
describe("the rows doubted after a change", () => {
  let release: () => void;
  beforeEach(() => {
    answer = { changed: [one, two], refused: [], error: null, labels: [], moved: [] };
    void mailChanges.run(99, () => new Promise<void>((done) => (release = done)));
  });
  afterEach(async () => {
    release();
    await waitFor(() => expect(mailChanges.busy()).toBe(false));
    rowDoubts.readingAgain()();
  });

  function hooks() {
    const client = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(() => ({ action: useThreadAction(), email: useEmailChange() }), { wrapper })
      .result;
  }

  it("none, once Gmail took it", async () => {
    const result = hooks();
    await act(() => result.current.action.mutateAsync({ ids: [one, two], action: archive }));
    expect(rowDoubts.about(one, "archive")).toBe(false);
  });

  it("the one Gmail refused", async () => {
    answer = {
      ...answer,
      changed: [one],
      refused: [two],
      error: { kind: "network", message: "Gmail refused the change" },
    };
    const result = hooks();
    await act(() => result.current.action.mutateAsync({ ids: [one, two], action: archive }));
    expect(rowDoubts.about(one, "archive")).toBe(false);
    expect(rowDoubts.about(two, "archive")).toBe(true);
  });

  it("those an early Undo took back", async () => {
    const result = hooks();
    await act(() =>
      result.current.action.mutateAsync({
        ids: [one, two],
        action: archive,
        undoPressed: () => true,
      }),
    );
    expect(rowDoubts.about(one, "archive")).toBe(true);
    expect(rowDoubts.about(two, "archive")).toBe(true);
  });

  it("those an Undo of a move put back", async () => {
    const to = {
      id: 2,
      accountId: 1,
      gmailLabelId: "Label_2",
      name: "Travel",
      kind: "user" as const,
      colorBg: null,
      colorFg: null,
      sidebar: "show" as const,
      onConversations: true,
    };
    const result = hooks();
    await act(() =>
      result.current.action.mutateAsync({
        ids: [one],
        action: { kind: "move", to, keep: [], fromSpamTrash: false },
        undoMove: [{ account: 1, thread: 1, gmailMessageId: "m1", added: [], removed: ["INBOX"] }],
      }),
    );
    expect(rowDoubts.about(one, "mute")).toBe(true);
  });

  it("the one whose email changed, in what that change shows in", async () => {
    const result = hooks();
    await act(() =>
      result.current.email.mutateAsync({
        threadId: one,
        change: { kind: "read", ids: [7 as MessageId], read: true },
      }),
    );
    expect(rowDoubts.about(one, "read")).toBe(true);
    expect(rowDoubts.about(one, "archive")).toBe(false);
  });
});
