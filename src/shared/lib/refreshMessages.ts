import type { Query, QueryClient } from "@tanstack/react-query";

/** An open email in the reader (`keys.message(id)`), not the compose
 * queries that share the "message" prefix (quote previews, draft image
 * rules), which colors don't change. */
function isOpenedMessage(query: Query) {
  const [head, id] = query.queryKey;
  return head === "message" && typeof id === "number" && query.queryKey.length === 2;
}

/**
 * Reads the open emails again after a choice that shapes their colors
 * changed (Settings → Viewing → Email colors, or a sender's "Original
 * colors" / "Adapted colors"). A read still on its way is canceled first:
 * it began with the old choice, and refetching an email that has no data
 * yet would otherwise wait for that read instead of making a new one.
 */
export async function refreshOpenedMessages(qc: QueryClient) {
  await qc.cancelQueries({ predicate: isOpenedMessage });
  await qc.invalidateQueries({ predicate: isOpenedMessage });
}
