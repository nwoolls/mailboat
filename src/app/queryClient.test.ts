import { MutationObserver, onlineManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "./queryClient";

describe("createQueryClient", () => {
  afterEach(() => onlineManager.setOnline(true));

  it("runs a mutation while the computer is offline", async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    let calls = 0;
    const observer = new MutationObserver(client, {
      mutationFn: async () => {
        calls += 1;
        return "saved";
      },
    });
    const done = observer.mutate();
    // Paused, the mutation would never call its function while offline.
    await vi.waitFor(() => expect(calls, "the mutation waited for a network").toBe(1));
    await expect(done).resolves.toBe("saved");
    expect(observer.getCurrentResult().isPaused).toBe(false);
  });
});
