import { describe, expect, it } from "vitest";
import type { Label, SavedSearch } from "../../../platform/tauri/bindings";
import { selectionKey } from "../../mailbox/model/views";
import {
  savedTitle,
  countOf,
  defaultAccount,
  savedSearchFor,
  savedSelection,
  labelKey,
  leavesSavedSearch,
  localTerms,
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

describe("savedSelection and savedSearchFor", () => {
  it("shows its search over its accounts, and is found again from that", () => {
    const all = folder();
    const one = folder({ id: 2, account: 3 });
    expect(savedSelection(all)).toEqual({
      accounts: { kind: "all" },
      view: { kind: "savedSearch", query: "in:inbox label:Waiting" },
    });
    expect(savedSelection(one).accounts).toEqual({ kind: "only", ids: [3] });
    expect(savedSearchFor(savedSelection(one), [all, one])).toBe(one);
    expect(savedSearchFor(savedSelection(all), [all, one])).toBe(all);
    expect(
      savedSearchFor({ accounts: { kind: "all" }, view: { kind: "allMail" } }, [all]),
    ).toBeUndefined();
    expect(selectionKey(savedSelection(all))).not.toBe(selectionKey(savedSelection(one)));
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

describe("localTerms", () => {
  it("reads what the cache answers, as Rust does", () => {
    expect(localTerms('in:"inbox" -label:"On hold" is:read from:ME')).toEqual([
      { negated: false, kind: "system", id: "INBOX" },
      { negated: true, kind: "label", key: "on-hold" },
      { negated: true, kind: "unread" },
      { negated: false, kind: "fromMe" },
    ]);
    expect(localTerms("label:starred")).toEqual([
      { negated: false, kind: "system", id: "STARRED" },
    ]);
  });
  it("leaves the rest to Gmail", () => {
    for (const q of [
      "",
      "invoice",
      "in:inbox OR is:starred",
      "in:inbox has:attachment",
      "in:archive",
      "-in:anywhere",
      'label:"unclosed',
      "from:(maya OR priya)",
    ])
      expect(localTerms(q), q).toBeNull();
  });
});

describe("leavesSavedSearch", () => {
  const named = (name: string) => ({ id: 7, name }) as unknown as Label;
  it("drops what is archived from an Inbox search", () => {
    expect(leavesSavedSearch({ kind: "archive", archived: true }, "in:inbox label:Waiting")).toBe(
      true,
    );
    expect(leavesSavedSearch({ kind: "archive", archived: true }, 'in:"inbox"')).toBe(true);
    expect(leavesSavedSearch({ kind: "archive", archived: true }, "label:Waiting")).toBe(false);
    expect(leavesSavedSearch({ kind: "archive", archived: false }, "-in:inbox")).toBe(true);
  });
  it("keeps rows of a search Gmail answers: its matches don't change", () => {
    expect(leavesSavedSearch({ kind: "archive", archived: true }, "in:inbox has:attachment")).toBe(
      false,
    );
    expect(leavesSavedSearch({ kind: "archive", archived: true }, "in:inbox OR is:starred")).toBe(
      false,
    );
  });
  it("drops what goes to Spam or Trash unless the search takes them in", () => {
    expect(leavesSavedSearch({ kind: "trash", trashed: true }, "from:maya")).toBe(true);
    expect(leavesSavedSearch({ kind: "trash", trashed: true }, "in:anywhere from:maya")).toBe(
      false,
    );
    expect(leavesSavedSearch({ kind: "trash", trashed: true }, "in:anywhere -in:trash")).toBe(true);
    expect(leavesSavedSearch({ kind: "trash", trashed: false }, "in:trash")).toBe(true);
    expect(leavesSavedSearch({ kind: "trash", trashed: false }, "label:trash")).toBe(true);
    expect(leavesSavedSearch({ kind: "spam", spam: true }, "in:spam")).toBe(false);
  });
  it("drops what loses the star or a label it shows, or gets one it leaves out", () => {
    expect(leavesSavedSearch({ kind: "star", starred: false }, "is:starred")).toBe(true);
    expect(leavesSavedSearch({ kind: "star", starred: false }, "label:starred")).toBe(true);
    expect(leavesSavedSearch({ kind: "star", starred: true }, "-is:starred")).toBe(true);
    expect(leavesSavedSearch({ kind: "star", starred: false }, "from:maya")).toBe(false);
    const hold = named("On hold");
    expect(
      leavesSavedSearch({ kind: "labels", add: [], remove: [hold] }, "in:inbox label:on-hold"),
    ).toBe(true);
    expect(leavesSavedSearch({ kind: "labels", add: [hold], remove: [] }, '-label:"On hold"')).toBe(
      true,
    );
    expect(leavesSavedSearch({ kind: "labels", add: [], remove: [hold] }, "in:inbox")).toBe(false);
  });
  it("keeps a row marked read until the list is read again, as Unread does", () => {
    expect(leavesSavedSearch({ kind: "read", read: true }, "is:unread")).toBe(false);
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
