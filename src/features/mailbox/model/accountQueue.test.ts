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

  it("keeps a held place: work given to it later runs before work queued after it", async () => {
    const queue = new AccountQueue();
    const first = held();
    const started: string[] = [];
    void queue.run(1, () => {
      started.push("change");
      return first.promise;
    });
    const place = queue.hold(1);
    const later = queue.run(1, async () => {
      started.push("later");
      return null;
    });
    first.resolve(null);
    await tick();
    // Nothing given to the place yet: the later change still waits.
    expect(started).toEqual(["change"]);
    const undo = place.run(async () => {
      started.push("undo");
      return "undone";
    });
    const again = place.run(async () => {
      started.push("undo, part 2");
      return null;
    });
    place.release();
    await expect(undo).resolves.toBe("undone");
    await Promise.all([again, later]);
    expect(started).toEqual(["change", "undo", "undo, part 2", "later"]);
    expect(queue.busy()).toBe(false);
  });

  it("frees a held place that is released with nothing given to it", async () => {
    const queue = new AccountQueue();
    const place = queue.hold(1);
    const later = queue.run(1, async () => "ran");
    await tick();
    expect(queue.busy()).toBe(true);
    place.release();
    await expect(later).resolves.toBe("ran");
  });

  it("goes on past a held place's failed work", async () => {
    const queue = new AccountQueue();
    const place = queue.hold(1);
    const undo = place.run(() => Promise.reject(new Error("refused")));
    const later = queue.run(1, async () => "next");
    place.release();
    await expect(undo).rejects.toThrow("refused");
    await expect(later).resolves.toBe("next");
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
