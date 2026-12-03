import { describe, expect, it } from "vitest";
import { personCardItems, personCopyText, personName, personSearch } from "./personCard";

const maya = { name: "Maya Chen", email: "maya@x.example" };
const bare = { name: null, email: "orders@shop.example" };

describe("a person's card", () => {
  it("is named by the person's name, or their address without one", () => {
    expect(personName(maya)).toBe("Maya Chen");
    expect(personName(bare)).toBe("orders@shop.example");
    expect(personName({ name: "  ", email: "x@x.example" })).toBe("x@x.example");
  });

  it("offers copying the name and address only when there is a name", () => {
    expect(personCardItems(maya)).toEqual(["write", "copyAddress", "copyFull", "search"]);
    expect(personCardItems(bare)).toEqual(["write", "copyAddress", "search"]);
    expect(personCardItems({ name: " ", email: "x@x.example" })).toEqual([
      "write",
      "copyAddress",
      "search",
    ]);
  });

  it("copies the address alone, or as a header writes it", () => {
    expect(personCopyText(maya, "copyAddress")).toBe("maya@x.example");
    expect(personCopyText(maya, "copyFull")).toBe("Maya Chen <maya@x.example>");
  });

  it("searches for the address", () => {
    expect(personSearch(maya)).toBe("maya@x.example");
  });
});
