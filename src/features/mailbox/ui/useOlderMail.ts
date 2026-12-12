import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { type Selection, selectionKey } from "../model/views";

export type OlderStatus = "idle" | "loading" | "error";

/**
 * Where a view's older mail comes from: a category of the Inbox pages the
 * Inbox's own walk, so every tab shares one cursor and one "nothing
 * older", whatever the settings; the app's query sorts what arrives
 * (owner, 2026-11-28, review round 3).
 */
export function olderSelection(s: Selection): Selection {
  return s.view.kind === "inboxCategory"
    ? { accounts: s.accounts, view: { kind: "system", label: "inbox" } }
    : s;
}

/**
 * Fetches conversations older than the cache from Gmail when a list
 * reaches its end. For a search, it asks Gmail's own search (`q=`), each
 * account at once; what Gmail matched joins the local results. Remembers (until relaunch) which views Gmail has
 * nothing older for, so they stop asking. After an error, even one
 * account's, it waits for `retry` instead of asking again on every scroll
 * (an empty view is always at its end, so it would ask again at once).
 *
 * `paged` is what Gmail is asked for, when it isn't the list shown: a saved
 * search pages as its text and accounts (`draftSelection`), so what's asked
 * and what "nothing more" is remembered under are the same text, whatever
 * its row says by the time the answer comes.
 */
export function useOlderMail(selection: Selection, paged: Selection = selection) {
  const qc = useQueryClient();
  const key = selectionKey(olderSelection(paged));
  const [exhausted, setExhausted] = useState<ReadonlySet<string>>(() => new Set());
  const mutation = useMutation({
    mutationFn: async ({ shown, asked }: { shown: Selection; asked: Selection }) => {
      const a = olderSelection(asked);
      const result = await unwrap(commands.threadsLoadOlder(a.accounts, a.view));
      if (result.failed > 0) {
        // The other accounts' rows still show; then the footer offers
        // "Try again", which asks only the accounts not yet exhausted.
        await qc.invalidateQueries({ queryKey: keys.threads(shown) });
        throw new Error("Some accounts couldn't load older mail");
      }
      return result;
    },
    // Asked for on its own when the list reaches its end: offline, it waits
    // and goes on once the connection is back, rather than failing into
    // "Try again" (the app's other mutations run offline: createQueryClient).
    networkMode: "online",
    onSuccess: async (result, { shown, asked }) => {
      if (result.exhausted)
        setExhausted((prev) => new Set(prev).add(selectionKey(olderSelection(asked))));
      // Stay "loading" until the list has the new rows, so reaching the
      // end again doesn't ask Gmail twice for the same page.
      await qc.invalidateQueries({ queryKey: keys.threads(shown) });
    },
  });
  const forThis =
    mutation.variables !== undefined &&
    selectionKey(olderSelection(mutation.variables.asked)) === key;
  const status: OlderStatus =
    forThis && mutation.isPending ? "loading" : forThis && mutation.isError ? "error" : "idle";
  return {
    /** More may be waiting in Gmail, and it's fine to ask now. */
    available: !exhausted.has(key) && status === "idle",
    /** A search (a saved search's too): the footer says "Searching Gmail…". */
    searching:
      selection.view.kind === "search" ||
      selection.view.kind === "savedSearch" ||
      selection.view.kind === "savedSearchDraft",
    /** Any view's load is running (one at a time). */
    busy: mutation.isPending,
    status,
    load: () => mutation.mutate({ shown: selection, asked: paged }),
    retry: () => mutation.mutate({ shown: selection, asked: paged }),
  };
}
