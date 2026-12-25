import { describe, expect, it } from "vitest";
import { RowDoubts } from "./rowDoubts";

describe("RowDoubts", () => {
  it("doubts only the conversations a change is on its way to", () => {
    const doubts = new RowDoubts();
    const change = {};
    doubts.started(change, [1, 2], "archive");
    expect(doubts.about(1, "mute")).toBe(true);
    expect(doubts.about(3, "mute")).toBe(false);
    doubts.settled(change, []);
    expect(doubts.about(1, "mute")).toBe(false);
  });

  it("doubts only the part of a conversation the change shows in", () => {
    const doubts = new RowDoubts();
    doubts.started({}, [1], "read");
    doubts.started({}, [2], "trash");
    // Opening a conversation marks it read, which doesn't move it.
    expect(doubts.about(1, "mute")).toBe(false);
    expect(doubts.about(1, "read")).toBe(true);
    expect(doubts.about(2, "archive")).toBe(true);
    expect(doubts.about(2, "star")).toBe(false);
  });

  it("doubts a refused conversation until the lists are read again", () => {
    const doubts = new RowDoubts();
    const change = {};
    doubts.started(change, [1, 2], "archive");
    doubts.settled(change, [2]);
    expect(doubts.about(1, "archive")).toBe(false);
    expect(doubts.about(2, "archive")).toBe(true);
    const read = doubts.readingAgain();
    expect(doubts.about(2, "archive")).toBe(true);
    read();
    expect(doubts.about(2, "archive")).toBe(false);
  });

  it("goes on doubting it when a new change cancels that reading", () => {
    const doubts = new RowDoubts();
    const change = {};
    doubts.started(change, [1], "archive");
    doubts.settled(change, [1]);
    const canceled = doubts.readingAgain();
    const star = {};
    doubts.started(star, [2], "star");
    canceled();
    expect(doubts.about(1, "mute")).toBe(true);
    doubts.settled(star, []);
    doubts.readingAgain()();
    expect(doubts.about(1, "mute")).toBe(false);
  });

  it("keeps doubting a change still on its way when the lists are read again", () => {
    const doubts = new RowDoubts();
    // Offline, a change waits outside the queue, so the lists can be read.
    doubts.started({}, [1], "archive");
    doubts.readingAgain()();
    expect(doubts.about(1, "archive")).toBe(true);
  });
});
