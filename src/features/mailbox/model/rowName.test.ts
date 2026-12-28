import { describe, expect, it } from "vitest";
import { rowName } from "./rowName";

const row = {
  unread: false,
  starred: false,
  senders: ["Maya Chen"],
  subject: "Lunch on Friday?",
  date: "Nov 3",
  messageCount: 1,
  hasAttachments: false,
  labels: { shown: [], more: 0 },
  signInCode: null,
  account: null,
  preview: null,
};

describe("rowName", () => {
  it("names who, what and when for a plain row", () => {
    expect(rowName(row)).toBe("Maya Chen, Lunch on Friday?, Nov 3");
  });

  it("puts unread and starred first, then the rest after the date", () => {
    expect(
      rowName({
        ...row,
        unread: true,
        starred: true,
        senders: ["Maya", "…", "Priya", "me"],
        messageCount: 4,
        hasAttachments: true,
        labels: { shown: ["Travel", "Waiting"], more: 1 },
        signInCode: "123456",
        account: "maya@x.example",
        preview: " See you at noon ",
      }),
    ).toBe(
      "unread, starred, Maya, Priya, me, Lunch on Friday?, Nov 3, 4 messages, has attachments, " +
        "labels Travel, Waiting and 1 more, sign-in code 123456, maya@x.example, See you at noon",
    );
  });

  it("says label for one label", () => {
    expect(rowName({ ...row, labels: { shown: ["Travel"], more: 0 } })).toBe(
      "Maya Chen, Lunch on Friday?, Nov 3, label Travel",
    );
  });

  it("says a row needs a reply first, as it's shown apart from the rest", () => {
    expect(rowName({ ...row, unread: true, needsReply: true })).toBe(
      "unread, needs reply, Maya Chen, Lunch on Friday?, Nov 3",
    );
  });

  it("fills in a missing sender or subject", () => {
    expect(rowName({ ...row, senders: [], subject: "  " })).toBe(
      "(no sender), (no subject), Nov 3",
    );
  });
});
