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
  inGmail: 0,
  skipped: 0,
  bytes: 100_000_000,
  bytesDone: 0,
  current: null,
  mailboxes: [],
  preparedBytes: 0,
  prepared: true,
  startedAt: 0,
  finishedAt: null,
  testRun: false,
  ...over,
});

describe("the time left", () => {
  it("is timed from this run: a pause, a wait or another import starts afresh", () => {
    let t = 0;
    for (const stop of [{ state: "paused" as const }, { waiting: true }, { id: 2 }]) {
      // A run of its own: a quarter in a minute, three minutes to go.
      t += 1_000_000;
      notePace(report({ state: "preparing" }), t);
      notePace(report({ bytesDone: 0 }), t);
      notePace(report({ bytesDone: 25_000_000 }), t + 60_000);
      expect(leftFor(report({ bytesDone: 25_000_000 })), JSON.stringify(stop)).toBe(
        "About 3 minutes left",
      );

      notePace(report({ bytesDone: 25_000_000, ...stop }), t + 120_000);
      // Going again, after a long gap: timed from now, not from the start
      // (which would make it look four times slower).
      notePace(report({ bytesDone: 25_000_000 }), t + 600_000);
      notePace(report({ bytesDone: 50_000_000 }), t + 660_000);
      expect(leftFor(report({ bytesDone: 50_000_000 })), JSON.stringify(stop)).toBe(
        "About 2 minutes left",
      );
    }
  });
});
