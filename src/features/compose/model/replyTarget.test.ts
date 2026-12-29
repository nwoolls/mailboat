import { describe, expect, it } from "vitest";
import type { MessageId } from "../../../platform/tauri/bindings";
import { newestToAnswer, replyTarget } from "./replyTarget";

const id = (n: number) => n as MessageId;
const emails = [
  { id: id(1), draft: false, trashed: false },
  { id: id(2), draft: false, trashed: false },
  { id: id(3), draft: false, trashed: false },
  { id: id(4), draft: true, trashed: false },
];

describe("which email a reply answers", () => {
  it("is the newest real email, with nothing chosen or selected", () => {
    expect(replyTarget(emails, null)).toEqual({ message: emails[2] });
  });

  it("leaves out an emoji reaction, unless the email it's on is deleted", () => {
    const reaction = { ...emails[2]!, reaction: { emoji: "👍", on: id(2) } };
    expect(replyTarget([emails[0]!, emails[1]!, reaction], null)).toEqual({ message: emails[1] });
    const deleted = { ...emails[1]!, trashed: true };
    expect(newestToAnswer([emails[0]!, deleted, reaction])).toBe(reaction);
  });

  it("leaves out a deleted email the reader folds away, unless all are deleted", () => {
    const deleted = { id: id(3), draft: false, trashed: true };
    const withDeleted = [emails[0]!, emails[1]!, deleted];
    expect(replyTarget(withDeleted, null)).toEqual({ message: emails[1] });
    const allDeleted = [{ ...emails[0]!, trashed: true }, deleted];
    expect(replyTarget(allDeleted, null)).toEqual({ message: deleted });
  });

  it("opened from the Trash, is the newest deleted email, as the others fold away there", () => {
    const older = { id: id(1), draft: false, trashed: true };
    const deleted = { id: id(2), draft: false, trashed: true };
    const mixed = [older, deleted, emails[2]!];
    // The newer of the two deleted emails.
    expect(replyTarget(mixed, null, undefined, true)).toEqual({ message: deleted });
    expect(newestToAnswer(mixed, true)).toBe(deleted);
    expect(newestToAnswer(mixed)).toBe(emails[2]);
    // Nothing in the Trash (it was restored meanwhile): the newest email.
    expect(replyTarget(emails, null, undefined, true)).toEqual({ message: emails[2] });
  });

  it("is the email holding the selection, quoting only it", () => {
    expect(replyTarget(emails, { messageId: id(1), text: "noon" })).toEqual({
      message: emails[0],
      selection: "noon",
    });
  });

  it("is the email chosen from its menu, ignoring text selected in another", () => {
    expect(replyTarget(emails, { messageId: id(3), text: "noon" }, id(1))).toEqual({
      message: emails[0],
    });
  });

  it("quotes text selected in the chosen email", () => {
    expect(replyTarget(emails, { messageId: id(2), text: "noon" }, id(2))).toEqual({
      message: emails[1],
      selection: "noon",
    });
  });

  it("is nothing when the chosen email is gone or a draft", () => {
    expect(replyTarget(emails, null, id(9))).toBeNull();
    expect(replyTarget(emails, null, id(4))).toBeNull();
  });

  it("never answers a draft, even one holding the selection", () => {
    expect(replyTarget(emails, { messageId: id(4), text: "x" })).toEqual({ message: emails[2] });
    expect(replyTarget([{ id: id(4), draft: true, trashed: false }], null)).toBeNull();
  });
});
