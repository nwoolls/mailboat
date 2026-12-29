import { describe, expect, it } from "vitest";
import { AccountQueue, byAccount } from "./accountQueue";

/** A promise the test settles by hand. */
function held<T = null>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("AccountQueue", () => {
  it("runs one account's work in order, each after the last has settled", async () => {
    const queue = new AccountQueue();
    const first = held();
    const started: string[] = [];
    const a = queue.run(1, () => {
      started.push("first");
      return first.promise;
    });
    const b = queue.run(1, async () => {
      started.push("second");
      return null;
    });
    await tick();
    expect(started).toEqual(["first"]);
    first.resolve(null);
    await Promise.all([a, b]);
    expect(started).toEqual(["first", "second"]);
  });

  it("goes on after a failure, and the failure reaches its own caller only", async () => {
    const queue = new AccountQueue();
    const a = queue.run(1, () => Promise.reject(new Error("refused")));
    const b = queue.run(1, async () => "next");
    await expect(a).rejects.toThrow("refused");
    await expect(b).resolves.toBe("next");
  });

  it("doesn't make one account wait on another", async () => {
    const queue = new AccountQueue();
    const slow = held();
    const started: number[] = [];
    void queue.run(1, () => {
      started.push(1);
      return slow.promise;
    });
    await queue.run(2, async () => {
      started.push(2);
      return null;
    });
    expect(started).toEqual([1, 2]);
    slow.resolve(null);
  });

  it("is busy until every account's work has settled, and says so before the caller hears", async () => {
    const queue = new AccountQueue();
    expect(queue.busy()).toBe(false);
    const one = held();
    const two = held();
    const seen: boolean[] = [];
    const a = queue.run(1, () => one.promise).then(() => seen.push(queue.busy()));
    const b = queue.run(2, () => two.promise).then(() => seen.push(queue.busy()));
    expect(queue.busy()).toBe(true);
    one.resolve(null);
    await a;
    two.resolve(null);
    await b;
    expect(seen).toEqual([true, false]);
  });

  it("says what an account waits for, work of an unknown account included", async () => {
    const queue = new AccountQueue();
    const one = held();
    const unknown = held();
    void queue.run(1, () => one.promise);
    expect(queue.pending(2)).toBeUndefined();
    void queue.run(null, () => unknown.promise);
    expect(queue.pending(2)).toBeDefined();
    one.resolve(null);
    unknown.resolve(null);
    await queue.pending(1);
    await queue.pending(1);
    expect(queue.pending(1)).toBeUndefined();
  });
});

describe("byAccount", () => {
  it("groups ids by account in order, unknown ones under null", () => {
    const accounts: Record<number, number> = { 10: 1, 11: 2, 12: 1 };
    const groups = byAccount([10, 11, 12, 13], (id) => accounts[id]);
    expect([...groups]).toEqual([
      [1, [10, 12]],
      [2, [11]],
      [null, [13]],
    ]);
  });
});
