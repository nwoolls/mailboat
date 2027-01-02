import { useEffect, useRef } from "react";
import type { ThreadId } from "../platform/tauri/bindings";

/**
 * A double-click on a conversation in the list opens it in a window of its
 * own. The first click still opens it in the reader at once. In a narrow
 * window that hides the list, so the second click lands on the reader:
 * it's listened for on the whole window, and the row is the one the first
 * click was on. Returns what to call when a row is clicked.
 */
export function useDoubleClickOpens(open: (id: ThreadId) => void): (id: ThreadId) => void {
  const row = useRef<ThreadId | null>(null);
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    // `detail` counts the clicks made in the same place: 1 starts over.
    const pressed = (e: MouseEvent) => {
      if (e.detail <= 1) row.current = null;
    };
    const twice = (e: MouseEvent) => {
      const id = row.current;
      row.current = null;
      if (id !== null && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) latest.current(id);
    };
    window.addEventListener("mousedown", pressed, true);
    window.addEventListener("dblclick", twice, true);
    return () => {
      window.removeEventListener("mousedown", pressed, true);
      window.removeEventListener("dblclick", twice, true);
    };
  }, []);
  return (id) => {
    // Another row moved under the pointer between the two clicks: neither.
    row.current = row.current !== null && row.current !== id ? null : id;
  };
}
