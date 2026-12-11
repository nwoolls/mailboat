import type { Label, LabelId } from "../../../platform/tauri/bindings";

/** A label, or a group of labels sharing a "/" prefix, in the sidebar. */
export type LabelNode = {
  /** Stable within one account: the path, joined with "/". */
  key: string;
  /** What the row shows: its part of the name, exactly as in Gmail. */
  name: string;
  /** The label itself; null for a group that only exists as a prefix. */
  label: Label | null;
  children: LabelNode[];
};

/**
 * The account's labels as a tree, nested on "/" as in Gmail, sorted by
 * name. Names are split as they are, with nothing trimmed or dropped.
 * Groups only appear with two or more entries: a lone chain like
 * "[Gmail]/Trash/Sent" stays one row, showing that name.
 */
export function labelTree(labels: Label[]): LabelNode[] {
  const root: LabelNode = { key: "", name: "", label: null, children: [] };
  for (const label of labels) {
    let node = root;
    label.name.split("/").forEach((part, i) => {
      const key = i === 0 ? part : `${node.key}/${part}`;
      let child = node.children.find((c) => c.key === key);
      if (!child) {
        child = { key, name: part, label: null, children: [] };
        node.children.push(child);
      }
      node = child;
    });
    if (node !== root) node.label = label;
  }
  return tidy(root.children);
}

function tidy(nodes: LabelNode[]): LabelNode[] {
  return nodes
    .map((node) => {
      const children = tidy(node.children);
      const only = children[0];
      if (!node.label && children.length === 1 && only) {
        return { ...only, name: `${node.name}/${only.name}` };
      }
      return { ...node, children };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** True when the node is, or contains, the given label. */
export function containsLabel(node: LabelNode, id: LabelId): boolean {
  return node.label?.id === id || node.children.some((c) => containsLabel(c, id));
}
