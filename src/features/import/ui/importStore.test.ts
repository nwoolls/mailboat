import { describe, expect, it } from "vitest";
import type { ImportProgress } from "../../../platform/tauri/bindings";
import { leftFor, notePace } from "./importStore";

const report = (over: Partial<ImportProgress>): ImportProgress => ({
  id: 1,
  accountId: 1,
  sourceName: "Exported Mail",
  state: "running",
  pauseReason: null,
  pauseDetail: null,
  waiting: false,
  emails: 100,
  done: 0,
  skipped: 0,
  bytes: 100_000_000,
  bytesDone: 0,
  current: null,
  mailboxes: [],
  preparedBytes: 0,
  startedAt: 0,
  finishedAt: null,
  ...over,
});

describe("the time left", () => {
  it("is timed from this run: a pause, a wait or another import starts afresh", () => {
    notePace(report({ bytesDone: 0 }), 0);
    notePace(report({ bytesDone: 50_000_000 }), 60_000);
    // Half in a minute: a minute to go.
    expect(leftFor(report({ bytesDone: 50_000_000 }))).toBe("About a minute left");

    for (const stop of [{ state: "paused" as const }, { waiting: true }, { id: 2 }]) {
      notePace(report({ bytesDone: 0 }), 0);
      notePace(report({ bytesDone: 50_000_000, ...stop }), 60_000);
      // Going again: this run began just now, too soon to tell.
      notePace(report({ bytesDone: 50_000_000 }), 61_000);
      expect(leftFor(report({ bytesDone: 50_000_000 })), JSON.stringify(stop)).toBeNull();
    }
  });
});
