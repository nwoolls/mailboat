import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "../../app/queryClient";

const messageOpen = vi.fn();
const vacationList = vi.fn();
vi.mock("../../platform/tauri/bindings", () => ({
  commands: {
    messageOpen: (id: number) => messageOpen(id),
    vacationList: () => vacationList(),
  },
  events: {},
}));
vi.mock("../../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<unknown>) => p,
}));

const { useOpenedMessage, useVacations } = await import("./queries");

function wrapper() {
  const qc = createQueryClient();
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

describe("queries that ask Gmail, opened offline", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    messageOpen.mockReset();
    vacationList.mockReset();
  });

  it("reads an email again when the connection is back", async () => {
    onlineManager.setOnline(false);
    // Offline: the body is cached, its inline image isn't downloaded yet.
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "placeholder" });
    messageOpen.mockResolvedValueOnce({ messageId: 1, inline: "image" });
    const { result } = renderHook(() => useOpenedMessage(1 as never), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "placeholder" }));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data).toMatchObject({ inline: "image" }));
    expect(messageOpen).toHaveBeenCalledTimes(2);
  });

  it("reads the vacation reply again when the connection is back", async () => {
    onlineManager.setOnline(false);
    vacationList.mockResolvedValueOnce([{ accountId: 1, state: { kind: "unavailable" } }]);
    vacationList.mockResolvedValueOnce([{ accountId: 1, state: { kind: "off" } }]);
    const { result } = renderHook(() => useVacations(), { wrapper: wrapper() });
    await waitFor(() =>
      expect(result.current.data?.[0]?.state).toMatchObject({ kind: "unavailable" }),
    );
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(result.current.data?.[0]?.state).toMatchObject({ kind: "off" }));
    expect(vacationList).toHaveBeenCalledTimes(2);
  });
});
