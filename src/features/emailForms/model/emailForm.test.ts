import { describe, expect, it } from "vitest";
import { fillIn, localDate, localDay, newestEmail, parseFormPrefs } from "./emailForm";

describe("filling in from the email", () => {
  type Draft = { title: string; due: string | null; notes: string };
  const draft: Draft = { title: "Rental form", due: "2026-12-27", notes: "" };
  const found = { title: "Send Priya the form", due: "2026-12-31", notes: "Office closes early" };

  it("replaces the defaults, but not one the email says nothing about", () => {
    expect(fillIn(draft, found, new Set())).toEqual(found);
    expect(fillIn(draft, { title: "Send it" }, new Set()).due).toBe("2026-12-27");
    expect(fillIn(draft, {}, new Set())).toBe(draft);
  });

  it("never replaces what the person changed, a cleared date included", () => {
    const changed: Draft = { ...draft, title: "Mine", due: null };
    expect(fillIn(changed, found, new Set(["title", "due"] as const))).toEqual({
      ...changed,
      notes: "Office closes early",
    });
  });
});

describe("the email a conversation's form is about", () => {
  const email = (id: number, over = {}) => ({ id, draft: false, trashed: false, ...over });

  it("is the newest one that isn't a draft or in the Trash", () => {
    const messages = [email(1), email(2), email(3, { trashed: true }), email(4, { draft: true })];
    expect(newestEmail(messages)?.id).toBe(2);
  });

  it("is the newest in the Trash when they all are, and none for only a draft", () => {
    expect(newestEmail([email(1, { trashed: true }), email(2, { trashed: true })])?.id).toBe(2);
    expect(newestEmail([email(1, { draft: true })])).toBeUndefined();
  });
});

describe("days and times", () => {
  it("are read and written in local time", () => {
    const at = new Date(2026, 11, 27, 23, 30);
    expect(localDay(at)).toBe("2026-12-27");
    expect(localDate("2026-12-27", "23:30")).toEqual(at);
    expect(localDate("soon")).toBeNull();
    expect(localDate("2026-12-27", "late")).toBeNull();
  });
});

describe("the Archive checkbox", () => {
  it("is as last left, and the form's own default when that can't be read", () => {
    for (const byDefault of [true, false]) {
      const parse = parseFormPrefs(byDefault);
      expect(parse('{"archive":true}')).toEqual({ archive: true });
      expect(parse('{"archive":false}')).toEqual({ archive: false });
      for (const unreadable of [null, "{", "null", '{"archive":"yes"}'])
        expect(parse(unreadable)).toEqual({ archive: byDefault });
    }
  });
});
