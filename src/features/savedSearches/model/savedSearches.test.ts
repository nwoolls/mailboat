import { describe, expect, it } from "vitest";
import type { Label, SavedSearch } from "../../../platform/tauri/bindings";
import { selectionKey } from "../../mailbox/model/views";
import {
  savedTitle,
  countOf,
  defaultAccount,
  savedSearchFor,
  savedSelection,
  draftSelection,
  labelKey,
  suggestedName,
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
    expect(suggestedName("label:clients-fernhill", [label("Clients/Fernhill")])).toBe("Fernhill");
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
