import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { mailChanges } from "../../features/mailbox/model/accountQueue";
import { readAgainWhenIdle } from "./queries";

vi.mock("../../platform/tauri/bindings", () => ({ commands: {}, events: {} }));

/** A promise the test settles by hand. */
function held<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("readAgainWhenIdle", () => {
  it("asks again when a list's first read was on its way, rather than keep its old answer", async () => {
    const qc = new QueryClient();
    const answers = [held<string>(), held<string>()];
    let reads = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ["threads", "inbox"],
      queryFn: () => answers[reads++]!.promise,
    });
    const unsubscribe = observer.subscribe(() => {});
    expect(reads).toBe(1);
    // The first read started before the last change reached Rust.
    readAgainWhenIdle(qc);
    await settled();
    answers[0]!.resolve("before the change");
    answers[1]?.resolve("after the change");
    await settled();
    expect(reads).toBe(2);
    expect(observer.getCurrentResult().data).toBe("after the change");
    unsubscribe();
  });

  it("reads nothing while a change to mail waits", async () => {
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const waiting = held<null>();
    const done = mailChanges.run(1, () => waiting.promise);
    readAgainWhenIdle(qc);
    await settled();
    expect(invalidate).not.toHaveBeenCalled();
    waiting.resolve(null);
    await done;
    readAgainWhenIdle(qc);
    await settled();
    expect(invalidate).toHaveBeenCalled();
  });
});
