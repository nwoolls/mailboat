import {
  onlineManager,
  QueryClientProvider,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "./queryClient";
import { readAgainOnline } from "./readAgainOnline";

const messageOpen = vi.fn();
const vacationList = vi.fn();
vi.mock("../platform/tauri/bindings", () => ({
  commands: {
    messageOpen: (id: number) => messageOpen(id),
    vacationList: () => vacationList(),
  },
  events: {},
}));
vi.mock("../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<unknown>) => p,
}));

const { useOpenedMessage, useVacations } = await import("../shared/lib/queries");

let client: QueryClient;
let stop: () => void;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** A promise and the function that settles it. */
function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("queries read offline are read again once online", () => {
  beforeEach(() => {
    client = createQueryClient();
    stop = readAgainOnline(client);
  });
  afterEach(() => {
    stop();
    client.clear();
    onlineManager.setOnline(true);
    messageOpen.mockReset();
    vacationList.mockReset();
  });

  it("reads an open email again when the connection is back", async () => {
    onlineManager.setOnline(false);
    // Offline: the body is cached, its inline image isn't downloaded yet.
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "placeholder" });
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "image" });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "placeholder" }));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("reads the vacation reply again when the connection is back", async () => {
    onlineManager.setOnline(false);
    vacationList.mockResolvedValueOnce([{ accountId: 1, state: { kind: "unavailable" } }]);
    vacationList.mockResolvedValueOnce([{ accountId: 1, state: { kind: "off" } }]);
    const { result } = renderHook(() => useVacations(), { wrapper });
    await waitFor(() =>
      expect(result.current.data?.[0]?.state).toMatchObject({ kind: "unavailable" }),
    );
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data?.[0]?.state).toMatchObject({ kind: "off" }));
    expect(vacationList).toHaveBeenCalledTimes(2);
  });

  it("reads an email again when it's shown next, if it was left before the connection came back", async () => {
    onlineManager.setOnline(false);
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "placeholder" });
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "image" });
    const first = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(first.result.current.data).toMatchObject({ inline: "placeholder" }));
    first.unmount();
    act(() => onlineManager.setOnline(true));
    // Nothing shows it, so nothing is read yet.
    expect(messageOpen).toHaveBeenCalledTimes(1);
    const again = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(again.result.current.data).toMatchObject({ inline: "image" }));
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("reads an email again when the connection comes back while it's being read", async () => {
    onlineManager.setOnline(false);
    const offlineAnswer = held<unknown>();
    messageOpen.mockReturnValueOnce(offlineAnswer.promise);
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "image" });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(messageOpen).toHaveBeenCalledTimes(1));
    act(() => onlineManager.setOnline(true));
    // The answer started offline arrives after the connection is back.
    act(() => offlineAnswer.resolve({ messageId: 1, inline: "placeholder" }));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("doesn't read twice an email that waited for the connection", async () => {
    onlineManager.setOnline(false);
    // Offline: the body isn't downloaded, so the first call fails and the
    // retry waits for the connection.
    messageOpen.mockImplementation(async () => {
      if (!onlineManager.isOnline()) throw new Error("offline");
      return { messageId: 1, inline: "image" };
    });
    client.setQueryDefaults(["message"], { retryDelay: 0 });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(result.current.fetchStatus).toBe("paused"));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    // A second read would have started with the answer (`readAgainOnline`
    // asks in the same event).
    expect(client.isFetching()).toBe(0);
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("reads an email again when the connection went while it was being read", async () => {
    const answer = held<unknown>();
    messageOpen.mockReturnValueOnce(answer.promise);
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "image" });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(messageOpen).toHaveBeenCalledTimes(1));
    act(() => onlineManager.setOnline(false));
    // The image's download failed with the connection.
    act(() => answer.resolve({ messageId: 1, inline: "placeholder" }));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "placeholder" }));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("doesn't read twice an email whose retry was due as the connection came back", async () => {
    onlineManager.setOnline(false);
    messageOpen.mockImplementation(async () => {
      if (!onlineManager.isOnline()) throw new Error("offline");
      return { messageId: 1, inline: "image" };
    });
    client.setQueryDefaults(["message"], { retryDelay: 100 });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    // Failed once, and back online before the retry.
    await waitFor(() => expect(result.current.failureCount).toBe(1));
    expect(result.current.fetchStatus).toBe("fetching");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    // A second read would have started with the answer.
    expect(client.isFetching()).toBe(0);
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("leaves alone the cache-only queries under an email's key", async () => {
    onlineManager.setOnline(false);
    let reads = 0;
    renderHook(
      () =>
        useQuery({
          queryKey: ["message", "quotePreview", "<p>quoted</p>", 1],
          queryFn: async () => ++reads,
        }),
      { wrapper },
    );
    await waitFor(() => expect(reads).toBe(1));
    act(() => onlineManager.setOnline(true));
    // A read again would have started as the connection came back.
    expect(client.isFetching()).toBe(0);
    expect(reads).toBe(1);
  });

  it("leaves alone what was read online", async () => {
    messageOpen.mockResolvedValue({ messageId: 1, inline: "image" });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper });
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    // A read again would have started as the connection came back.
    expect(client.isFetching()).toBe(0);
    expect(messageOpen).toHaveBeenCalledTimes(1);
  });
});
