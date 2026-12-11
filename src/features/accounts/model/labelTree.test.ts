import { describe, expect, it } from "vitest";
import type { Label } from "../../../platform/tauri/bindings";
import { containsLabel, labelPath, labelTree } from "./labelTree";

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

const keys = (name: string) => labelPath(name).map((p) => p.key);
const parts = (name: string) => labelPath(name).map((p) => name.slice(p.start, p.end));

describe("labelPath", () => {
  it("nests on slashes and groups on a 'Prefix: ' name", () => {
    expect(keys("Work/Clients")).toEqual(["Work", "Clients"]);
    expect(keys("Acme: Scam")).toEqual(["Acme", "Scam"]);
    expect(parts("Acme: Scam/Old")).toEqual(["Acme", "Scam", "Old"]);
  });

  it("keeps brackets, and groups on the parts without the spaces around them", () => {
    expect(keys("[Gmail]/Trash/Sent")).toEqual(["[Gmail]", "Trash", "Sent"]);
    expect(keys("Foo / Bar")).toEqual(["Foo", "Bar"]);
    expect(parts("Foo / Bar")).toEqual(["Foo ", " Bar"]);
  });
});

describe("labelTree", () => {
  it("groups labels sharing a prefix, sorted by name", () => {
    const tree = labelTree([label("Notes"), label("Acme: Scam"), label("Acme: Review")]);
    expect(tree.map((n) => n.name)).toEqual(["Acme", "Notes"]);
    const acme = tree[0]!;
    expect(acme.label).toBeNull();
    expect(acme.children.map((n) => n.name)).toEqual(["Review", "Scam"]);
  });

  it("keeps a lone chain as one row, named exactly as in Gmail", () => {
    const [node] = labelTree([label("[Gmail]/Trash/Sent")]);
    expect(node?.name).toBe("[Gmail]/Trash/Sent");
    expect(node?.label?.name).toBe("[Gmail]/Trash/Sent");
    expect(node?.children).toEqual([]);
  });

  it("lets a label also be a group", () => {
    const [work] = labelTree([label("Work"), label("Work/A"), label("Work/B")]);
    expect(work?.label?.name).toBe("Work");
    expect(work?.children.map((n) => n.name)).toEqual(["A", "B"]);
  });

  it("shows every lone name as it is", () => {
    const names = ["Acme: Review", "Projects/2026", "Foo / Bar", "[Imap]/Outbox", "Notes"];
    const tree = labelTree(names.map(label));
    expect(tree.map((n) => n.name).toSorted()).toEqual(names.toSorted());
    expect(tree.every((n) => n.children.length === 0)).toBe(true);
  });

  it("names a group by its own part, and a chain inside a group by its whole rest", () => {
    const tree = labelTree([
      label("[Imap]/Outbox"),
      label("[Imap]/Drafts"),
      label("Projects/2026/Q1/Plans"),
      label("Projects/2025"),
    ]);
    expect(tree.map((n) => n.name)).toEqual(["[Imap]", "Projects"]);
    expect(tree[0]!.children.map((n) => n.name)).toEqual(["Drafts", "Outbox"]);
    expect(tree[1]!.children.map((n) => n.name)).toEqual(["2025", "2026/Q1/Plans"]);
  });

  it("groups names with and without spaces around a slash, each part trimmed", () => {
    const [foo] = labelTree([label("Foo / Bar"), label("Foo/Baz")]);
    expect(foo?.name).toBe("Foo");
    expect(foo?.children.map((n) => n.name)).toEqual(["Bar", "Baz"]);
  });

  it("gives two labels with the same path a row each, in either order", () => {
    for (const names of [
      ["Projects: Review", "Projects/Review", "Projects/2026"],
      ["Projects/Review", "Projects: Review", "Projects/2026"],
    ]) {
      const [projects] = labelTree(names.map(label));
      const rows = projects!.children.map((n) => [n.name, n.label?.name]);
      expect(rows).toEqual([
        ["2026", "Projects/2026"],
        ["Review", names[0]],
        ["Review", names[1]],
      ]);
      expect(new Set(projects!.children.map((n) => n.key)).size).toBe(3);
    }
  });

  it("shows a top-level label's whole name, empty parts included", () => {
    const [node] = labelTree([label("/Foo//Bar/")]);
    expect(node?.name).toBe("/Foo//Bar/");
  });

  it("finds a label inside a group", () => {
    const scam = label("Acme: Scam");
    const [acme] = labelTree([label("Acme: Review"), scam]);
    expect(containsLabel(acme!, scam.id)).toBe(true);
    expect(containsLabel(acme!, -1)).toBe(false);
  });
});
