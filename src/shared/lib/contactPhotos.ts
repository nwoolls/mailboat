import type {
  Account,
  AccountId,
  ContactPhoto,
  ContactPhotoId,
} from "../../platform/tauri/bindings";

/** Photos by `photoKey`: each account's own, by address in any case. */
export type PhotoLookup = ReadonlyMap<string, ContactPhotoId>;

/** The lookup key for someone's photo in one account. */
export function photoKey(account: AccountId, email: string): string {
  return `${account}:${email.toLowerCase()}`;
}

export function photoLookup(photos: ContactPhoto[]): PhotoLookup {
  return new Map(photos.map((p) => [photoKey(p.accountId, p.email), p.id]));
}

/** The photo of someone in an account, if they have one there. */
export function photoFor(
  lookup: PhotoLookup | undefined,
  account: AccountId | undefined,
  email: string | undefined,
): ContactPhotoId | undefined {
  if (!lookup || account === undefined || !email) return undefined;
  return lookup.get(photoKey(account, email));
}

/**
 * Whose photo a list row shows: the first person in the conversation who
 * isn't you. A conversation only you wrote in shows none.
 */
export function rowPerson(
  senders: readonly { email: string }[],
  selfEmails: readonly string[],
): string | undefined {
  const self = new Set(selfEmails.map((e) => e.toLowerCase()));
  return senders.find((s) => !self.has(s.email.toLowerCase()))?.email;
}

/**
 * The Google profile picture of the account with this address, if it is
 * one of yours and has a picture.
 */
export function ownPicture(
  accounts: readonly Pick<Account, "email" | "avatarUrl">[] | undefined,
  email: string | undefined,
): string | undefined {
  if (!accounts || !email) return undefined;
  const key = email.toLowerCase();
  return accounts.find((a) => a.email.toLowerCase() === key)?.avatarUrl ?? undefined;
}
