import { describe, expect, it } from "vitest";
import type { AccountId, ContactPhotoId } from "../../platform/tauri/bindings";
import { ownPicture, photoFor, photoLookup, rowPerson } from "./contactPhotos";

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
    { email: "me@x.example", avatarUrl: "https://lh3.googleusercontent.com/me=s96" },
    { email: "work@y.example", avatarUrl: null },
  ];

  it("is your account's picture, by address in any case", () => {
    expect(ownPicture(accounts, "ME@x.example")).toBe("https://lh3.googleusercontent.com/me=s96");
  });

  it("is nothing for an account without one, or for someone else", () => {
    expect(ownPicture(accounts, "work@y.example")).toBeUndefined();
    expect(ownPicture(accounts, "maya@x.example")).toBeUndefined();
    expect(ownPicture(undefined, "me@x.example")).toBeUndefined();
  });
});
