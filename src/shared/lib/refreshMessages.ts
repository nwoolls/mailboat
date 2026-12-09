import type { QueryClient } from "@tanstack/react-query";

/**
 * Reads the open emails again after a setting that shapes them changed
 * (Settings → Viewing → Email colors). A read still on its way is canceled
 * first: it began with the old setting, and refetching an email that has no
 * data yet would otherwise wait for that read instead of making a new one.
 */
export async function refreshOpenedMessages(qc: QueryClient) {
  await qc.cancelQueries({ queryKey: ["message"] });
  await qc.invalidateQueries({ queryKey: ["message"] });
}
