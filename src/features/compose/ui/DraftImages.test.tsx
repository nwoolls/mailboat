import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const draftImageRule = vi.fn();
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: { draftImageRule: (...args: unknown[]) => draftImageRule(...args) },
}));
vi.mock("../../../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<{ status: string; data?: unknown; error?: unknown }>) => {
    const r = await p;
    if (r.status === "ok") return r.data;
    throw r.error;
  },
}));

const { useDraftImageGate } = await import("./DraftImages");

const loads = { policy: "loadedByDefault", sender: null };

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () => useDraftImageGate({ resumedFrom: 1, accountId: 1, inReplyTo: "<a@x.example>" }),
    { wrapper },
  );
  return { qc, gate: () => result.current.gate! };
}

/** Whether a newly sorted remote image would show now. */
const newImageShows = (gate: ReturnType<ReturnType<typeof setup>["gate"]>) =>
  // `holding` is private: read through what a new image would show.
  (gate as unknown as { holding: boolean }).holding === false && gate.allows === true;

describe("useDraftImageGate", () => {
  it("ends the hold on an answer equal to the last one", async () => {
    draftImageRule.mockResolvedValue({ status: "ok", data: loads });
    const { qc, gate } = setup();
    await waitFor(() => expect(newImageShows(gate())).toBe(true));
    await qc.invalidateQueries({ queryKey: ["message", "imageRule"] });
    await waitFor(() => expect(draftImageRule).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(newImageShows(gate())).toBe(true));
  });

  it("stays held when reading the rule again fails", async () => {
    draftImageRule.mockReset();
    draftImageRule.mockResolvedValueOnce({ status: "ok", data: loads });
    draftImageRule.mockResolvedValueOnce({ status: "error", error: { kind: "db" } });
    const { qc, gate } = setup();
    await waitFor(() => expect(newImageShows(gate())).toBe(true));
    await qc.invalidateQueries({ queryKey: ["message", "imageRule"] });
    await waitFor(() => expect(draftImageRule).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(qc.getQueryState(["message", "imageRule", 1, "<a@x.example>"])?.status).toBe("error"),
    );
    expect(newImageShows(gate())).toBe(false);
  });
});
