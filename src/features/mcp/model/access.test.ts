import { describe, expect, it } from "vitest";
import type { AccountId } from "../../../platform/tauri/bindings";
import { clientName, describeRequest, mcpAccess, NO_ACCESS, setAccess } from "./access";

const a = 1 as AccountId;
const b = 2 as AccountId;

describe("access", () => {
  it("shares nothing until turned on", () => {
    expect(mcpAccess(undefined)).toEqual(NO_ACCESS);
  });

  it("allowing drafts allows reading; stopping reading stops drafts", () => {
    const drafts = setAccess(NO_ACCESS, a, "drafts", true);
    expect(drafts).toEqual({ ...NO_ACCESS, read: [a], drafts: [a] });
    expect(setAccess(drafts, a, "read", false)).toEqual(NO_ACCESS);
    expect(setAccess(drafts, a, "drafts", false)).toEqual({ ...NO_ACCESS, read: [a] });
  });

  it("labeling and archiving each allow reading, and stopping reading stops both", () => {
    const labels = setAccess(NO_ACCESS, a, "labels", true);
    expect(labels).toEqual({ ...NO_ACCESS, read: [a], labels: [a] });
    const both = setAccess(labels, a, "archive", true);
    expect(both).toEqual({ ...NO_ACCESS, read: [a], labels: [a], archive: [a] });
    expect(setAccess(both, a, "labels", false)).toEqual({ ...NO_ACCESS, read: [a], archive: [a] });
    expect(setAccess(both, a, "read", false)).toEqual(NO_ACCESS);
  });

  it("leaves other accounts alone", () => {
    const both = setAccess(setAccess(NO_ACCESS, a, "read", true), b, "drafts", true);
    expect(setAccess(both, a, "read", false)).toEqual({ ...NO_ACCESS, read: [b], drafts: [b] });
  });

  it("reads settings saved before labels and archiving existed", () => {
    expect(mcpAccess({ read: [a], drafts: [a] })).toEqual({ ...NO_ACCESS, read: [a], drafts: [a] });
  });
});

describe("the request log", () => {
  it("names Claude's apps", () => {
    expect(clientName("claude-ai")).toBe("Claude Desktop");
    expect(clientName("cursor")).toBe("cursor");
  });

  it("says what was asked", () => {
    const e = { ok: true, subject: null };
    expect(
      describeRequest({ ...e, tool: "search_mail", detail: '"invoice": 3 conversations' }),
    ).toBe("Searched “invoice”: 3 conversations");
    expect(
      describeRequest({ ...e, tool: "read_conversation", detail: "2 emails", subject: "Lunch" }),
    ).toBe("Read “Lunch” (2 emails)");
    expect(
      describeRequest({ ...e, tool: "list_conversations", detail: "all_mail: 20 conversations" }),
    ).toBe("Listed all mail: 20 conversations");
    expect(describeRequest({ ...e, ok: false, tool: "create_draft", detail: "" })).toBe(
      "Saved a draft (refused)",
    );
    expect(describeRequest({ ...e, ok: false, tool: "read_conversation", detail: "" })).toBe(
      "Tried to read a conversation",
    );
    expect(
      describeRequest({
        ...e,
        tool: "label_conversation",
        detail: 'added "Receipts", "Travel"; removed "Old"',
        subject: "Order",
      }),
    ).toBe("Changed the labels of “Order”: added “Receipts”, “Travel”; removed “Old”");
    expect(describeRequest({ ...e, ok: false, tool: "label_conversation", detail: "" })).toBe(
      "Tried to change a conversation's labels",
    );
    expect(
      describeRequest({ ...e, tool: "archive_conversation", detail: "archived", subject: "Order" }),
    ).toBe("Archived “Order”");
    expect(
      describeRequest({ ...e, tool: "archive_conversation", detail: "not in the Inbox" }),
    ).toBe("Left a conversation as it was (not in the Inbox)");
    expect(describeRequest({ ...e, ok: false, tool: "archive_conversation", detail: "" })).toBe(
      "Tried to archive a conversation",
    );
  });
});
