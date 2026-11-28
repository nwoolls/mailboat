import { describe, expect, it } from "vitest";
import type { CategoryCount, InboxCategories, MailView } from "../../../platform/tauri/bindings";
import {
  accountCategories,
  anyCategoriesOn,
  categoryUnread,
  emptyCategoryNote,
  inboxEmpty,
  inboxTabs,
  inboxUnread,
  stepCategory,
  withAccountCategories,
} from "./categories";

const INBOX: MailView = { kind: "system", label: "inbox" };
const ALL = { kind: "all" } as const;
const only = (...ids: number[]) => ({ kind: "only" as const, ids });

// Account 1 shows Promotions and Social; account 2 shows Updates but is off.
const settings: InboxCategories[] = [
  { accountId: 1, on: true, shown: ["promotions", "social"] },
  { accountId: 2, on: false, shown: ["updates"] },
];

const count = (
  accountId: number,
  category: CategoryCount["category"],
  total: number,
  unread: number,
) => ({
  accountId,
  category,
  total,
  unread,
});

describe("inboxTabs", () => {
  it("lists Primary, then what accounts with categories on show, in Gmail's order", () => {
    expect(inboxTabs(INBOX, ALL, settings, [1, 2])).toEqual(["primary", "promotions", "social"]);
  });

  it("joins every account's picks in the unified Inbox", () => {
    const both = [settings[0]!, { ...settings[1]!, on: true }];
    expect(inboxTabs(INBOX, ALL, both, [1, 2])).toEqual([
      "primary",
      "promotions",
      "social",
      "updates",
    ]);
  });

  it("has no tabs where no account covered has categories on", () => {
    expect(inboxTabs(INBOX, only(2), settings, [1, 2])).toBeNull();
    expect(inboxTabs(INBOX, ALL, [], [1, 2])).toBeNull();
    expect(inboxTabs(INBOX, ALL, [{ accountId: 1, on: true, shown: [] }], [1])).toBeNull();
  });

  it("is only for the Inbox", () => {
    expect(inboxTabs({ kind: "system", label: "starred" }, ALL, settings, [1, 2])).toBeNull();
    expect(
      inboxTabs({ kind: "search", text: "x", withSpamTrash: false }, ALL, settings, [1]),
    ).toBeNull();
  });

  it("ignores a removed account's setting", () => {
    expect(inboxTabs(INBOX, ALL, settings, [2])).toBeNull();
  });
});

describe("counts", () => {
  const counts = [
    count(1, "primary", 3, 1),
    count(1, "promotions", 4, 2),
    count(2, "primary", 5, 3),
  ];

  it("sums per category over the accounts shown", () => {
    expect(categoryUnread(counts, ALL, "promotions")).toBe(2);
    expect(inboxUnread(counts, ALL)).toBe(4);
    expect(inboxUnread(counts, only(2))).toBe(3);
  });

  it("calls the Inbox empty only when every category is", () => {
    expect(inboxEmpty(counts, ALL)).toBe(false);
    expect(inboxEmpty([count(1, "promotions", 1, 0)], ALL)).toBe(false);
    expect(inboxEmpty([], ALL)).toBe(true);
    expect(inboxEmpty(counts, only(3))).toBe(true);
  });
});

describe("emptyCategoryNote", () => {
  const tabs = ["primary", "promotions", "social", "updates"] as const;

  it("points to the first tab with unread mail and says how much", () => {
    const counts = [
      count(1, "promotions", 4, 2),
      count(1, "social", 1, 1),
      count(1, "updates", 2, 0),
    ];
    expect(emptyCategoryNote(counts, ALL, [...tabs], "primary")).toEqual({
      title: "Nothing in Primary",
      detail: "2 unread in Promotions and 1 in Social.",
      goTo: "promotions",
    });
  });

  it("without unread mail, names where the mail is", () => {
    const counts = [count(1, "updates", 2, 0)];
    expect(emptyCategoryNote(counts, ALL, [...tabs], "primary")).toEqual({
      title: "Nothing in Primary",
      detail: "Your other mail is in Updates.",
      goTo: "updates",
    });
  });

  it("says nothing more when the rest is empty too", () => {
    expect(emptyCategoryNote([count(1, "primary", 2, 0)], ALL, [...tabs], "social")).toEqual({
      title: "Nothing in Social",
      goTo: "primary",
      detail: "Your other mail is in Primary.",
    });
    expect(emptyCategoryNote([], ALL, [...tabs], "social")).toEqual({
      title: "Nothing in Social",
      goTo: null,
    });
  });
});

describe("stepCategory", () => {
  const tabs = ["primary", "promotions", "social"] as const;
  it("moves along and wraps around", () => {
    expect(stepCategory([...tabs], "primary", 1)).toBe("promotions");
    expect(stepCategory([...tabs], "social", 1)).toBe("primary");
    expect(stepCategory([...tabs], "primary", -1)).toBe("social");
  });
  it("starts from Primary when the open tab is gone", () => {
    expect(stepCategory([...tabs], "forums", 1)).toBe("promotions");
  });
});

describe("anyCategoriesOn", () => {
  it("is on only for an account there is, switched on, with something picked", () => {
    expect(anyCategoriesOn(settings, [1, 2])).toBe(true);
    expect(anyCategoriesOn(settings, [2])).toBe(false);
    expect(anyCategoriesOn([{ accountId: 1, on: true, shown: [] }], [1])).toBe(false);
    expect(anyCategoriesOn([], [1])).toBe(false);
  });
});

describe("the setting", () => {
  it("starts off, with Gmail's usual tabs picked", () => {
    expect(accountCategories([], 7)).toEqual({
      accountId: 7,
      on: false,
      shown: ["promotions", "social"],
    });
    expect(accountCategories(settings, 2)).toEqual(settings[1]);
  });

  it("replaces or adds one account, keeping Gmail's order and never Primary", () => {
    const next = withAccountCategories(settings, {
      accountId: 2,
      on: true,
      shown: ["forums", "primary", "social"],
    });
    expect(next[1]).toEqual({ accountId: 2, on: true, shown: ["social", "forums"] });
    expect(next[0]).toBe(settings[0]);
    expect(withAccountCategories([], { accountId: 3, on: true, shown: ["social"] })).toEqual([
      { accountId: 3, on: true, shown: ["social"] },
    ]);
  });
});
