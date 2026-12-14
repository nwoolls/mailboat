import { describe, expect, it } from "vitest";
import { detailLines, fullAddress, recipientsLine } from "./recipients";

const person = (name: string | null, email: string) => ({ name, email });

describe("fullAddress", () => {
  it("writes the name and the address, or the address alone", () => {
    expect(fullAddress(person("Priya Raman", "priya@x.example"))).toBe(
      "Priya Raman <priya@x.example>",
    );
    expect(fullAddress(person(null, "jordan@x.example"))).toBe("jordan@x.example");
    expect(fullAddress(person("  ", "jordan@x.example"))).toBe("jordan@x.example");
  });
});

describe("detailLines", () => {
  const from = person("Maya Chen", "maya@x.example");

  it("lists everyone, in full, in the order they were written", () => {
    const to = Array.from({ length: 6 }, (_, i) => person(`Person ${i}`, `p${i}@x.example`));
    const lines = detailLines({ from, to, cc: [person(null, "cc@x.example")] });
    expect(lines.map((l) => l.label)).toEqual(["From", "To", "Cc"]);
    expect(lines[1]!.people).toHaveLength(6);
    expect(fullAddress(lines[1]!.people[5]!)).toBe("Person 5 <p5@x.example>");
    expect(lines[2]!.people).toEqual([person(null, "cc@x.example")]);
  });

  it("leaves out a line with nobody on it", () => {
    expect(detailLines({ from, to: [person(null, "a@x.example")], cc: [] })).toEqual([
      { label: "From", people: [from] },
      { label: "To", people: [person(null, "a@x.example")] },
    ]);
  });

  it("adds the Bcc once it's known, and leaves it out while it isn't", () => {
    const to = [person(null, "a@x.example")];
    const bcc = [person("Jordan Park", "jordan@x.example")];
    expect(detailLines({ from, to, cc: [] }, bcc).map((l) => l.label)).toEqual([
      "From",
      "To",
      "Bcc",
    ]);
    expect(detailLines({ from, to, cc: [] }, bcc).at(-1)!.people).toEqual(bcc);
    expect(detailLines({ from, to, cc: [] }, null).map((l) => l.label)).toEqual(["From", "To"]);
    expect(detailLines({ from, to, cc: [] }, []).map((l) => l.label)).toEqual(["From", "To"]);
  });
});

describe("recipientsLine", () => {
  const name = (a: { name: string | null; email: string }) => a.name ?? a.email;
  const maya = person("Maya Chen", "maya@x.example");
  const priya = person("Priya Raman", "priya@x.example");
  const jordan = person("Jordan Park", "jordan@x.example");

  it("lists To, then Cc and Bcc groups", () => {
    expect(recipientsLine({ to: [maya], cc: [priya] }, [jordan], name)).toBe(
      "Maya Chen, cc Priya Raman, bcc Jordan Park",
    );
    expect(recipientsLine({ to: [maya, priya], cc: [] }, null, name)).toBe(
      "Maya Chen, Priya Raman",
    );
  });

  it("starts with the first group that has someone", () => {
    expect(recipientsLine({ to: [], cc: [] }, [jordan], name)).toBe("bcc Jordan Park");
    expect(recipientsLine({ to: [], cc: [priya] }, [], name)).toBe("cc Priya Raman");
  });
});
