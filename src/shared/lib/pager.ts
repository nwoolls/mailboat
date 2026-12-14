/** One slot in a pager: a page (0-based) or a gap for pages left out. */
export type PagerItem = number | "gap";

/** Slots shown at most; long runs of pages fold into gaps to keep this. */
const SLOTS = 7;

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * The pages a pager shows for `page` of `0..=last`: every page when they
 * fit in seven slots, otherwise the first and last pages, the current one
 * with a neighbor each side, and a gap for each run left out. Near either
 * end the run there stays whole, so the pager is always seven slots wide
 * and the buttons don't move as the page changes.
 */
export function pagerItems(page: number, last: number): PagerItem[] {
  if (last + 1 <= SLOTS) return range(0, last);
  if (page <= 3) return [...range(0, 4), "gap", last];
  if (page >= last - 3) return [0, "gap", ...range(last - 4, last)];
  return [0, "gap", page - 1, page, page + 1, "gap", last];
}
