import type {
  Account,
  AccountFilter,
  AccountId,
  Label,
  ListQuery,
  MailView,
  SystemLabel,
} from "../../../platform/tauri/bindings";

/** What the thread list is showing: a view over one, some or all accounts. */
export type Selection = { accounts: AccountFilter; view: MailView };

export const ALL_INBOXES: Selection = {
  accounts: { kind: "all" },
  view: { kind: "system", label: "inbox" },
};

/**
 * The accounts a folder covers, for summing counts that come per account:
 * All accounts leaves out those that don't show there (Settings →
 * Accounts), as Rust's lists do (`db::query::covered`).
 */
export function inAllAccounts(accounts: Account[], filter: AccountFilter): AccountFilter {
  if (filter.kind !== "all" || accounts.every((a) => a.inAll)) return filter;
  return { kind: "only", ids: accounts.filter((a) => a.inAll).map((a) => a.id) };
}

export const SYSTEM_VIEW_TITLES: Record<SystemLabel, string> = {
  inbox: "Inbox",
  unread: "Unread",
  starred: "Starred",
  important: "Important",
  sent: "Sent",
  draft: "Drafts",
  spam: "Spam",
  trash: "Trash",
};

const system = (label: SystemLabel): MailView => ({ kind: "system", label });
const ALL_MAIL: MailView = { kind: "allMail" };
const ARCHIVE: MailView = { kind: "archive" };
const TO_REPLY: MailView = { kind: "toReply" };
const WAITING: MailView = { kind: "waiting" };

/**
 * Views listed under "All accounts" (they unify across accounts). To Reply
 * and Waiting show only while they hold something (`nudgeViewHidden`).
 */
export const UNIFIED_VIEWS: MailView[] = [
  system("inbox"),
  system("unread"),
  system("starred"),
  TO_REPLY,
  WAITING,
  system("sent"),
  system("draft"),
  ARCHIVE,
  ALL_MAIL,
];
/** The everyday views under each account, outside More. */
export const PRIMARY_ACCOUNT_VIEWS: MailView[] = [
  system("inbox"),
  system("starred"),
  TO_REPLY,
  WAITING,
  system("sent"),
  system("draft"),
  ARCHIVE,
];
/** Less-used views, folded under "More" in the sidebar. */
export const MORE_ACCOUNT_VIEWS: MailView[] = [
  ALL_MAIL,
  system("important"),
  system("spam"),
  system("trash"),
];
/** Every view listed under each account. */
export const ACCOUNT_VIEWS: MailView[] = [...PRIMARY_ACCOUNT_VIEWS, ...MORE_ACCOUNT_VIEWS];

/** Sidebar/heading name of a view (search and labels are named elsewhere). */
export function viewTitle(view: MailView): string {
  switch (view.kind) {
    case "system":
      return SYSTEM_VIEW_TITLES[view.label];
    case "allMail":
      return "All Mail";
    case "archive":
      return "Archive";
    case "toReply":
      return "To Reply";
    case "waiting":
      return "Waiting";
    case "userLabel":
      return "Label";
    case "search":
      return `Search: ${view.text}`;
    case "inboxCategory":
      return "Inbox";
    case "savedSearch":
    case "savedSearchDraft":
      return "Saved search";
  }
}

/** A view over all accounts (no `account`) or one account. */
export function viewSelection(view: MailView, account?: AccountId): Selection {
  return {
    accounts: account === undefined ? { kind: "all" } : { kind: "only", ids: [account] },
    view,
  };
}

/**
 * Where a folder asked for from outside the window (Windows: the taskbar
 * icon's menu) opens: over all accounts, or the only account's own folder,
 * as the sidebar shows no "All accounts" section for one. Nothing without
 * accounts (onboarding is showing).
 */
export function requestedSelection(view: MailView, accounts: AccountId[]): Selection | null {
  if (accounts.length === 0) return null;
  return viewSelection(view, accounts.length === 1 ? accounts[0] : undefined);
}

export const PAGE_SIZE = 100;

export function systemSelection(label: SystemLabel, account?: AccountId): Selection {
  return viewSelection(system(label), account);
}

/** A user label always belongs to one account, so its view is scoped to it. */
export function labelSelection(label: Label): Selection {
  return {
    accounts: { kind: "only", ids: [label.accountId] },
    view: { kind: "userLabel", labelId: label.id },
  };
}

export function toListQuery(selection: Selection, cursor: ListQuery["cursor"] = null): ListQuery {
  return { accounts: selection.accounts, view: selection.view, cursor, limit: PAGE_SIZE };
}

/** Stable key for caching and comparing selections. */
export function selectionKey(s: Selection): string {
  const accounts =
    s.accounts.kind === "all" ? "all" : s.accounts.ids.toSorted((a, b) => a - b).join(",");
  const v = s.view;
  const view =
    v.kind === "system"
      ? `system:${v.label}`
      : v.kind === "userLabel"
        ? `label:${v.labelId}`
        : v.kind === "search"
          ? `search:${v.text}`
          : v.kind === "inboxCategory"
            ? `inbox:${v.category}`
            : v.kind === "savedSearch"
              ? `saved:${v.id}`
              : v.kind === "savedSearchDraft"
                ? `draft:${v.query}`
                : v.kind;
  return `${accounts}|${view}`;
}

export function sameSelection(a: Selection, b: Selection): boolean {
  return selectionKey(a) === selectionKey(b);
}

/**
 * Whether a click on a folder in the sidebar is on the folder already
 * shown: then it only clears a search, as the search box's clear button
 * does, and the preview and selection stay (owner, 2026-11-12; as in Apple
 * Mail). It used to clear them too.
 */
export function staysOnFolderClick(shownKey: string, clicked: Selection): boolean {
  return selectionKey(clicked) === shownKey;
}

/** True when rows may come from more than one account, so each row needs an account marker. */
export function spansAccounts(s: Selection, accountCount: number): boolean {
  if (s.accounts.kind === "all") return accountCount > 1;
  return s.accounts.ids.length > 1;
}

/**
 * The list's heading. The account is only named when there's more than one
 * to tell apart; with a single account the sidebar already says whose it is.
 */
export function selectionTitle(s: Selection, accounts: Account[], labels: Label[]): string {
  const v = s.view;
  if (v.kind === "search") {
    // A search that is one quoted phrase already has its quotes: show them
    // once, as the title's own.
    const phrase = /^"([^"]*)"$/.exec(v.text.trim());
    return `Results for “${phrase ? phrase[1] : v.text}”`;
  }
  if (v.kind === "userLabel") return labels.find((l) => l.id === v.labelId)?.name ?? "Label";
  const base = viewTitle(v);
  // Every account's: named plainly, as the sidebar's "All accounts" does.
  if (s.accounts.kind === "all") return base;
  const [only, ...others] = s.accounts.ids;
  if (only !== undefined && others.length === 0 && accounts.length > 1) {
    const account = accounts.find((a) => a.id === only);
    return account ? `${base} · ${account.email}` : base;
  }
  return base;
}

/**
 * True if a selection shows any of this account's mail only through that
 * account (its own views and labels), so it has nowhere to go once the
 * account is removed. Unified views just lose that account's rows.
 */
export function selectionNeedsAccount(s: Selection, account: AccountId, labels: Label[]): boolean {
  if (s.view.kind === "userLabel") {
    const labelId = s.view.labelId;
    if (labels.some((l) => l.id === labelId && l.accountId === account)) return true;
  }
  return s.accounts.kind === "only" && s.accounts.ids.every((id) => id === account);
}
