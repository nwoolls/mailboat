import { describe, expect, it } from "vitest";
import type { Label, SavedSearch } from "../../../platform/tauri/bindings";
import { selectionKey } from "../../mailbox/model/views";
import {
  savedTitle,
  keepsReadRows,
  keepsReadRowsOf,
  countOf,
  defaultAccount,
  savedSearchFor,
  savedSelection,
  draftSelection,
  labelKey,
  suggestedName,
  savedHint,
} from "./savedSearches";

const folder = (over: Partial<SavedSearch> = {}): SavedSearch => ({
  id: 1,
  name: "Waiting",
  query: "in:inbox label:Waiting",
  account: null,
  count: "unread",
  position: 1,
  local: true,
  ...over,
});

const label = (name: string, id = 7): Label =>
  ({ id, accountId: 1, name, kind: "user" }) as unknown as Label;

describe("savedSelection, draftSelection and savedSearchFor", () => {
  it("opens a saved search by its ID, over its accounts, and finds it again", () => {
    const all = folder();
    const one = folder({ id: 2, account: 3 });
    expect(savedSelection(all)).toEqual({
      accounts: { kind: "all" },
      view: { kind: "savedSearch", id: 1 },
    });
    expect(savedSelection(one).accounts).toEqual({ kind: "only", ids: [3] });
    expect(savedSearchFor(savedSelection(one), [all, one])).toBe(one);
    expect(savedSearchFor(savedSelection(all), [all, one])).toBe(all);
    // Two with the same text are two saved searches.
    const twin = folder({ id: 3 });
    expect(selectionKey(savedSelection(twin))).not.toBe(selectionKey(savedSelection(all)));
    expect(
      savedSearchFor({ accounts: { kind: "all" }, view: { kind: "allMail" } }, [all]),
    ).toBeUndefined();
  });
  it("shows text not saved yet as a draft, never as a saved search", () => {
    const draft = draftSelection("from:maya", 3);
    expect(draft).toEqual({
      accounts: { kind: "only", ids: [3] },
      view: { kind: "savedSearchDraft", query: "from:maya" },
    });
    expect(savedSearchFor(draft, [folder()])).toBeUndefined();
  });
});

describe("defaultAccount", () => {
  it("is the one account picked, else every account", () => {
    expect(defaultAccount({ kind: "only", ids: [4] })).toBe(4);
    expect(defaultAccount({ kind: "all" })).toBeNull();
    expect(defaultAccount({ kind: "only", ids: [4, 5] })).toBeNull();
  });
});

describe("suggestedName", () => {
  it("names a label search after the label", () => {
    expect(suggestedName("in:inbox label:waiting", [label("Waiting")])).toBe("Waiting");
    expect(suggestedName("label:clients-fernhill", [label("Clients/Fernhill")])).toBe(
      "Clients/Fernhill",
    );
    // A name too long to save is cut to the length a name may have.
    const long = `${"a".repeat(95)}/Review`;
    expect(suggestedName(`label:${long}`, [label(long)])).toBe(long.slice(0, 100));
    expect(suggestedName('label:"On hold"', [])).toBe("On hold");
  });
  it("names one sender, else uses the search", () => {
    expect(suggestedName("from:maya", [])).toBe("From maya");
    expect(suggestedName("from:me", [])).toBe("from:me");
    expect(suggestedName("  has:attachment larger:5M ", [])).toBe("has:attachment larger:5M");
  });
  it("matches labels as Gmail writes them", () => {
    expect(labelKey("Work/Clients A")).toBe("work-clients-a");
  });
});

describe("countOf", () => {
  it("is the folder's own count, or none", () => {
    expect(countOf([{ id: 1, count: 4 }], folder())).toBe(4);
    expect(countOf([], folder())).toBe(0);
  });

  it("is none for one Gmail answers, even with a number from before an edit", () => {
    expect(countOf([{ id: 1, count: 4 }], folder({ local: false }))).toBe(0);
  });
});

describe("savedHint", () => {
  const work = { email: "alex@northwind.example" };
  it("names the one account, and says why there's no count", () => {
    expect(savedHint({ local: true }, undefined)).toBeUndefined();
    expect(savedHint({ local: true }, work)).toBe("Searches alex@northwind.example only");
    expect(savedHint({ local: false }, undefined)).toBe("Searches Gmail, so it shows no count");
    expect(savedHint({ local: false }, work)).toBe(
      "Searches alex@northwind.example only\nSearches Gmail, so it shows no count",
    );
  });
});

describe("savedTitle", () => {
  const accounts = [
    { id: 1, email: "alex@x.example" },
    { id: 2, email: "work@x.example" },
  ] as unknown as Parameters<typeof savedTitle>[1];
  it("names the one account it covers, when there are several", () => {
    expect(savedTitle(folder({ account: 2 }), accounts)).toBe("Waiting · work@x.example");
    expect(savedTitle(folder(), accounts)).toBe("Waiting");
    expect(savedTitle(folder({ account: 1 }), accounts.slice(0, 1))).toBe("Waiting");
  });
});

describe("keepsReadRows", () => {
  it("is a search for unread mail", () => {
    for (const q of ["is:unread", "in:inbox IS:UNREAD", 'label:"unread"', "from:maya -is:read"])
      expect(keepsReadRows(q), q).toBe(true);
    for (const q of ["in:inbox", "-is:unread", "is:read", "from:unread@x.example"])
      expect(keepsReadRows(q), q).toBe(false);
  });
  it("finds a saved search's text by its ID, and a draft's as typed", () => {
    const unread = folder({ id: 4, query: "in:inbox is:unread" });
    expect(keepsReadRowsOf({ kind: "savedSearch", id: 4 }, [unread])).toBe(true);
    expect(keepsReadRowsOf({ kind: "savedSearch", id: 5 }, [unread])).toBe(false);
    expect(keepsReadRowsOf({ kind: "savedSearchDraft", query: "is:unread" }, [])).toBe(true);
    expect(keepsReadRowsOf({ kind: "allMail" }, [unread])).toBe(false);
  });
});
