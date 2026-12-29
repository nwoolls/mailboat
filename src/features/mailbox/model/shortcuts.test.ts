import { expect, it } from "vitest";
import { accelLabel, RETURN } from "../../../shared/lib/platform";
import { goToView, SHORTCUTS } from "./shortcuts";

it("maps Gmail's go-to letters to views", () => {
  expect(goToView("i")).toEqual({ kind: "system", label: "inbox" });
  expect(goToView("e")).toEqual({ kind: "archive" });
  expect(goToView("q")).toBeNull();
});

it("lists every go-to letter in the help", () => {
  const listed = SHORTCUTS.flatMap((g) => g.keys.map(([k]) => k));
  for (const letter of ["i", "s", "t", "d", "a", "e"]) expect(listed).toContain(`g then ${letter}`);
});

it("lists Send and archive", () => {
  const writing = SHORTCUTS.find((g) => g.group === "Writing")!.keys;
  expect(writing).toContainEqual([
    accelLabel("Shift+Cmd+Enter"),
    "Send and archive (a reply or forward)",
  ]);
});

it("lists the reading and range keys", () => {
  const listed = SHORTCUTS.flatMap((g) => g.keys.map(([k]) => k));
  for (const k of [
    `${RETURN} or o`,
    "Space",
    "n / p",
    "PgDn / PgUp",
    "⇧↓ / ⇧↑",
    `→ or ${RETURN}`,
    "→ / ←",
  ])
    expect(listed).toContain(k);
});
