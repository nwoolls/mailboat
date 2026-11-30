import type {
  Account,
  AccountFilter,
  AccountId,
  Label,
  SavedSearch,
  SavedSearchCount,
} from "../../../platform/tauri/bindings";
import type { ThreadAction } from "../../mailbox/model/threadActions";
import { type Selection, selectionKey } from "../../mailbox/model/views";

/** What a saved search shows: its search, over its accounts. */
export function savedSelection(folder: Pick<SavedSearch, "query" | "account">): Selection {
  return {
    accounts: folder.account === null ? { kind: "all" } : { kind: "only", ids: [folder.account] },
    view: { kind: "savedSearch", query: folder.query },
  };
}

/**
 * A saved search's heading: its name, and the account it covers when it
 * covers one of several, as an account's own views are titled.
 */
export function savedTitle(saved: SavedSearch, accounts: Account[]): string {
  if (saved.account === null || accounts.length < 2) return saved.name;
  const account = accounts.find((a) => a.id === saved.account);
  return account ? `${saved.name} · ${account.email}` : saved.name;
}

/** The folder a selection shows, if it's one. */
export function savedSearchFor(
  selection: Selection,
  folders: SavedSearch[],
): SavedSearch | undefined {
  if (selection.view.kind !== "savedSearch") return undefined;
  const key = selectionKey(selection);
  return folders.find((f) => selectionKey(savedSelection(f)) === key);
}

/**
 * The accounts a new folder covers, from what the sidebar had picked when
 * the search was made: one account's view gives that account; anything
 * else, every account.
 */
export function defaultAccount(accounts: AccountFilter): AccountId | null {
  return accounts.kind === "only" && accounts.ids.length === 1 ? accounts.ids[0]! : null;
}

/** A label's name as `label:` matches it (as `db::local_search::label_key` in Rust). */
export function labelKey(name: string): string {
  return name.toLowerCase().replace(/[\s/]/g, "-");
}

/** Splits a search on spaces outside quotes. */
function tokens(query: string): string[] {
  return query.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
}

function value(token: string, key: string): string | null {
  const lower = token.toLowerCase();
  if (!lower.startsWith(`${key}:`)) return null;
  return token
    .slice(key.length + 1)
    .replace(/^"(.*)"$/, "$1")
    .trim();
}

/**
 * The name offered when saving a search: the label's own name for a
 * `label:` search, "From …" for one sender, else the search as typed.
 */
export function suggestedName(query: string, labels: Label[]): string {
  const parts = tokens(query.trim());
  for (const t of parts) {
    const name = value(t, "label");
    if (!name) continue;
    const key = labelKey(name);
    const label = labels.find((l) => l.kind === "user" && labelKey(l.name) === key);
    // A nested label's last part ("Clients/Fernhill" → "Fernhill").
    return label ? (label.name.split("/").at(-1) ?? label.name) : name;
  }
  if (parts.length === 1) {
    const from = value(parts[0]!, "from");
    if (from && from.toLowerCase() !== "me") return `From ${from}`;
  }
  return query.trim().slice(0, 100);
}

/** The number a folder's row shows (zero shows none). */
export function countOf(counts: SavedSearchCount[], folder: SavedSearch): number {
  return counts.find((c) => c.id === folder.id)?.count ?? 0;
}

/**
 * Whether an action takes a conversation out of a saved search's list, so
 * it can go at once, as it does from a label's or the Inbox's (the list is
 * read again afterwards either way). Read from the folder's search, for
 * the parts that say it: `in:inbox` loses what's archived, `is:starred`
 * what's unstarred, a `label:` what loses that label; Spam and Trash
 * lose what leaves them, and take what goes there, unless the search
 * looks there.
 */
export function leavesSavedSearch(action: ThreadAction, query: string): boolean {
  const parts = tokens(query.toLowerCase());
  const has = (t: string) => parts.includes(t);
  const inTrash = has("in:trash");
  const inSpam = has("in:spam");
  const anywhere = has("in:anywhere");
  switch (action.kind) {
    case "archive":
      return action.archived ? has("in:inbox") || has("label:inbox") : has("-in:inbox");
    case "trash":
      if (anywhere) return false;
      return action.trashed ? !inTrash : inTrash;
    case "spam":
      if (anywhere) return false;
      return action.spam ? !inSpam : inSpam;
    case "star":
      return action.starred ? has("-is:starred") : has("is:starred");
    case "labels": {
      const keys = parts.map((t) => value(t, "label")).filter((v): v is string => v !== null);
      return action.remove.some((l) => keys.map(labelKey).includes(labelKey(l.name)));
    }
    case "read":
      return false;
  }
}
