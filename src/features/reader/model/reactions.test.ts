import { expect, it } from "vitest";
import { reactionGroups } from "./reactions";

it("puts everyone who used an emoji together, in order", () => {
  const by = (emoji: string, name: string) => ({
    emoji,
    from: { name, email: `${name.toLowerCase()}@x.example` },
  });
  const groups = reactionGroups(
    [by("👍", "Maya"), by("🎉", "Priya"), by("👍", "Jordan")],
    (p) => p.name!,
  );
  expect(groups).toEqual([
    { emoji: "👍", names: ["Maya", "Jordan"] },
    { emoji: "🎉", names: ["Priya"] },
  ]);
  expect(reactionGroups([], () => "")).toEqual([]);
});
