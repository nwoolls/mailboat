import { describe, expect, it } from "vitest";
import type { Label } from "../../../platform/tauri/bindings";
import { filterLabels, newLabelName, pickerPlace } from "./labelPicker";

const label = (id: number, name: string): Label => ({
  id,
  accountId: 1,
  gmailLabelId: `Label_${id}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});

describe("label picker", () => {
  const labels = [label(1, "Work"), label(2, "Acme: Review"), label(3, "[Orbit]/Work notes")];

  it("filters by every typed word, sorted by name", () => {
    expect(filterLabels(labels, "").map((l) => l.id)).toEqual([3, 2, 1]);
    expect(filterLabels(labels, "work").map((l) => l.id)).toEqual([3, 1]);
    expect(filterLabels(labels, "notes WORK").map((l) => l.id)).toEqual([3]);
    expect(filterLabels(labels, "zzz")).toEqual([]);
  });

  it("matches the name as Gmail spells it, colons, slashes and brackets included", () => {
    const more = [...labels, label(4, "Projects/2026"), label(5, "Foo / Bar")];
    expect(filterLabels(more, "acme:").map((l) => l.id)).toEqual([2]);
    expect(filterLabels(more, "[orbit]/work").map((l) => l.id)).toEqual([3]);
    expect(filterLabels(more, "projects/2026").map((l) => l.id)).toEqual([4]);
    expect(filterLabels(more, "foo / bar").map((l) => l.id)).toEqual([5]);
  });
});

it("offers a new label only for a fresh, complete name", () => {
  const labels = [{ name: "Work" }, { name: "Work/Acme" }];
  expect(newLabelName(labels, " Travel ")).toBe("Travel");
  expect(newLabelName(labels, "work")).toBeNull();
  expect(newLabelName(labels, "Work / Beta")).toBe("Work / Beta");
  expect(newLabelName(labels, "Work/Beta")).toBe("Work/Beta");
  expect(newLabelName(labels, "Acme: Review")).toBe("Acme: Review");
  expect(newLabelName(labels, "[Orbit]/Outbox")).toBe("[Orbit]/Outbox");
  expect(newLabelName(labels, "WORK/ACME")).toBeNull();
  expect(newLabelName(labels, "Work/")).toBeNull();
  expect(newLabelName(labels, "Work/ /Beta")).toBeNull();
  expect(newLabelName(labels, "  ")).toBeNull();
});

describe("pickerPlace", () => {
  const size = { width: 256, height: 300 };
  const big = { width: 1200, height: 800 };

  it("opens below its anchor, lined up on the anchor's side", () => {
    expect(pickerPlace({ x: 100, y: 50 }, size, big)).toEqual({ left: 100, top: 50 });
    expect(pickerPlace({ x: 900, y: 50, align: "end" }, size, big)).toEqual({
      left: 644,
      top: 50,
    });
  });

  it("opens the other way when it doesn't fit on the right", () => {
    expect(pickerPlace({ x: 1100, y: 50 }, size, big).left).toBe(844);
  });

  it("stays inside a window that shrank under the point it opened at", () => {
    // Opened at x 1100 in a wide window, then the window was made 600 wide.
    const { left } = pickerPlace({ x: 1100, y: 50 }, size, { width: 600, height: 800 });
    expect(left + size.width).toBeLessThanOrEqual(600 - 8);
    expect(left).toBeGreaterThanOrEqual(8);
  });

  it("moves up until it fits, and never above the top", () => {
    expect(pickerPlace({ x: 100, y: 700 }, size, big).top).toBe(800 - 8 - 300);
    expect(pickerPlace({ x: 100, y: 700 }, size, { width: 1200, height: 200 }).top).toBe(8);
  });
});
