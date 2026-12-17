import { describe, expect, it } from "vitest";
import type { Subscription } from "../../../platform/tauri/bindings";
import {
  badgeColor,
  badgeLetter,
  emailCount,
  fillFailed,
  fillStatus,
  fillTotal,
  senderSearch,
  shownRows,
  withProgress,
} from "./subscriptions";

const list = (name: string, count: number, accountId = 1): Subscription => ({
  accountId,
  key: `${name.toLowerCase()}.example`,
  name,
  address: `news@${name.toLowerCase()}.example`,
  count,
  kind: "oneClick",
  messageId: count,
});

describe("shownRows", () => {
  it("keeps a list left during the visit, dimmed, where it was", () => {
    const paperleaf = list("Paperleaf", 23);
    const ternair = list("Ternair", 18);
    const lumen = list("Lumen", 1);
    // Rust no longer lists Ternair once it's left.
    const rows = shownRows([paperleaf, lumen], [ternair]);
    expect(rows.map((r) => [r.row.name, r.left])).toEqual([
      ["Paperleaf", false],
      ["Ternair", true],
      ["Lumen", false],
    ]);
  });

  it("marks a left list still listed (read before it was left) once", () => {
    const paperleaf = list("Paperleaf", 23);
    const rows = shownRows([paperleaf], [paperleaf]);
    expect(rows).toEqual([{ row: paperleaf, left: true }]);
  });

  it("keeps the same list in two accounts apart", () => {
    const rows = shownRows([list("Paperleaf", 3, 2), list("Paperleaf", 3, 1)], []);
    expect(rows.map((r) => r.row.accountId)).toEqual([1, 2]);
  });
});

describe("fill-in progress", () => {
  it("adds up the accounts still going, and is null when none is", () => {
    expect(fillTotal([])).toBeNull();
    expect(fillTotal([{ accountId: 1, done: 5, total: 5, failed: false }])).toBeNull();
    expect(
      fillTotal([
        { accountId: 1, done: 300, total: 1000, failed: false },
        { accountId: 2, done: 40, total: 200, failed: false },
        { accountId: 3, done: 9, total: 9, failed: false },
      ]),
    ).toEqual({ done: 340, total: 1200, share: 340 / 1200 });
  });

  it("replaces an account's last report", () => {
    const fills = withProgress(
      [
        { accountId: 1, done: 25, total: 100, failed: false },
        { accountId: 2, done: 0, total: 10, failed: false },
      ],
      { accountId: 1, done: 50, total: 100, failed: false },
    );
    expect(fills).toEqual([
      { accountId: 2, done: 0, total: 10, failed: false },
      { accountId: 1, done: 50, total: 100, failed: false },
    ]);
  });

  it("notes a fill-in that stopped on an error", () => {
    expect(fillFailed([{ accountId: 1, done: 10, total: 10, failed: false }])).toBe(false);
    expect(fillFailed([{ accountId: 1, done: 10, total: 10, failed: true }])).toBe(true);
  });

  it("says how far it got", () => {
    expect(fillStatus(340, 1200)).toBe(
      "Finding mailing lists in the last 30 days of mail… 340 of 1,200 emails",
    );
  });
});

describe("row text", () => {
  it("counts emails", () => {
    expect(emailCount(1)).toBe("1 email");
    expect(emailCount(23)).toBe("23 emails");
    expect(emailCount(1200)).toBe("1,200 emails");
  });

  it("searches by sender", () => {
    expect(senderSearch("news@paperleaf.example")).toBe("from:news@paperleaf.example");
  });

  it("badges a list with its first letter or digit and a steady color", () => {
    expect(badgeLetter("paperleaf")).toBe("P");
    expect(badgeLetter("  “The Slow Web”")).toBe("T");
    expect(badgeLetter("42 Weekly")).toBe("4");
    expect(badgeLetter("…")).toBe("?");
    expect(badgeColor("paperleaf.example")).toBe(badgeColor("paperleaf.example"));
    expect(badgeColor("a")).toMatch(/^#[0-9a-f]{6}$/);
  });
});
