import { describe, expect, it } from "vitest";
import { moveInGrid, parseRecent, pickerGroups, withRecent } from "./reactionPicker";

const all = [
  {
    name: "Smileys",
    emojis: [
      { emoji: "😀", name: "grinning face", words: ["grinning"] },
      { emoji: "😂", name: "face with tears of joy", words: ["joy"] },
    ],
  },
  { name: "Activities", emojis: [{ emoji: "🎉", name: "party popper", words: ["tada"] }] },
];
const found = (text: string) =>
  pickerGroups(all, ["🎉"], text).flatMap((g) => g.emojis.map((e) => e.emoji));

describe("the full list", () => {
  it("starts with the ones used last", () => {
    const groups = pickerGroups(all, ["🎉", "🦖"], " ");
    expect(groups.map((g) => g.name)).toEqual(["Recent", "Smileys", "Activities"]);
    expect(groups[0]!.emojis.map((e) => e.emoji)).toEqual(["🎉"]);
    expect(pickerGroups(all, [], "")).toBe(all);
  });

  it("finds by the start of any word, in any order", () => {
    expect(found("Face")).toEqual(["😀", "😂"]);
    expect(found("joy face")).toEqual(["😂"]);
    expect(found("tad")).toEqual(["🎉"]);
    expect(found("🎉")).toEqual(["🎉"]);
    expect(found("arty")).toEqual([]);
  });
});

it("moves by rows of eight, each group on rows of its own", () => {
  // Rows start at 0, 8 (two emojis), 10 (three).
  const move = (at: number, key: Parameters<typeof moveInGrid>[2]) => moveInGrid([10, 3], at, key);
  expect(move(-1, "ArrowDown")).toBe(0);
  expect(move(1, "ArrowDown")).toBe(9);
  expect(move(5, "ArrowDown")).toBe(9);
  expect(move(9, "ArrowDown")).toBe(11);
  expect(move(12, "ArrowDown")).toBe(12);
  expect(move(12, "ArrowUp")).toBe(9);
  expect(move(3, "ArrowUp")).toBe(3);
  expect(move(9, "ArrowRight")).toBe(10);
  expect(move(0, "ArrowLeft")).toBe(0);
  expect(move(12, "ArrowRight")).toBe(12);
  expect(moveInGrid([], -1, "ArrowDown")).toBe(-1);
});

it("keeps the last eight used, newest first", () => {
  const many = ["1", "2", "3", "4", "5", "6", "7", "8"];
  expect(withRecent(many, "3")).toEqual(["3", "1", "2", "4", "5", "6", "7", "8"]);
  expect(withRecent(many, "9")).toEqual(["9", "1", "2", "3", "4", "5", "6", "7"]);
  expect(parseRecent('["🎉",3]')).toEqual(["🎉"]);
  expect(parseRecent("{")).toEqual([]);
  expect(parseRecent(null)).toEqual([]);
});
