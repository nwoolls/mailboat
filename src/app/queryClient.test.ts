import { MutationObserver, onlineManager, QueryObserver } from "@tanstack/react-query";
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

  it("reads a query while the computer is offline", async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    let calls = 0;
    const observer = new QueryObserver(client, {
      queryKey: ["local"],
      queryFn: async () => {
        calls += 1;
        return "from the cache";
      },
    });
    const stop = observer.subscribe(() => {});
    try {
      // Paused, the query would never call its function while offline.
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().data, "the query waited for a network").toBe(
          "from the cache",
        ),
      );
      expect(calls).toBe(1);
    } finally {
      stop();
    }
  });

  it("waits for the connection before retrying a query that failed offline", async () => {
    onlineManager.setOnline(false);
    const client = createQueryClient();
    let calls = 0;
    const observer = new QueryObserver(client, {
      queryKey: ["gmail"],
      queryFn: async () => {
        calls += 1;
        if (!onlineManager.isOnline()) throw new Error("offline");
        return "from Gmail";
      },
      retryDelay: 0,
    });
    // Mounted, as `QueryClientProvider` does, so it hears the connection
    // come back.
    client.mount();
    const stop = observer.subscribe(() => {});
    try {
      await vi.waitFor(() =>
        expect(observer.getCurrentResult().fetchStatus, "the retry didn't wait").toBe("paused"),
      );
      expect(calls).toBe(1);
      expect(observer.getCurrentResult().isError).toBe(false);
      onlineManager.setOnline(true);
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe("from Gmail"));
      expect(calls).toBe(2);
    } finally {
      stop();
      client.unmount();
    }
  });
});
