import { describe, expect, it } from "vitest";
import type { AccountId } from "../../platform/tauri/bindings";
import { listOwnAddresses, ownAddresses } from "./ownAddresses";

const a = { id: 1 as AccountId, email: "alex@x.example" };
const b = { id: 2 as AccountId, email: "alex@y.example" };
const identities = [
  { accountId: a.id, email: "alex@x.example" },
  { accountId: a.id, email: "studio@x.example" },
  { accountId: b.id, email: "help@y.example" },
];

describe("ownAddresses", () => {
  it("is the account's address and its aliases, not another account's", () => {
    const mine = ownAddresses(a, identities);
    expect(mine).toContain("alex@x.example");
    expect(mine).toContain("studio@x.example");
    expect(mine).not.toContain("help@y.example");
    expect(mine).not.toContain("alex@y.example");
  });

  it("is the account's address before the aliases are read", () => {
    expect(ownAddresses(a, undefined)).toEqual(["alex@x.example"]);
    expect(ownAddresses(undefined, identities)).toEqual([]);
  });
});

describe("listOwnAddresses", () => {
  it("adds every account's address, but only the row's account's aliases", () => {
    const own = listOwnAddresses([a, b], identities);
    expect(own(a.id)).toEqual(expect.arrayContaining(["alex@y.example", "studio@x.example"]));
    expect(own(a.id)).not.toContain("help@y.example");
    expect(own(b.id)).toContain("help@y.example");
    expect(own(b.id)).not.toContain("studio@x.example");
  });

  it("is every account's address for a row whose account isn't listed", () => {
    const own = listOwnAddresses([a], identities);
    expect(own(b.id)).toEqual(["alex@x.example"]);
  });
});
