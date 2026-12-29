import { describe, expect, it } from "vitest";
import type { MessageId } from "../../../platform/tauri/bindings";
import { foldReactions, reactionGroups } from "./reactions";

const id = (n: number) => n as MessageId;
const email = (n: number, more: { draft?: boolean; trashed?: boolean; on?: number } = {}) => ({
  id: id(n),
  draft: more.draft ?? false,
  trashed: more.trashed ?? false,
  reaction: more.on === undefined ? null : { emoji: "👍", on: id(more.on) },
});
const folded = (messages: ReturnType<typeof email>[]) => {
  const { emails, reactions } = foldReactions(messages);
  return {
    emails: emails.map((m) => m.id),
    on: [...reactions].map(([target, by]) => [target, by.map((m) => m.id)]),
  };
};

describe("which emails show as reactions", () => {
  it("puts each on the email it answers", () => {
    expect(folded([email(1), email(2, { on: 1 }), email(3), email(4, { on: 1 })])).toEqual({
      emails: [1, 3],
      on: [[1, [2, 4]]],
    });
  });

  it("keeps an email whose target isn't here", () => {
    expect(folded([email(2, { on: 1 }), email(3)])).toEqual({ emails: [2, 3], on: [] });
  });

  it("keeps a draft, and one that answers a draft", () => {
    const messages = [email(1), email(2, { on: 1, draft: true })];
    expect(folded(messages).emails).toEqual([1, 2]);
    expect(folded([email(1, { draft: true }), email(2, { on: 1 })]).emails).toEqual([1, 2]);
  });

  it("folds only beside its email: both in the Trash, or neither", () => {
    const both = [email(1, { trashed: true }), email(2, { on: 1, trashed: true })];
    expect(folded(both).emails).toEqual([1]);
    expect(folded([email(1, { trashed: true }), email(2, { on: 1 })]).emails).toEqual([1, 2]);
    expect(folded([email(1), email(2, { on: 1, trashed: true })]).emails).toEqual([1, 2]);
  });
});

it("puts everyone who used an emoji together, in order, each once", () => {
  const by = (emoji: string, name: string, address = `${name.toLowerCase()}@x.example`) => ({
    from: { name, email: address },
    reaction: { emoji, on: id(1) },
  });
  const groups = reactionGroups(
    [
      by("👍", "Maya"),
      by("🎉", "Priya"),
      by("👍", "Jordan"),
      by("👍", "Maya", "Maya@x.example"),
      by("🎉", "Maya"),
    ],
    (p) => p.name!,
    (p) => p.name === "Jordan",
  );
  expect(groups).toEqual([
    { emoji: "👍", names: ["Maya", "Jordan"], mine: true },
    { emoji: "🎉", names: ["Priya", "Maya"], mine: false },
  ]);
  expect(
    reactionGroups(
      [],
      () => "",
      () => false,
    ),
  ).toEqual([]);
});

it("counts your addresses as one person", () => {
  const from = (address: string) => ({
    from: { name: null, email: address },
    reaction: { emoji: "👍" },
  });
  const groups = reactionGroups(
    [from("me@x.example"), from("alias@x.example")],
    () => "me",
    () => true,
  );
  expect(groups).toEqual([{ emoji: "👍", names: ["me"], mine: true }]);
});
