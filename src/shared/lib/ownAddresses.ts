import type { Account, AccountId, Identity } from "../../platform/tauri/bindings";

/**
 * Your addresses in one account: its own, and those it sends mail as. They
 * count as you in that account's mail only, as in Gmail: elsewhere the same
 * address can be a colleague's, or one that several people share.
 */
export function ownAddresses(
  account: Pick<Account, "id" | "email"> | undefined,
  identities: readonly Pick<Identity, "accountId" | "email">[] | undefined,
): string[] {
  if (!account) return [];
  const aliases = (identities ?? []).filter((i) => i.accountId === account.id);
  return [account.email, ...aliases.map((i) => i.email)];
}

/**
 * Who counts as you in each account's rows in the list: any of your
 * accounts, and the row's own account's aliases (`ownAddresses`). Built once
 * and asked for each row; an account not listed (a row left from one just
 * removed) gets the main addresses alone.
 */
export function listOwnAddresses(
  accounts: readonly Pick<Account, "id" | "email">[],
  identities: readonly Pick<Identity, "accountId" | "email">[] | undefined,
): (account: AccountId) => string[] {
  const main = accounts.map((a) => a.email);
  const own = new Map(accounts.map((a) => [a.id, [...main, ...ownAddresses(a, identities)]]));
  return (account) => own.get(account) ?? main;
}
