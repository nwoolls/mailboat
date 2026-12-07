import type { InfiniteData } from "@tanstack/react-query";
import type { ThreadId, ThreadPage, ThreadSummary } from "../../../platform/tauri/bindings";
import { placeRows } from "./unreadList";

type List = InfiniteData<ThreadPage>;

const rowsById = (data: List | undefined) =>
  new Map(
    (data?.pages ?? []).flatMap((p) => p.threads.map((t): [ThreadId, ThreadSummary] => [t.id, t])),
  );

/**
 * A list changed since a refused action changed it (another action, a page
 * loaded), with only that action's rows put back as they were before it,
 * the rest of the list left as it is now:
 *
 * - a row still exactly as the action left it gets its old copy back (one
 *   changed since, by a later action on the same conversation, keeps that);
 * - a row the action took out of the list, that nothing has brought back,
 *   goes back in its place.
 *
 * Reading the list again brings most rows back anyway, as the cache put
 * them back when Gmail refused; not the Unread list's rows kept as read
 * (`keepReadRows`), which come from this copy (code review).
 */
export function withRowsBack(
  now: List,
  before: List | undefined,
  written: List | undefined,
  ids: ReadonlySet<ThreadId>,
): List {
  const old = rowsById(before);
  const wrote = rowsById(written);
  const shown = new Set<ThreadId>();
  let changed = false;
  const pages = now.pages.map((page) => ({
    ...page,
    threads: page.threads.map((t) => {
      shown.add(t.id);
      const back = old.get(t.id);
      if (!ids.has(t.id) || !back || wrote.get(t.id) !== t) return t;
      changed = true;
      return back;
    }),
  }));
  const gone = [...old.values()].filter(
    (t) => ids.has(t.id) && !wrote.has(t.id) && !shown.has(t.id),
  );
  if (!changed && gone.length === 0) return now;
  return { ...now, pages: gone.length > 0 ? placeRows(pages, gone) : pages };
}
