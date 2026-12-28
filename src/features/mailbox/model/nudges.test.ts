import { expect, it } from "vitest";
import type { MailView, Nudge, NudgeCount, ThreadSummary } from "../../../platform/tauri/bindings";
import { nudgeDate, nudgeViewHidden, nudgeWords, rowNudge, withNudge } from "./nudges";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const reply: Nudge = { kind: "reply", messageId: 1, at: NOW - 3.9 * DAY };
const waiting: Nudge = { kind: "waiting", messageId: 2, at: NOW - 5 * DAY };
const INBOX: MailView = { kind: "system", label: "inbox" };

it("counts whole days", () => {
  expect(nudgeDate(reply, NOW)).toBe("Received 3 days ago");
  expect(nudgeDate(waiting, NOW)).toBe("Sent 5 days ago");
  expect(nudgeDate({ ...waiting, at: NOW }, NOW)).toBe("Sent 1 day ago");
});

it("hides To Reply and Waiting while they're empty, and no other view", () => {
  const counts: NudgeCount[] = [{ accountId: 2, reply: 1, waiting: 0 }];
  const only = (id: number) => ({ kind: "only" as const, ids: [id] });
  expect(nudgeViewHidden(counts, { kind: "toReply" }, { kind: "all" })).toBe(false);
  expect(nudgeViewHidden(counts, { kind: "toReply" }, only(2))).toBe(false);
  expect(nudgeViewHidden(counts, { kind: "toReply" }, only(1))).toBe(true);
  expect(nudgeViewHidden(counts, { kind: "waiting" }, { kind: "all" })).toBe(true);
  expect(nudgeViewHidden([], INBOX, { kind: "all" })).toBe(false);
});

it("marks only mail to reply to in the Inbox, and dates rows in their own view", () => {
  expect(rowNudge({ nudge: reply }, INBOX, NOW)).toEqual({ mark: true, date: null });
  expect(rowNudge({ nudge: reply }, { kind: "inboxCategory", category: "primary" }, NOW).mark).toBe(
    true,
  );
  expect(rowNudge({ nudge: waiting }, INBOX, NOW)).toEqual({ mark: false, date: null });
  expect(rowNudge({ nudge: null }, INBOX, NOW)).toEqual({ mark: false, date: null });
  expect(rowNudge({ nudge: reply }, { kind: "allMail" }, NOW).mark).toBe(false);
  expect(rowNudge({ nudge: reply }, { kind: "toReply" }, NOW).date).toBe("Received 3 days ago");
  expect(rowNudge({ nudge: waiting }, { kind: "waiting" }, NOW).date).toBe("Sent 5 days ago");
});

it("says what waits above the conversation", () => {
  expect(nudgeWords(reply, NOW).line).toBe("Needs a reply. Received 3 days ago.");
  expect(nudgeWords(waiting, NOW).line).toBe("No answer yet. Sent 5 days ago.");
});

it("changes a dismissed conversation's rows, and drops it from its own view", () => {
  const row = (id: number, nudge: Nudge | null) => ({ id, nudge }) as ThreadSummary;
  const data = {
    pageParams: [null],
    pages: [{ threads: [row(1, reply), row(2, waiting)], nextCursor: null }],
  };
  const rows = (view: MailView, nudge: Nudge | null) =>
    withNudge(data, 1, nudge, view)!.pages[0]!.threads.map((t) => [t.id, t.nudge]);
  expect(rows(INBOX, null)).toEqual([
    [1, null],
    [2, waiting],
  ]);
  expect(rows({ kind: "toReply" }, null)).toEqual([[2, waiting]]);
  expect(rows(INBOX, reply)[0]).toEqual([1, reply]);
  // Untouched, and so not drawn again, when it isn't in the list.
  expect(withNudge(data, 3, null, INBOX)).toBe(data);
});
