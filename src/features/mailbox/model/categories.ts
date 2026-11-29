import type {
  AccountFilter,
  AccountId,
  Category,
  CategoryCount,
  InboxCategories,
  MailView,
} from "../../../platform/tauri/bindings";

/** Gmail's order for its Inbox tabs. Primary is always first. */
export const CATEGORY_ORDER: Category[] = ["primary", "promotions", "social", "updates", "forums"];

export const CATEGORY_TITLES: Record<Category, string> = {
  primary: "Primary",
  promotions: "Promotions",
  social: "Social",
  updates: "Updates",
  forums: "Forums",
};

/** What a new account's switch starts with: Gmail's usual tabs. */
export const DEFAULT_SHOWN: Category[] = ["promotions", "social"];

function inFilter(accounts: AccountFilter, id: AccountId): boolean {
  return accounts.kind === "all" || accounts.ids.includes(id);
}

/**
 * The Inbox's tabs for a view, or `null` for none: only an Inbox, and only
 * when an account it covers has categories on with something picked.
 * Primary, then every category any of those accounts shows, in Gmail's
 * order.
 */
export function inboxTabs(
  view: MailView,
  accounts: AccountFilter,
  settings: InboxCategories[],
  accountIds: AccountId[],
): Category[] | null {
  if (view.kind !== "system" || view.label !== "inbox") return null;
  const shown = new Set<Category>();
  for (const s of settings) {
    if (!s.on || !accountIds.includes(s.accountId) || !inFilter(accounts, s.accountId)) continue;
    for (const c of s.shown) if (c !== "primary") shown.add(c);
  }
  if (shown.size === 0) return null;
  return CATEGORY_ORDER.filter((c) => c === "primary" || shown.has(c));
}

/**
 * Whether any account there is has categories on with something picked:
 * only then are the category counts asked for and used.
 */
export function anyCategoriesOn(settings: InboxCategories[], accountIds: AccountId[]): boolean {
  return settings.some((s) => s.on && s.shown.length > 0 && accountIds.includes(s.accountId));
}

function sum(
  counts: CategoryCount[],
  accounts: AccountFilter,
  pick: (c: CategoryCount) => number,
  category?: Category,
): number {
  return counts
    .filter(
      (c) => inFilter(accounts, c.accountId) && (category === undefined || c.category === category),
    )
    .reduce((n, c) => n + pick(c), 0);
}

/** Unread conversations in a category, over the accounts shown. */
export function categoryUnread(
  counts: CategoryCount[],
  accounts: AccountFilter,
  category: Category,
): number {
  return sum(counts, accounts, (c) => c.unread, category);
}

/**
 * Whether the whole Inbox is empty (every category), which is Inbox zero:
 * the tabs go, and the list says "All caught up". An empty Primary alone
 * isn't.
 */
export function inboxEmpty(counts: CategoryCount[], accounts: AccountFilter): boolean {
  return sum(counts, accounts, (c) => c.total) === 0;
}

/**
 * The sidebar's Inbox count: unread in Primary, which for an account with
 * categories off is its whole Inbox (Rust sorts it that way).
 */
export function inboxUnread(counts: CategoryCount[], accounts: AccountFilter): number {
  return categoryUnread(counts, accounts, "primary");
}

/**
 * What an empty category tab says, while other tabs still have mail (an
 * empty Inbox is "All caught up" instead): where the unread mail is, and
 * the tab to go to, the first with unread mail, else the first with any.
 */
export function emptyCategoryNote(
  counts: CategoryCount[],
  accounts: AccountFilter,
  tabs: Category[],
  open: Category,
): { title: string; detail?: string; goTo: Category | null } {
  const title = `Nothing in ${CATEGORY_TITLES[open]}`;
  const others = tabs.filter((c) => c !== open);
  const unread = others
    .map((c) => [c, categoryUnread(counts, accounts, c)] as const)
    .filter(([, n]) => n > 0);
  const withMail = others.filter((c) => sum(counts, accounts, (x) => x.total, c) > 0);
  const goTo = unread[0]?.[0] ?? withMail[0] ?? null;
  if (unread.length > 0) {
    const parts = unread.map(([c, n], i) =>
      i === 0 ? `${n} unread in ${CATEGORY_TITLES[c]}` : `${n} in ${CATEGORY_TITLES[c]}`,
    );
    return { title, detail: `${listText(parts)}.`, goTo };
  }
  if (goTo)
    return {
      title,
      detail: `Your other mail is in ${listText(withMail.map((c) => CATEGORY_TITLES[c]))}.`,
      goTo,
    };
  return { title, goTo: null };
}

function listText(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The next tab (`step` 1) or the one before (-1), wrapping around. */
export function stepCategory(tabs: Category[], open: Category, step: 1 | -1): Category {
  const at = Math.max(0, tabs.indexOf(open));
  return tabs[(at + step + tabs.length) % tabs.length] ?? "primary";
}

/** One account's setting, as stored, or off with Gmail's usual tabs picked. */
export function accountCategories(
  settings: InboxCategories[],
  accountId: AccountId,
): InboxCategories {
  return (
    settings.find((s) => s.accountId === accountId) ?? {
      accountId,
      on: false,
      shown: DEFAULT_SHOWN,
    }
  );
}

/** The settings with one account's entry replaced (or added). */
export function withAccountCategories(
  settings: InboxCategories[],
  next: InboxCategories,
): InboxCategories[] {
  const shown = CATEGORY_ORDER.filter((c) => c !== "primary" && next.shown.includes(c));
  const entry = { ...next, shown };
  return settings.some((s) => s.accountId === next.accountId)
    ? settings.map((s) => (s.accountId === next.accountId ? entry : s))
    : [...settings, entry];
}
