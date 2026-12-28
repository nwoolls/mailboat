import { describe, expect, it } from "vitest";
import type { AccountId, ContactPhotoId } from "../../platform/tauri/bindings";
import { ownPicture, photoFor, photoLookup, rowPerson, rowPicture } from "./contactPhotos";

const a = 1 as AccountId;
const b = 2 as AccountId;

describe("photoFor", () => {
  const lookup = photoLookup([
    { id: 10 as ContactPhotoId, accountId: a, email: "Maya@x.example" },
    { id: 11 as ContactPhotoId, accountId: b, email: "priya@x.example" },
  ]);

  it("finds a photo by address in any case", () => {
    expect(photoFor(lookup, a, "maya@X.example")).toBe(10);
  });

  it("keeps each account's photos to itself", () => {
    expect(photoFor(lookup, b, "maya@x.example")).toBeUndefined();
    expect(photoFor(lookup, a, "priya@x.example")).toBeUndefined();
  });

  it("has nothing before the photos are read", () => {
    expect(photoFor(undefined, a, "maya@x.example")).toBeUndefined();
  });
});

describe("rowPerson", () => {
  it("is the first person who isn't you", () => {
    expect(
      rowPerson([{ email: "Me@x.example" }, { email: "jordan@x.example" }], ["me@x.example"]),
    ).toBe("jordan@x.example");
  });

  it("is nobody when only you wrote", () => {
    expect(rowPerson([{ email: "me@x.example" }], ["me@x.example"])).toBeUndefined();
    expect(rowPerson([], [])).toBeUndefined();
  });
});

describe("ownPicture", () => {
  const accounts = [
    { id: a, email: "me@x.example", avatarUrl: "https://lh3.googleusercontent.com/me=s96" },
    { id: b, email: "work@y.example", avatarUrl: null },
  ];
  const identities = [{ accountId: a, email: "studio@x.example" }];

  it("is the account's picture for one of its aliases, in its own mail only", () => {
    expect(ownPicture(accounts, identities, a, "Studio@x.example")).toBe(
      "https://lh3.googleusercontent.com/me=s96",
    );
    expect(ownPicture(accounts, identities, b, "studio@x.example")).toBeUndefined();
  });

  it("is this account's picture for an alias that is another account's address", () => {
    const work = {
      id: b,
      email: "work@y.example",
      avatarUrl: "https://lh3.googleusercontent.com/w",
    };
    const alias = [{ accountId: a, email: "work@y.example" }];
    const me = accounts[0]!;
    expect(ownPicture([work, me], alias, a, "work@y.example")).toBe(me.avatarUrl);
    expect(ownPicture([work, me], alias, b, "work@y.example")).toBe(work.avatarUrl);
    expect(ownPicture([{ ...work, avatarUrl: null }, me], alias, a, "work@y.example")).toBe(
      me.avatarUrl,
    );
  });

  it("is your account's picture, by address in any case", () => {
    expect(ownPicture(accounts, identities, a, "ME@x.example")).toBe(
      "https://lh3.googleusercontent.com/me=s96",
    );
  });

  it("is nothing for an account without one, or for someone else", () => {
    expect(ownPicture(accounts, identities, a, "work@y.example")).toBeUndefined();
    expect(ownPicture(accounts, identities, a, "maya@x.example")).toBeUndefined();
    expect(ownPicture(undefined, undefined, a, "me@x.example")).toBeUndefined();
  });
});

describe("rowPicture", () => {
  const accounts = [
    { id: a, email: "me@x.example", avatarUrl: "https://lh3.googleusercontent.com/me" },
  ];
  const identities = [{ accountId: a, email: "studio@x.example" }];
  const self = ["me@x.example", "studio@x.example"];
  const lookup = photoLookup([{ id: 7 as ContactPhotoId, accountId: a, email: "maya@x.example" }]);

  it("is the other person's photo when they have one", () => {
    expect(
      rowPicture(
        [{ email: "me@x.example" }, { email: "maya@x.example" }],
        self,
        accounts,
        identities,
        a,
        lookup,
      ),
    ).toEqual({ kind: "contact", id: 7 });
  });

  it("is nothing when the other person has no photo, even if you wrote too", () => {
    expect(
      rowPicture(
        [{ email: "me@x.example" }, { email: "jordan@x.example" }],
        self,
        accounts,
        identities,
        a,
        lookup,
      ),
    ).toBeUndefined();
  });

  it("is your own picture when only you wrote", () => {
    expect(rowPicture([{ email: "Me@x.example" }], self, accounts, identities, a, lookup)).toEqual({
      kind: "own",
      src: "https://lh3.googleusercontent.com/me",
    });
  });

  it("is nothing when only you wrote and your account has no picture", () => {
    expect(
      rowPicture(
        [{ email: "me@x.example" }],
        self,
        [{ id: a, email: "me@x.example", avatarUrl: null }],
        identities,
        a,
        lookup,
      ),
    ).toBeUndefined();
  });

  it("passes over your alias, and is your own picture when only it wrote", () => {
    const alias = { email: "studio@x.example" };
    expect(
      rowPicture([alias, { email: "maya@x.example" }], self, accounts, identities, a, lookup),
    ).toEqual({ kind: "contact", id: 7 });
    expect(rowPicture([alias], self, accounts, identities, a, lookup)).toEqual({
      kind: "own",
      src: "https://lh3.googleusercontent.com/me",
    });
  });
});
