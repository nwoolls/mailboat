import { onlineManager, type QueryClient } from "@tanstack/react-query";

/**
 * Queries whose Rust command answers offline instead of failing: an email
 * with a cached body opens without the inline images not downloaded yet
 * (`attachments::inline_images`); an invitation's calendar, the rules and
 * the vacation reply come back as unavailable; a rule's match count fails
 * and doesn't retry. Each would keep that answer once the connection is
 * back (the email for good: its `staleTime` is `Infinity`).
 */
const READ_AGAIN = new Set(["invite", "rules", "vacations", "ruleMatch"]);

/** Whether a query is one of those. */
function watched(key: readonly unknown[]): boolean {
  // An opened email is `["message", id]`; the other keys under "message"
  // (a reply's quote, a draft's image rule) only read the cache.
  if (key[0] === "message") return typeof key[1] === "number";
  return READ_AGAIN.has(String(key[0]));
}

/**
 * Reads those queries again once the connection is back, when they were
 * read while offline (started offline, or still running when the
 * connection went): at once if idle, when their request ends if one is
 * still running, and when next shown if nothing shows them now (marked out
 * of date). A retry runs only online ("offlineFirst" pauses it until
 * then), so a read that had already failed once isn't read twice. Returns
 * a function that stops watching.
 */
export function readAgainOnline(client: QueryClient): () => void {
  const cache = client.getQueryCache();
  // Query hashes whose last request ran while offline.
  const offline = new Set<string>();
  const readAgain = (hash: string) => {
    offline.delete(hash);
    const query = cache.get(hash);
    if (query) void client.invalidateQueries({ queryKey: query.queryKey, exact: true });
  };
  const stopCache = cache.subscribe((event) => {
    if (event.type === "removed") {
      offline.delete(event.query.queryHash);
      return;
    }
    if (event.type !== "updated") return;
    const { query, action } = event;
    if (!watched(query.queryKey)) return;
    switch (action.type) {
      case "fetch":
        if (onlineManager.isOnline()) offline.delete(query.queryHash);
        else offline.add(query.queryHash);
        break;
      case "continue":
        // A retry that waited for the connection, now running online.
        offline.delete(query.queryHash);
        break;
      case "success":
      case "error":
        // Started offline and ended after the connection came back.
        if (offline.has(query.queryHash) && onlineManager.isOnline()) readAgain(query.queryHash);
        break;
    }
  });
  const stopOnline = onlineManager.subscribe((online) => {
    if (!online) {
      // A read running as the connection goes may answer without Gmail.
      for (const query of cache.getAll())
        if (query.state.fetchStatus === "fetching" && watched(query.queryKey))
          offline.add(query.queryHash);
      return;
    }
    // Deleting the entry being visited is safe in a Set's for…of.
    for (const hash of offline) {
      const query = cache.get(hash);
      if (!query) offline.delete(hash);
      else if (query.state.fetchStatus === "idle") readAgain(hash);
      // Failed once and waiting to retry: the retry runs online.
      else if (query.state.fetchFailureCount > 0) offline.delete(hash);
    }
  });
  return () => {
    stopCache();
    stopOnline();
  };
}
