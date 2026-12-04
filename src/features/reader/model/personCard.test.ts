import { describe, expect, it } from "vitest";
import { personName, personSearch } from "./personCard";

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
});
