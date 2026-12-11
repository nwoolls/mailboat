import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const openAtLogin = vi.fn();
vi.mock("../../platform/tauri/bindings", () => ({
  commands: { openAtLogin: () => openAtLogin() },
}));
vi.mock("../../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<unknown>) => p,
}));

const { useOpenAtLogin } = await import("./queries");

describe("useOpenAtLogin", () => {
  it("reads the system again when the window comes back to the front", async () => {
    // Approved in System Settings while the window was in the background.
    openAtLogin.mockResolvedValueOnce({ kind: "needsApproval" });
    openAtLogin.mockResolvedValueOnce({ kind: "on" });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useOpenAtLogin(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ kind: "needsApproval" }));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(result.current.data).toEqual({ kind: "on" }));
  });
});
