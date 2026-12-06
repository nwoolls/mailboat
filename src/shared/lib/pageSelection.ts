/**
 * Tells `send` whether the page itself (not an email, which sits in a frame
 * of its own) has text selected: once at the start, then each time that
 * changes. The right-click menu offers "Translate selection" only when the
 * page has none, so the selected text is an email's. Returns a function
 * that stops watching.
 */
export function watchPageSelection(
  doc: Pick<Document, "getSelection" | "addEventListener" | "removeEventListener">,
  send: (selected: boolean) => void,
): () => void {
  const selectedNow = () => !(doc.getSelection()?.isCollapsed ?? true);
  let last = selectedNow();
  // Said at the start too: Rust's flag may be left from a page loaded before.
  send(last);
  const check = () => {
    const selected = selectedNow();
    if (selected === last) return;
    last = selected;
    send(selected);
  };
  doc.addEventListener("selectionchange", check);
  return () => doc.removeEventListener("selectionchange", check);
}
