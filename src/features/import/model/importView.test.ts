import { describe, expect, it } from "vitest";
import type { ImportProgress, PreviewMailbox } from "../../../platform/tauri/bindings";
import {
  besideLine,
  copiesLine,
  labelShown,
  leftText,
  mailboxStates,
  pathKey,
  pausedText,
  percent,
  selection,
  selectionLine,
  showsUpload,
  shownMailboxes,
  skipText,
  tabLines,
  timeLeft,
  stillExportingLine,
  tookText,
} from "./importView";

const box = (path: string[], o: Partial<PreviewMailbox> = {}): PreviewMailbox => ({
  path,
  name: path[path.length - 1]!,
  emails: 10,
  bytes: 1_000_000,
  tooLarge: 0,
  nestedLabel: path.length > 1 ? path.slice(1).join("/") : null,
  flatLabel: path.length > 1 ? path[path.length - 1]! : null,
  part: null,
  topInbox: path.length === 1 && path[0] === "Inbox",
  ...o,
});

const progress = (o: Partial<ImportProgress> = {}): ImportProgress => ({
  id: 1,
  accountId: 1,
  sourceName: "Inbox.mbox",
  state: "running",
  pauseReason: null,
  pauseDetail: null,
  waiting: false,
  emails: 1809,
  done: 897,
  inGmail: 897,
  skipped: 1,
  bytes: 3_000_000_000,
  bytesDone: 1_710_000_000,
  current: null,
  mailboxes: [],
  preparedBytes: 0,
  prepared: true,
  startedAt: 0,
  finishedAt: null,
  testRun: false,
  ...o,
});

describe("the label column", () => {
  it("shows the label for the style, and what happens to the top Inbox", () => {
    const fernhill = box(["Inbox", "Clients", "Fernhill"]);
    expect(labelShown(fernhill, "nested", true).text).toBe("Clients/Fernhill");
    expect(labelShown(fernhill, "flat", true).text).toBe("Fernhill");
    const top = box(["Inbox"]);
    expect(labelShown(top, "nested", true)).toEqual({ text: "Inbox", muted: true });
    expect(labelShown(top, "nested", false)).toEqual({ text: "None, archived", muted: true });
    // A part of the Inbox Mail split off goes where the Inbox goes.
    const part = box(["Inbox 2"], { name: "Inbox", part: 2, topInbox: true });
    expect(labelShown(part, "nested", true)).toEqual({ text: "Inbox", muted: true });
  });
});

describe("the lines under the mailboxes", () => {
  it("say how many are still exporting, or are beside the pick", () => {
    expect(stillExportingLine(1)).toBe(
      "Mail is still exporting 1 mailbox. Choose the folder again when it’s done to include it.",
    );
    expect(stillExportingLine(3)).toBe(
      "Mail is still exporting 3 mailboxes. Choose the folder again when it’s done to include them.",
    );
    expect(besideLine(1)).toBe("1 more mailbox is in the same folder.");
    expect(besideLine(1200)).toBe("1,200 more mailboxes are in the same folder.");
  });
});

describe("the chosen mailboxes", () => {
  it("adds up only the chosen ones, with what's too large", () => {
    const preview = {
      name: "Inbox.mbox",
      stillExporting: 0,
      beside: null,
      mailboxes: [
        box(["Inbox"], { emails: 642, bytes: 1_130_000_000 }),
        box(["Inbox", "Travel"], { emails: 88, bytes: 640_000_000, tooLarge: 1 }),
        box(["Inbox", "Receipts"], { emails: 301 }),
      ],
    };
    const chosen = new Set([pathKey(["Inbox"]), pathKey(["Inbox", "Travel"])]);
    const s = selection(preview, chosen);
    expect(s).toEqual({ emails: 730, bytes: 1_770_000_000, tooLarge: 1 });
    expect(selectionLine(s)).toEqual({
      summary: "730 emails · 1.8 GB",
      tooLarge: "1 over 150 MB, will be skipped",
    });
    expect(selectionLine({ emails: 1, bytes: 500, tooLarge: 0 })).toEqual({
      summary: "1 email · 500 B",
      tooLarge: null,
    });
  });
});

describe("progress", () => {
  it("follows the bytes sent", () => {
    expect(percent(progress())).toBe(57);
    expect(percent(progress({ bytes: 0, bytesDone: 0 }))).toBe(0);
  });

  it("times what's left from this run only, once it has ten seconds of it", () => {
    const p = progress({ bytes: 1000, bytesDone: 600 });
    expect(timeLeft(p, null, 60_000)).toBeNull();
    expect(timeLeft(p, { at: 55_000, bytesDone: 500 }, 60_000)).toBeNull();
    // 100 bytes in 60 s, 400 to go: four minutes.
    expect(timeLeft(p, { at: 0, bytesDone: 500 }, 60_000)).toBe("About 4 minutes left");
  });

  it("rounds the time left and the time taken the way people say them", () => {
    expect(leftText(20_000)).toBe("Less than a minute left");
    expect(leftText(70_000)).toBe("About a minute left");
    expect(leftText(25 * 60_000)).toBe("About 25 minutes left");
    expect(leftText(65 * 60_000)).toBe("About an hour left");
    expect(leftText(150 * 60_000)).toBe("About 3 hours left");
    expect(tookText(10_000)).toBe("1 minute");
    expect(tookText(72 * 60_000)).toBe("1 hour 12 minutes");
    expect(tookText(120 * 60_000)).toBe("2 hours");
  });

  it("marks mailboxes done, the first unfinished one uploading, and the rest waiting", () => {
    const m = (emails: number, done: number, skipped = 0) => ({
      path: ["Inbox"],
      label: null,
      emails,
      done,
      skipped,
    });
    const states = (state: ImportProgress["state"]) =>
      mailboxStates([m(5, 5), m(3, 2, 1), m(4, 1), m(2, 0)], state, true).map((r) => r.state);
    expect(states("running")).toEqual(["done", "done", "uploading", "waiting"]);
    expect(states("paused")).toEqual(["done", "done", "waiting", "waiting"]);
  });

  it("marks none done until the export has been read through, paused or not", () => {
    const m = (emails: number) => ({ path: ["Inbox"], label: null, emails, done: 0, skipped: 0 });
    // Counted so far, and not reached yet (no emails counted).
    for (const state of ["preparing", "paused"] as const)
      expect(mailboxStates([m(40), m(0)], state, false).map((r) => r.state)).toEqual([
        "waiting",
        "waiting",
      ]);
    // Read through: an empty mailbox is done.
    expect(mailboxStates([m(40), m(0)], "paused", true).map((r) => r.state)).toEqual([
      "waiting",
      "done",
    ]);
  });
});

describe("the minimized tab", () => {
  it("says how far along it is, and what stopped it", () => {
    expect(tabLines(progress(), "About 25 minutes left")).toEqual({
      title: "Importing · 57%",
      detail: "897 of 1,809 emails · about 25 minutes left",
    });
    expect(tabLines(progress({ waiting: true }), null).title).toBe("Waiting for Gmail");
    expect(tabLines(progress({ state: "paused", pauseReason: "sourceMissing" }), null)).toEqual({
      title: "Import paused",
      detail: "Can’t find Inbox.mbox",
    });
    expect(tabLines(progress({ state: "done", skipped: 4 }), null)).toEqual({
      title: "Import finished",
      detail: "4 emails not imported",
    });
    expect(tabLines(progress({ state: "preparing", preparedBytes: 2_500_000 }), null)).toEqual({
      title: "Reading the export",
      detail: "2.5 MB read",
    });
    expect(tabLines(progress({ testRun: true }), null).title).toBe("Test run · Importing · 57%");
  });
});

describe("why it's paused and why an email was skipped", () => {
  it("says what to do", () => {
    expect(pausedText({ pauseReason: "asked", pauseDetail: null, sourceName: "Inbox.mbox" })).toBe(
      "Paused. Nothing more is sent until you resume.",
    );
    expect(
      pausedText({ pauseReason: "sourceMissing", pauseDetail: null, sourceName: "Inbox.mbox" }),
    ).toContain("Can’t find Inbox.mbox");
    expect(
      pausedText({
        pauseReason: "labelRefused",
        pauseDetail: "Travel: Invalid label name",
        sourceName: "x",
      }),
    ).toContain("Travel: Invalid label name");
  });

  it("gives the size or Gmail's answer", () => {
    expect(skipText("tooLarge", 162_000_000, null)).toEqual({
      why: "Too large: 162 MB",
      more: "Gmail’s limit is 150 MB",
    });
    expect(skipText("refused", 1000, "Invalid message")).toEqual({
      why: "Gmail refused it",
      more: "Gmail’s answer: Invalid message",
    });
  });

  it("says why an email with no sender, or nothing in it, was skipped", () => {
    expect(skipText("noSender", 1000, null)).toEqual({
      why: "No sender",
      more: "Gmail needs a From line to import an email",
    });
    expect(skipText("empty", 0, null)).toEqual({
      why: "Empty",
      more: "The email has nothing in it",
    });
  });
});

describe("copiesLine", () => {
  it("says how many emails Gmail has when some were copies", () => {
    expect(copiesLine({ done: 61, inGmail: 59, testRun: false })).toBe(
      "In Gmail as 59 emails: 2 were copies of another.",
    );
    expect(copiesLine({ done: 1200, inGmail: 1199, testRun: false })).toBe(
      "In Gmail as 1,199 emails: 1 was a copy of another.",
    );
  });
  it("says nothing without copies, or in a test run", () => {
    expect(copiesLine({ done: 61, inGmail: 61, testRun: false })).toBeNull();
    expect(copiesLine({ done: 61, inGmail: 0, testRun: true })).toBeNull();
  });
});

describe("showsUpload", () => {
  it("shows the bar only for an email sent in more than one piece", () => {
    expect(showsUpload(8 * 1024 * 1024)).toBe(false);
    expect(showsUpload(8 * 1024 * 1024 + 1)).toBe(true);
  });
});

describe("shownMailboxes", () => {
  const row = (name: string, state: "done" | "uploading" | "waiting") => ({
    mailbox: { path: ["Inbox", name], label: name, emails: 1, done: 0, skipped: 0 },
    state,
  });
  const rows = [row("A", "done"), row("B", "done"), row("C", "uploading")];
  it("shows every row while done ones aren't hidden", () => {
    expect(shownMailboxes(rows, null).map((r) => [r.mailbox.label, r.leaving])).toEqual([
      ["A", false],
      ["B", false],
      ["C", false],
    ]);
  });
  it("leaves out the ones hidden, and marks one done since as leaving", () => {
    const hidden = new Set([pathKey(["Inbox", "A"])]);
    expect(shownMailboxes(rows, hidden).map((r) => [r.mailbox.label, r.leaving])).toEqual([
      ["B", true],
      ["C", false],
    ]);
  });
});
