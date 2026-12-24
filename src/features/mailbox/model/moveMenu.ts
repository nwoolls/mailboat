import type { Label, ThreadSummary } from "../../../platform/tauri/bindings";
import { filterLabels, newLabelName } from "./labelPicker";
import { isMuteLabel, MUTE_LABEL } from "./mute";
import { type ThreadAction, toggleFor } from "./threadActions";

/** A place Move to lists: a label, or Inbox, Spam or Trash. */
export type Place =
  | { kind: "label"; name: string; label: Label }
  | { kind: "system"; name: "Inbox" | "Spam" | "Trash"; action: ThreadAction };

type Rows = Pick<
  ThreadSummary,
  "accountId" | "unread" | "starred" | "inInbox" | "inTrash" | "inSpam"
>[];

/**
 * What Move to lists for these conversations and what's typed. Labels
 * first, without the mute label (a state, not a place) or the one whose
 * view this is; then Inbox, Spam and Trash, each doing what its button
 * does, and only while there's a conversation to move there (the Inbox also
 * when others are in it, though the button would then archive). Labels belong
 * to one account, so conversations of several get none (`spansAccounts`).
 * `fresh` is the name typed when nothing has it: a label to create.
 */
export function moveMenu(
  rows: Rows,
  labels: Label[],
  viewing: Label["id"] | null,
  text: string,
): { labels: Place[]; system: Place[]; fresh: string | null; spansAccounts: boolean } {
  const spansAccounts = new Set(rows.map((t) => t.accountId)).size > 1;
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const all: Place[] = [];
  const add = (name: "Inbox" | "Spam" | "Trash", action: ThreadAction | null) => {
    if (action) all.push({ kind: "system", name, action });
  };
  add("Inbox", rows.some((t) => !t.inInbox) ? { kind: "archive", archived: false } : null);
  const spam = toggleFor("spam", rows);
  add("Spam", spam?.kind === "spam" && spam.spam ? spam : null);
  const trash = toggleFor("trash", rows);
  add("Trash", trash?.kind === "trash" && trash.trashed ? trash : null);
  // Not names for a new label: the places, and the mute label's, which
  // would mute what's moved there.
  const taken = ["inbox", "spam", "trash", MUTE_LABEL.toLowerCase()].includes(
    text.trim().toLowerCase(),
  );
  return {
    spansAccounts,
    labels: spansAccounts
      ? []
      : filterLabels(
          labels.filter((l) => l.id !== viewing && !isMuteLabel(l)),
          text,
        ).map((label) => ({ kind: "label", name: label.name, label })),
    system: all.filter((p) => words.every((w) => p.name.toLowerCase().includes(w))),
    fresh: spansAccounts || taken ? null : newLabelName(labels, text),
  };
}
