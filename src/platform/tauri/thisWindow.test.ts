import { describe, expect, it } from "vitest";
import { conversationOf } from "./thisWindow";

describe("conversationOf", () => {
  it("reads the conversation from its window's name", () => {
    expect(conversationOf("conversation-42")).toBe(42);
  });

  it("is null for the main window and anything else", () => {
    for (const label of ["main", "conversation-", "conversation-042", "conversation-4x", "x-4"])
      expect(conversationOf(label)).toBeNull();
  });
});
