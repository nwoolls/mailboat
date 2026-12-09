/** Requests shown per page in Settings → AI → What AI apps asked for. */
export const LOG_PAGE_SIZE = 10;

/** The last page there is for `total` requests (0 when there are none). */
export function lastLogPage(total: number): number {
  return Math.max(0, Math.ceil(total / LOG_PAGE_SIZE) - 1);
}

/** "11–20 of 34": which requests a page shows, out of how many. */
export function logPageRange(page: number, shown: number, total: number): string {
  const first = page * LOG_PAGE_SIZE + 1;
  return `${first}–${first + shown - 1} of ${total}`;
}
