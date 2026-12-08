import { describe, expect, it } from "vitest";
import { emailStillOpen } from "./emailActions";

const open = {
  thread: { id: 7 },
  messages: [
    { id: 1, draft: false },
    { id: 2, draft: true },
  ],
};

describe("an email can still be acted on", () => {
  it("when it's in the open conversation", () => {
    expect(emailStillOpen(open, { threadId: 7, messageId: 1 })).toBe(true);
  });

  it("not once another conversation is open, or none has loaded", () => {
    expect(emailStillOpen(open, { threadId: 8, messageId: 1 })).toBe(false);
    expect(emailStillOpen(undefined, { threadId: 7, messageId: 1 })).toBe(false);
  });

  it("not once it's gone from the conversation, or is a draft", () => {
    expect(emailStillOpen(open, { threadId: 7, messageId: 9 })).toBe(false);
    expect(emailStillOpen(open, { threadId: 7, messageId: 2 })).toBe(false);
  });
});
