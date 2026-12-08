type Page = Pick<
  Document,
  "getSelection" | "addEventListener" | "removeEventListener" | "documentElement"
>;

/**
 * Tells `send` whether the page itself (not an email, which sits in a frame
 * of its own) has text selected: once at the start, then each time that
 * changes. The right-click menu offers "Translate selection" only when the
 * page has none, so the selected text is an email's. Returns a function
 * that stops watching.
 */
export function watchPageSelection(
  doc: Page,
  send: (selected: boolean) => void,
  Observer: typeof MutationObserver = MutationObserver,
): () => void {
  const selectedNow = () => !(doc.getSelection()?.isCollapsed ?? true);
  let last = selectedNow();
  // WebKit collapses a selection whose text is removed from the page (a
  // view closing) without a `selectionchange`, so while the page has one,
  // removals are checked too.
  const removals = new Observer(check);
  function watchRemovals(on: boolean) {
    if (on) removals.observe(doc.documentElement, { childList: true, subtree: true });
    else removals.disconnect();
  }
  function check() {
    const selected = selectedNow();
    if (selected === last) return;
    last = selected;
    watchRemovals(selected);
    send(selected);
  }
  // Said at the start too: Rust's flag may be left from a page loaded before.
  send(last);
  watchRemovals(last);
  doc.addEventListener("selectionchange", check);
  return () => {
    doc.removeEventListener("selectionchange", check);
    removals.disconnect();
  };
}
