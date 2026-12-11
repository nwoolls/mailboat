import { describe, expect, it } from "vitest";
import type { Label } from "../../../platform/tauri/bindings";
import { containsLabel, labelTree } from "./labelTree";

let nextId = 1;
const label = (name: string): Label => ({
  id: nextId++,
  accountId: 1,
  gmailLabelId: `Label_${nextId}`,
  name,
  kind: "user",
  colorBg: null,
  colorFg: null,
  sidebar: "show",
  onConversations: true,
});

describe("labelTree", () => {
  it("nests on slashes, sorted by name", () => {
    const tree = labelTree([label("Notes"), label("Work/B"), label("Work/A")]);
    expect(tree.map((n) => n.name)).toEqual(["Notes", "Work"]);
    const work = tree[1]!;
    expect(work.label).toBeNull();
    expect(work.children.map((n) => n.name)).toEqual(["A", "B"]);
  });

  it("shows every lone name exactly as Gmail has it", () => {
    const names = ["Acme: Review", "Projects/2026", "Foo / Bar", "[Imap]/Outbox", "/Foo//Bar/"];
    const tree = labelTree(names.map(label));
    expect(tree.map((n) => n.name).toSorted()).toEqual(names.toSorted());
    expect(tree.every((n) => n.children.length === 0)).toBe(true);
  });

  it("doesn't group on a colon, and keeps brackets and spaces", () => {
    const tree = labelTree([
      label("Acme: Review"),
      label("Acme: Scam"),
      label("[Imap]/Outbox"),
      label("[Imap]/Drafts"),
    ]);
    expect(tree.map((n) => n.name)).toEqual(["[Imap]", "Acme: Review", "Acme: Scam"]);
    expect(tree[0]!.children.map((n) => n.name)).toEqual(["Drafts", "Outbox"]);
  });

  it("nests only on the exact prefix: 'Foo / Bar' isn't under 'Foo'", () => {
    const tree = labelTree([label("Foo"), label("Foo/Baz"), label("Foo / Bar")]);
    expect(tree.map((n) => n.name)).toEqual(["Foo", "Foo / Bar"]);
    expect(tree[0]!.children.map((n) => n.name)).toEqual(["Baz"]);
  });

  it("keeps a chain inside a group as one row", () => {
    const [projects] = labelTree([label("Projects/2026/Q1/Plans"), label("Projects/2025")]);
    expect(projects?.children.map((n) => n.name)).toEqual(["2025", "2026/Q1/Plans"]);
  });

  it("lets a label also be a group", () => {
    const [work] = labelTree([label("Work"), label("Work/A"), label("Work/B")]);
    expect(work?.label?.name).toBe("Work");
    expect(work?.children.map((n) => n.name)).toEqual(["A", "B"]);
  });

  it("finds a label inside a group", () => {
    const b = label("Work/B");
    const [work] = labelTree([label("Work/A"), b]);
    expect(containsLabel(work!, b.id)).toBe(true);
    expect(containsLabel(work!, -1)).toBe(false);
  });
});
