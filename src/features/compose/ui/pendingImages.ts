import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/**
 * Images dropped or pasted into the message that are still being read.
 * Each keeps the place it goes, moved along as the text is edited while
 * it's read, so typing meanwhile doesn't send it somewhere else; and while
 * any is pending, the message isn't ready to send.
 */
type Places = ReadonlyMap<number, number>;
type Meta = { hold: number; at: number } | { release: number };

const key = new PluginKey<Places>("pendingImages");

export const PendingImages = Extension.create({
  name: "pendingImages",
  addProseMirrorPlugins() {
    return [
      new Plugin<Places>({
        key,
        state: {
          init: () => new Map(),
          apply(tr, places) {
            let next = places;
            if (tr.docChanged && places.size > 0)
              // Kept before anything inserted right at the place (text typed
              // after the drop, or an image dropped there later and read
              // first), so images go in the order they were dropped.
              next = new Map([...places].map(([id, at]) => [id, tr.mapping.map(at, -1)]));
            const meta = tr.getMeta(key) as Meta | undefined;
            if (meta && "hold" in meta) next = new Map(next).set(meta.hold, meta.at);
            if (meta && "release" in meta) {
              const without = new Map(next);
              without.delete(meta.release);
              next = without;
            }
            return next;
          },
        },
      }),
    ];
  },
});

/** Whether an image is still being read into the message. */
export function imagesPending(state: EditorState): boolean {
  return (key.getState(state)?.size ?? 0) > 0;
}

let lastId = 0;

/** Keeps the place `at` for an image being read; returns its ticket. */
export function holdPlace(view: EditorView, at: number): number {
  lastId += 1;
  view.dispatch(view.state.tr.setMeta(key, { hold: lastId, at }).setMeta("addToHistory", false));
  return lastId;
}

/**
 * Where the held place is now, and a transaction that lets it go (to
 * dispatch with the insertion, or on its own if nothing is inserted).
 */
export function releasePlace(view: EditorView, id: number): { at: number | null; tr: Transaction } {
  const at = key.getState(view.state)?.get(id) ?? null;
  return { at, tr: view.state.tr.setMeta(key, { release: id }) };
}
