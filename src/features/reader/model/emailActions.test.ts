import { describe, expect, it } from "vitest";
import { emailActionApplies, emailStillOpen } from "./emailActions";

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

describe("which actions an email has", () => {
  const none = { state: "none" } as const;
  it("Delete outside the Trash, Move to Inbox in it", () => {
    expect(
      emailActionApplies("delete", { trashed: false, unsubscribe: none, canReact: false }, false),
    ).toBe(true);
    expect(
      emailActionApplies("delete", { trashed: true, unsubscribe: none, canReact: false }, false),
    ).toBe(false);
    expect(
      emailActionApplies("toInbox", { trashed: true, unsubscribe: none, canReact: false }, false),
    ).toBe(true);
  });

  it("Unsubscribe only while the email offers it", () => {
    const applies = (unsubscribe: Parameters<typeof emailActionApplies>[1]["unsubscribe"]) =>
      emailActionApplies("unsubscribe", { trashed: false, unsubscribe, canReact: false }, false);
    expect(applies({ state: "offered", kind: "oneClick" })).toBe(true);
    expect(applies(none)).toBe(false);
    expect(applies({ state: "unknown" })).toBe(false);
    expect(applies({ state: "done", at: 1 })).toBe(false);
  });

  it("React only where the email takes one", () => {
    const email = { trashed: false, unsubscribe: none };
    expect(emailActionApplies("react", { ...email, canReact: true }, false)).toBe(true);
    expect(emailActionApplies("react", { ...email, canReact: false }, false)).toBe(false);
  });

  it("Create a task once a task app is connected", () => {
    const email = { trashed: false, unsubscribe: none, canReact: false };
    expect(emailActionApplies("task", email, true)).toBe(true);
    expect(emailActionApplies("task", email, false)).toBe(false);
    // An event needs no app.
    expect(emailActionApplies("event", email, false)).toBe(true);
  });
});
