import type {
  AccountFilter,
  MailView,
  Nudge,
  NudgeCount,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import { nudgeKey } from "../../../shared/lib/dismissedNudges";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Which count a view goes by, for To Reply and Waiting; null for the rest. */
function countKey(view: MailView): "reply" | "waiting" | null {
  if (view.kind === "toReply") return "reply";
  if (view.kind === "waiting") return "waiting";
  return null;
}

/**
 * Whether the sidebar and the palette leave a view out: To Reply and
 * Waiting, while nothing is in them for these accounts (owner, 2026-12-28).
 */
export function nudgeViewHidden(
  counts: NudgeCount[],
  view: MailView,
  accounts: AccountFilter,
): boolean {
  const key = countKey(view);
  if (key === null) return false;
  return !counts.some(
    (c) => c[key] > 0 && (accounts.kind === "all" || accounts.ids.includes(c.accountId)),
  );
}

/** "Received 3 days ago" or "Sent 5 days ago", in whole days. */
export function nudgeDate(nudge: Nudge, now: number = Date.now()): string {
  const days = Math.max(1, Math.floor((now - nudge.at) / DAY_MS));
  const verb = nudge.kind === "reply" ? "Received" : "Sent";
  return `${verb} ${days} ${days === 1 ? "day" : "days"} ago`;
}

/** What a row shows of its nudge in this view. */
export type RowNudge = {
  /** The gray "Needs reply", in the Inbox. */
  mark: boolean;
  /** In place of the row's date, in To Reply and Waiting. */
  date: string | null;
};

export function rowNudge(
  thread: Pick<ThreadSummary, "nudge">,
  view: MailView,
  now?: number,
): RowNudge {
  const { nudge } = thread;
  const inbox = view.kind === "inboxCategory" || (view.kind === "system" && view.label === "inbox");
  return {
    mark: inbox && nudge?.kind === "reply",
    date: nudge && countKey(view) === nudge.kind ? nudgeDate(nudge, now) : null,
  };
}

/** The line above an open conversation, its button, and what the toast says. */
export function nudgeWords(nudge: Nudge, now?: number) {
  return nudge.kind === "reply"
    ? {
        line: `Needs a reply. ${nudgeDate(nudge, now)}.`,
        dismiss: "No reply needed",
        dismissed: "Marked as no reply needed",
      }
    : {
        line: `No answer yet. ${nudgeDate(nudge, now)}.`,
        dismiss: "Stop waiting",
        dismissed: "Stopped waiting",
      };
}

/**
 * A list's rows without the nudges just dismissed: unmarked, and gone from
 * To Reply and Waiting. The same rows when none was, so nothing redraws.
 */
export function withoutDismissed(
  threads: ThreadSummary[],
  dismissed: ReadonlySet<string>,
  view: MailView,
): ThreadSummary[] {
  const gone = (t: ThreadSummary) => t.nudge != null && dismissed.has(nudgeKey(t.nudge));
  if (!threads.some((t) => gone(t))) return threads;
  return countKey(view) === null
    ? threads.map((t) => (gone(t) ? { ...t, nudge: null } : t))
    : threads.filter((t) => !gone(t));
}
