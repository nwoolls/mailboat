import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { mailChanges } from "../../features/mailbox/model/accountQueue";
import { rowDoubts } from "../../features/mailbox/model/rowDoubts";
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

  it("doesn't fail someone waiting for that first read", async () => {
    const qc = new QueryClient();
    const answers = [held<string>(), held<string>()];
    let reads = 0;
    const queryFn = () => answers[reads++]!.promise;
    const unsubscribe = new QueryObserver(qc, { queryKey: ["thread", 7], queryFn }).subscribe(
      () => {},
    );
    // Reply reads the conversation it answers, while the first read is on
    // its way.
    const reply = qc.fetchQuery({ queryKey: ["thread", 7], queryFn });
    readAgainWhenIdle(qc);
    answers[0]!.resolve("first");
    await expect(reply).resolves.toBe("first");
    answers[1]?.resolve("again");
    await settled();
    expect(reads).toBe(2);
    unsubscribe();
  });

  it("leaves reads alone while a change to mail waits, and reads once it's done", async () => {
    const qc = new QueryClient();
    const answers = [held<string>(), held<string>()];
    let reads = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ["threads", "inbox"],
      queryFn: () => answers[reads++]!.promise,
    });
    const unsubscribe = observer.subscribe(() => {});
    const waiting = held<null>();
    const done = mailChanges.run(1, () => waiting.promise);
    readAgainWhenIdle(qc);
    answers[0]!.resolve("first");
    await settled();
    // The read on its way finished as it was, and nothing was asked again.
    expect(observer.getCurrentResult().data).toBe("first");
    expect(reads).toBe(1);
    waiting.resolve(null);
    await done;
    readAgainWhenIdle(qc);
    answers[1]?.resolve("after the change");
    await settled();
    expect(reads).toBe(2);
    expect(observer.getCurrentResult().data).toBe("after the change");
    unsubscribe();
  });

  it("trusts a refused row again only once the lists have been read", async () => {
    const qc = new QueryClient();
    const answers = [held<string>(), held<string>(), held<string>()];
    let reads = 0;
    const observer = new QueryObserver(qc, {
      queryKey: ["threads", "inbox"],
      queryFn: () => answers[reads++]!.promise,
    });
    const unsubscribe = observer.subscribe(() => {});
    answers[0]!.resolve("first");
    await settled();
    const archive = {};
    rowDoubts.started(archive, [1], "archive");
    rowDoubts.settled(archive, [1]);
    readAgainWhenIdle(qc);
    await settled();
    expect(rowDoubts.about(1, "mute")).toBe(true);
    // A star elsewhere cancels that reading, as `useThreadAction` does, and
    // writes the lists itself.
    const star = {};
    rowDoubts.started(star, [2], "star");
    await qc.cancelQueries({ queryKey: ["threads"] });
    qc.setQueryData(["threads", "inbox"], "starred");
    await settled();
    expect(rowDoubts.about(1, "mute")).toBe(true);
    rowDoubts.settled(star, []);
    readAgainWhenIdle(qc);
    answers[2]!.resolve("after both");
    await settled();
    expect(observer.getCurrentResult().data).toBe("after both");
    expect(rowDoubts.about(1, "mute")).toBe(false);
    unsubscribe();
  });

  it("goes on doubting a refused row when reading the lists fails", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fail = false;
    const unsubscribe = new QueryObserver(qc, {
      queryKey: ["threads", "inbox"],
      queryFn: () => (fail ? Promise.reject(new Error("no")) : Promise.resolve("rows")),
    }).subscribe(() => {});
    await settled();
    const archive = {};
    rowDoubts.started(archive, [1], "archive");
    rowDoubts.settled(archive, [1]);
    fail = true;
    readAgainWhenIdle(qc);
    await settled();
    expect(rowDoubts.about(1, "archive")).toBe(true);
    fail = false;
    readAgainWhenIdle(qc);
    await settled();
    expect(rowDoubts.about(1, "archive")).toBe(false);
    unsubscribe();
  });
});
