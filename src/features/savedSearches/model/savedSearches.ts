import type {
  Account,
  MailView,
  AccountFilter,
  AccountId,
  Label,
  SavedSearch,
  SavedSearchCount,
} from "../../../platform/tauri/bindings";
import type { Selection } from "../../mailbox/model/views";

function scope(account: AccountId | null): AccountFilter {
  return account === null ? { kind: "all" } : { kind: "only", ids: [account] };
}

/**
 * The sidebar fold that closes Saved searches. Stored as "collapsed", like
 * an account's, so the section starts open.
 */
export const SAVED_SEARCHES_FOLD = "savedSearches:collapsed";

/** A saved search's list, by its ID, over its accounts. */
export function savedSelection(folder: Pick<SavedSearch, "id" | "account">): Selection {
  return { accounts: scope(folder.account), view: { kind: "savedSearch", id: folder.id } };
}

/** What a saved search being edited will show: the text typed, not saved yet. */
export function draftSelection(query: string, account: AccountId | null): Selection {
  return { accounts: scope(account), view: { kind: "savedSearchDraft", query } };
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

/** The saved search a selection shows, if it's one (by its ID). */
export function savedSearchFor(
  selection: Selection,
  folders: SavedSearch[],
): SavedSearch | undefined {
  const view = selection.view;
  if (view.kind !== "savedSearch") return undefined;
  return folders.find((f) => f.id === view.id);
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
    // The label's name as Gmail spells it ("Clients/Fernhill"), cut to the
    // length a saved search's name may have (`MAX_NAME` in Rust, counted
    // in characters).
    return label ? [...label.name].slice(0, 100).join("") : name;
  }
  if (parts.length === 1) {
    const from = value(parts[0]!, "from");
    if (from && from.toLowerCase() !== "me") return `From ${from}`;
  }
  return query.trim().slice(0, 100);
}

/**
 * A saved search's tooltip in the sidebar: the one account it covers, when
 * it covers one of several (`account`), and why it has no count when only
 * Gmail can answer it.
 */
export function savedHint(
  folder: Pick<SavedSearch, "local">,
  account: Pick<Account, "email"> | undefined,
): string | undefined {
  const lines = [
    account && `Searches ${account.email} only`,
    !folder.local && "Searches Gmail, so it shows no count",
  ].filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

/**
 * The number a folder's row shows (zero shows none). One Gmail answers has
 * none, even while the counts still hold its number from before an edit.
 */
export function countOf(counts: SavedSearchCount[], folder: SavedSearch): number {
  if (!folder.local) return 0;
  return counts.find((c) => c.id === folder.id)?.count ?? 0;
}

/**
 * Whether a saved search's text asks for unread mail (`is:unread`,
 * `label:unread`, `-is:read`): then reading a conversation in it doesn't
 * take it off the list until the list is left, as in Unread.
 */
export function keepsReadRows(query: string): boolean {
  return query
    .toLowerCase()
    .replaceAll('"', "")
    .split(/\s+/)
    .some((w) => w === "is:unread" || w === "label:unread" || w === "-is:read");
}

/** Whether a list view is a saved search (or its draft) for unread mail. */
export function keepsReadRowsOf(view: MailView, folders: SavedSearch[]): boolean {
  if (view.kind === "savedSearchDraft") return keepsReadRows(view.query);
  if (view.kind !== "savedSearch") return false;
  const saved = folders.find((f) => f.id === view.id);
  return saved !== undefined && keepsReadRows(saved.query);
}

/**
 * Whether a list keeps rows read during a visit: Unread, or a saved search
 * (or its draft) for unread mail. Such a list is forgotten when it's left,
 * and when an account is removed.
 */
export function keepsRead(view: MailView, folders: SavedSearch[]): boolean {
  if (view.kind === "system") return view.label === "unread";
  return keepsReadRowsOf(view, folders);
}
