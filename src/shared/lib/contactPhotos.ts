import type {
  Account,
  AccountId,
  ContactPhoto,
  ContactPhotoId,
  Identity,
} from "../../platform/tauri/bindings";
import { listOwnAddresses } from "./ownAddresses";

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
 * The first person in the conversation who isn't you, whose photo a list
 * row shows (`rowPicture`).
 */
export function rowPerson(
  senders: readonly { email: string }[],
  selfEmails: readonly string[],
): string | undefined {
  const self = new Set(selfEmails.map((e) => e.toLowerCase()));
  return senders.find((s) => !self.has(s.email.toLowerCase()))?.email;
}

type OwnAccount = Pick<Account, "id" | "email" | "avatarUrl">;
type OwnIdentity = Pick<Identity, "accountId" | "email">;

/**
 * The Google profile picture of the account with this address, if it is
 * one of yours and has a picture. In `account`'s mail, its aliases are its
 * own too (`ownAddresses`).
 */
export function ownPicture(
  accounts: readonly OwnAccount[] | undefined,
  identities: readonly OwnIdentity[] | undefined,
  account: AccountId | undefined,
  email: string | undefined,
): string | undefined {
  if (!accounts || !email) return undefined;
  const key = email.toLowerCase();
  const alias = identities?.some((i) => i.accountId === account && i.email.toLowerCase() === key);
  const own =
    accounts.find((a) => a.email.toLowerCase() === key) ??
    (alias ? accounts.find((a) => a.id === account) : undefined);
  return own?.avatarUrl ?? undefined;
}

/** What a list row shows before its names. */
export type RowPicture = { kind: "contact"; id: ContactPhotoId } | { kind: "own"; src: string };

/**
 * A list row's picture: the photo of the first other person in the
 * conversation, in the conversation's account, if they have one. In a
 * conversation only you wrote in (sent mail, drafts), your own account's
 * picture, as on your emails in the reader. Otherwise none.
 */
export function rowPicture(
  senders: readonly { email: string }[],
  accounts: readonly OwnAccount[],
  identities: readonly OwnIdentity[] | undefined,
  account: AccountId,
  lookup: PhotoLookup | undefined,
): RowPicture | undefined {
  const other = rowPerson(senders, listOwnAddresses(accounts, identities).get(account) ?? []);
  if (other !== undefined) {
    const id = photoFor(lookup, account, other);
    return id === undefined ? undefined : { kind: "contact", id };
  }
  const src = ownPicture(accounts, identities, account, senders[0]?.email);
  return src === undefined ? undefined : { kind: "own", src };
}
