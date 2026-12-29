import { describe, expect, it } from "vitest";
import type { MessageId, MessageMeta } from "../../../platform/tauri/bindings";
import { messageCount, printedHeader, printedMessages } from "./print";

function message(over: Partial<MessageMeta>): MessageMeta {
  return {
    id: 1,
    accountId: 1,
    threadId: 1,
    from: { name: "Maya Chen", email: "maya@x.example" },
    to: [{ name: "Priya Raman", email: "priya@x.example" }],
    cc: [],
    bcc: [],
    subject: "Venue walkthrough",
    snippet: "",
    internalDate: Date.UTC(2026, 10, 12, 17, 14),
    unread: false,
    starred: false,
    hasAttachments: false,
    draft: false,
    trashed: false,
    inInbox: true,
    labelIds: [],
    unsubscribe: { state: "none" },
    reaction: null,
    canReact: false,
    ...over,
  };
}

describe("printed conversation", () => {
  it("holds every sent email, oldest first, and no drafts", () => {
    const list = [
      message({ id: 3, internalDate: 300 }),
      message({ id: 1, internalDate: 100 }),
      message({ id: 4, internalDate: 400, draft: true }),
      message({ id: 2, internalDate: 200 }),
    ];
    expect(printedMessages(list).map((m) => m.id)).toEqual([1, 2, 3]);
    // Emoji reactions too, though the reader folds them.
    const reaction = message({ id: 5, internalDate: 500, reaction: { emoji: "👍", on: 1 } });
    expect(printedMessages([...list, reaction]).map((m) => m.id)).toEqual([1, 2, 3, 5]);
    // The conversation as given is left as it was.
    expect(list.map((m) => m.id)).toEqual([3, 1, 4, 2]);
  });

  it("holds only the email chosen from its menu, never a draft", () => {
    const list = [
      message({ id: 1, internalDate: 100 }),
      message({ id: 2, internalDate: 200 }),
      message({ id: 3, internalDate: 300, draft: true }),
    ];
    expect(printedMessages(list, 2 as MessageId).map((m) => m.id)).toEqual([2]);
    expect(printedMessages(list, 3 as MessageId)).toEqual([]);
    expect(printedMessages(list, 9 as MessageId)).toEqual([]);
  });

  it("names the sender and recipients in full, leaving out empty lines", () => {
    const header = printedHeader(
      message({
        cc: [{ name: null, email: "jordan@x.example" }],
      }),
      "en-US",
    );
    expect(header.from).toBe("Maya Chen <maya@x.example>");
    expect(header.recipients).toEqual([
      "To: Priya Raman <priya@x.example>",
      "Cc: jordan@x.example",
    ]);
    expect(header.date).toMatch(/2026/);
    expect(printedHeader(message({ to: [] })).recipients).toEqual([]);
  });

  it("counts messages", () => {
    expect(messageCount(1)).toBe("1 message");
    expect(messageCount(3)).toBe("3 messages");
  });
});
