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

/** One part of a search the cache answers, as `db::local_search` reads it. */
export type Term =
  | { negated: boolean; kind: "system"; id: string }
  | { negated: boolean; kind: "unread" }
  | { negated: false; kind: "anywhere" }
  | { negated: boolean; kind: "label"; key: string }
  | { negated: boolean; kind: "from"; text: string }
  | { negated: boolean; kind: "fromMe" };

const SYSTEM: Record<string, string> = {
  inbox: "INBOX",
  sent: "SENT",
  draft: "DRAFT",
  drafts: "DRAFT",
  spam: "SPAM",
  trash: "TRASH",
  starred: "STARRED",
  important: "IMPORTANT",
};

/** Splits on spaces outside quotes; null for an unclosed quote. */
function splitQuoted(query: string): string[] | null {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const c of query) {
    if (c === '"') {
      quoted = !quoted;
      current += c;
    } else if (/\s/.test(c) && !quoted) {
      if (current) out.push(current);
      current = "";
    } else current += c;
  }
  if (quoted) return null;
  if (current) out.push(current);
  return out;
}

/**
 * The terms of a search the cache answers, or null when only Gmail can
 * (the same rules as `db::local_search::parse` in Rust, which decides).
 */
export function localTerms(query: string): Term[] | null {
  const parts = splitQuoted(query);
  if (!parts || parts.length === 0) return null;
  const terms: Term[] = [];
  for (const raw of parts) {
    const negated = raw.startsWith("-");
    const token = negated ? raw.slice(1) : raw;
    const colon = token.indexOf(":");
    if (colon < 0) return null;
    const key = token.slice(0, colon).toLowerCase();
    let inner = token.slice(colon + 1);
    if (inner.startsWith('"')) {
      if (inner.length < 2 || !inner.endsWith('"')) return null;
      inner = inner.slice(1, -1);
    }
    if (/["(){}]/.test(inner)) return null;
    const folded = inner.trim().toLowerCase();
    if (!folded) return null;
    if (key === "in") {
      if (folded === "anywhere") {
        if (negated) return null;
        terms.push({ negated: false, kind: "anywhere" });
      } else if (SYSTEM[folded]) terms.push({ negated, kind: "system", id: SYSTEM[folded] });
      else return null;
    } else if (key === "is") {
      if (folded === "unread") terms.push({ negated, kind: "unread" });
      else if (folded === "read") terms.push({ negated: !negated, kind: "unread" });
      else if (folded === "starred" || folded === "important")
        terms.push({ negated, kind: "system", id: SYSTEM[folded]! });
      else return null;
    } else if (key === "label") {
      const k = labelKey(folded);
      if (k === "unread") terms.push({ negated, kind: "unread" });
      else if (SYSTEM[k]) terms.push({ negated, kind: "system", id: SYSTEM[k] });
      else terms.push({ negated, kind: "label", key: k });
    } else if (key === "from") {
      terms.push(
        folded === "me" ? { negated, kind: "fromMe" } : { negated, kind: "from", text: folded },
      );
    } else return null;
  }
  return terms;
}

/**
 * Whether an action takes a conversation out of a saved search's list, so
 * it can go at once, as it does from a label's or the Inbox's (the list is
 * read again afterwards either way). Only for a search the cache answers:
 * Gmail's matches for any other don't change with an action, so its rows
 * stay. `in:inbox` loses what's archived, `is:starred` (or
 * `label:starred`) what's unstarred, a `label:` what loses that label and
 * a `-label:` what gets it; Spam and Trash lose what leaves them, and
 * unless the search takes them in, take what goes there. Marking read
 * keeps the row until the list is read again, as in Unread.
 */
export function leavesSavedSearch(action: ThreadAction, query: string): boolean {
  const terms = localTerms(query);
  if (!terms) return false;
  const has = (id: string, negated: boolean) =>
    terms.some((t) => t.kind === "system" && t.id === id && t.negated === negated);
  const takesSpamTrash = terms.some(
    (t) =>
      !t.negated &&
      (t.kind === "anywhere" || (t.kind === "system" && (t.id === "SPAM" || t.id === "TRASH"))),
  );
  const labeled = (labels: Label[], negated: boolean) =>
    labels.some((l) =>
      terms.some((t) => t.kind === "label" && t.negated === negated && t.key === labelKey(l.name)),
    );
  switch (action.kind) {
    case "archive":
      return action.archived ? has("INBOX", false) : has("INBOX", true);
    case "trash":
      return action.trashed ? !takesSpamTrash || has("TRASH", true) : has("TRASH", false);
    case "spam":
      return action.spam ? !takesSpamTrash || has("SPAM", true) : has("SPAM", false);
    case "star":
      return action.starred ? has("STARRED", true) : has("STARRED", false);
    case "labels":
      return labeled(action.remove, false) || labeled(action.add, true);
    case "read":
      return false;
  }
}
