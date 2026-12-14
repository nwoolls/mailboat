import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { refreshOpenedMessages } from "./refreshMessages";

describe("refreshOpenedMessages", () => {
  it("doesn't keep a first read that began before the setting changed", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let setting = "adapted";
    let releaseFirst: () => void = () => {};
    let calls = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ["message", 1],
      staleTime: Infinity,
      queryFn: ({ signal }) => {
        calls += 1;
        // What Rust read when the request began.
        const read = setting;
        if (calls > 1) return Promise.resolve(read);
        return new Promise<string>((resolve, reject) => {
          releaseFirst = () => resolve(read);
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    // The first read is on its way, holding the old setting.
    expect(calls).toBe(1);
    setting = "original";
    await refreshOpenedMessages(qc);
    releaseFirst();
    await qc.getQueryCache().find({ queryKey: ["message", 1] })?.promise;
    expect(qc.getQueryData(["message", 1])).toBe("original");
    unsubscribe();
    qc.clear();
  });

  it('leaves the compose queries under "message" alone', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let quoteReads = 0;
    const quote = new QueryObserver(qc, {
      queryKey: ["message", "quotePreview", "<p>x</p>", 1],
      staleTime: Infinity,
      queryFn: () => Promise.resolve(++quoteReads),
    });
    const unsubscribe = quote.subscribe(() => {});
    await qc.getQueryCache().find({ queryKey: ["message", "quotePreview"] })?.promise;
    expect(quoteReads).toBe(1);
    await refreshOpenedMessages(qc);
    expect(quoteReads).toBe(1);
    expect(qc.getQueryState(["message", "quotePreview", "<p>x</p>", 1])?.isInvalidated).toBe(false);
    unsubscribe();
    qc.clear();
  });
});
