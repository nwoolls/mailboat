import type { Label, LabelId } from "../../../platform/tauri/bindings";

/** A label, or a group of labels sharing a prefix, in the sidebar. */
export type LabelNode = {
  /** Stable within one account: the path, joined with "/". */
  key: string;
  /** What the row shows: its part of the name, spelled as in Gmail. */
  name: string;
  /** The label itself; null for a group that only exists as a prefix. */
  label: Label | null;
  children: LabelNode[];
};

/** One level of a label's sidebar path, and where it sits in the name. */
export type LabelPart = {
  /** Groups labels: the part without the spaces around it. */
  key: string;
  /** Where the part starts and ends in the full name. */
  start: number;
  end: number;
};

/**
 * Splits a label name into its sidebar path. "/" is Gmail's own nesting;
 * "Prefix: Name" groups by prefix too. Each part keeps its place in the
 * name, so a row can show the name as Gmail spells it.
 */
export function labelPath(name: string): LabelPart[] {
  const parts: LabelPart[] = [];
  let start = 0;
  for (const piece of name.split("/")) {
    parts.push({ key: piece.trim(), start, end: start + piece.length });
    start += piece.length + 1;
  }
  const first = parts[0];
  const prefix = first && /^([^:]+):\s+(.+)$/.exec(name.slice(first.start, first.end));
  if (first && prefix) {
    const head = prefix[1]!;
    const tail = prefix[2]!;
    parts.splice(
      0,
      1,
      { key: head.trim(), start: first.start, end: first.start + head.length },
      { key: tail.trim(), start: first.end - tail.length, end: first.end },
    );
  }
  return parts.filter((p) => p.key !== "");
}

/** A node while the tree is built. */
type Building = Omit<LabelNode, "children" | "name"> & {
  children: Building[];
  /** The first label under the node, for a group with no label of its own. */
  source: string;
  /** The parts of the path the row covers: `from` to `to`, by index. */
  from: number;
  to: number;
};

/**
 * The account's labels as a tree, sorted by name. Groups only appear with
 * two or more entries: a lone chain like "[Gmail]/Trash/Sent" stays one row,
 * showing the whole name as it is, instead of three nested levels. Two
 * labels with the same path ("Acme: Review" and "Acme/Review") each get a
 * row of their own.
 */
export function labelTree(labels: Label[]): LabelNode[] {
  const root: Building = { key: "", label: null, children: [], source: "", from: 0, to: -1 };
  for (const label of labels) {
    let node = root;
    const path = labelPath(label.name);
    path.forEach((part, i) => {
      let key = node.key ? `${node.key}/${part.key}` : part.key;
      let child = node.children.find((c) => c.key === key);
      if (child?.label && i === path.length - 1) {
        // The path is another label's: this one gets a row beside it.
        key = `${key}#${label.id}`;
        child = undefined;
      }
      if (!child) {
        child = { key, label: null, children: [], source: label.name, from: i, to: i };
        node.children.push(child);
      }
      node = child;
    });
    if (node !== root) node.label = label;
  }
  return tidy(root.children);
}

/**
 * What a row shows: its parts of the name as the label spells them (the
 * row's own label, or for a group the first label under it, whose path
 * runs through the same parts). A top-level row for a label shows the
 * whole name, empty parts (a leading or doubled "/") included.
 */
function rowName(node: Building): string {
  const name = node.label?.name ?? node.source;
  if (node.label && node.from === 0) return name.trim();
  const path = labelPath(name);
  const first = path[node.from];
  const last = path[node.to];
  return first && last ? name.slice(first.start, last.end).trim() : name;
}

function tidy(nodes: Building[]): LabelNode[] {
  return nodes
    .map((node): LabelNode => {
      const only = node.children[0];
      if (!node.label && node.children.length === 1 && only) {
        // One row for the chain, from this part to the end of the one below.
        return tidy([{ ...only, from: node.from }])[0]!;
      }
      return {
        key: node.key,
        name: rowName(node),
        label: node.label,
        children: tidy(node.children),
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** True when the node is, or contains, the given label. */
export function containsLabel(node: LabelNode, id: LabelId): boolean {
  return node.label?.id === id || node.children.some((c) => containsLabel(c, id));
}
