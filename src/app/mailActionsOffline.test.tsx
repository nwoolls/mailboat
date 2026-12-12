import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageId, ThreadId } from "../platform/tauri/bindings";

// Every command is a spy: these tests only check when a request leaves for
// Rust. It answers, so the account queue the actions share moves on.
const called = vi.fn();
vi.mock("../platform/tauri/bindings", () => ({
  commands: new Proxy(
    {},
    {
      get:
        (_target, name) =>
        (...args: unknown[]) => {
          called(name, ...args);
          return Promise.resolve({ status: "ok", data: null });
        },
    },
  ),
}));

const { createQueryClient } = await import("./queryClient");
const { useThreadAction } = await import("../features/mailbox/ui/useThreadAction");
const { useEmailChange } = await import("../features/reader/ui/useEmailChange");
const { useOlderMail } = await import("../features/mailbox/ui/useOlderMail");
const { ALL_INBOXES } = await import("../features/mailbox/model/views");

function wrapper() {
  const client = createQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

// The app's other mutations run offline (queryClient.test.ts); an action on
// mail waits for the connection instead, so it reaches Gmail once it's back
// rather than failing and being undone, and so does loading older mail,
// which goes on by itself (code review).
describe("mail requests while the computer is offline", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    called.mockReset();
  });

  it("a conversation's action waits for the connection, then goes", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useThreadAction(), { wrapper: wrapper() });
    act(() =>
      result.current.mutate({ ids: [1 as ThreadId], action: { kind: "archive", archived: true } }),
    );
    await waitFor(() => expect(result.current.isPaused).toBe(true));
    expect(called).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(called).toHaveBeenCalled());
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
    await waitFor(() => expect(called).toHaveBeenCalledWith("messagesSetRead", [2], true));
  });

  it("loading older mail waits for the connection, then goes", async () => {
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useOlderMail(ALL_INBOXES), { wrapper: wrapper() });
    act(() => result.current.load());
    await waitFor(() => expect(result.current.status).toBe("loading"));
    expect(called).not.toHaveBeenCalled();
    act(() => onlineManager.setOnline(true));
    await waitFor(() =>
      expect(called).toHaveBeenCalledWith("threadsLoadOlder", expect.anything(), expect.anything()),
    );
  });
});
