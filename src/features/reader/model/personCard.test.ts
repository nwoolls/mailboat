import { describe, expect, it } from "vitest";
import { notifyBell, personName, personSearch } from "./personCard";

const maya = { name: "Maya Chen", email: "maya@x.example" };
const bare = { name: null, email: "orders@shop.example" };

describe("a person's card", () => {
  it("is named by the person's name, or their address without one", () => {
    expect(personName(maya)).toBe("Maya Chen");
    expect(personName(bare)).toBe("orders@shop.example");
    expect(personName({ name: "  ", email: "x@x.example" })).toBe("x@x.example");
  });

  it("searches for the address", () => {
    expect(personSearch(maya)).toBe("maya@x.example");
  });

  it("has a bell that is on for whoever notifies, and fixed for who isn't listed", () => {
    expect(notifyBell(false, false)).toMatchObject({ on: false, fixed: false });
    expect(notifyBell(true, false)).toMatchObject({ on: true, fixed: false });
    // Taking them off wouldn't stop their mail, so it doesn't say it would.
    expect(notifyBell(true, true)).toMatchObject({ on: true, label: "Remove from the list" });
    expect(notifyBell(false, true)).toMatchObject({ on: true, fixed: true });
  });
});
