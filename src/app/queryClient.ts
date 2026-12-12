import { QueryClient } from "@tanstack/react-query";

/**
 * The app's query client. Every query and mutation calls the Rust side,
 * which reads the local cache or does its own networking.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // Data is local (SQLite via IPC); refreshes are driven by sync events.
      // TanStack's default network mode ("online") doesn't call a query at
      // all while the computer is offline, so a list marked out of date
      // there waited for the network before reading the cache again.
      // "offlineFirst" always makes the first call; only a retry after a
      // failure waits for the connection. A query that fails without Gmail
      // (an email's body not downloaded yet, Show original) keeps waiting
      // offline, then goes on by itself, as before; one with
      // `retry: false` (the AI's answers, a rule's match count) shows its
      // error instead, and is asked again once the connection is back.
      // Those whose Rust command answers "unavailable" rather than failing
      // (an invitation's calendar, rules, the vacation reply), and an
      // email opened without its inline images, ask again on reconnecting
      // (`refetchOnReconnect: "always"` in `queries.ts`).
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: 1,
        networkMode: "offlineFirst",
      },
      // TanStack's default ("online") pauses a mutation while the computer
      // is offline, so a local change (an account's color, a setting) would
      // wait for the network and be lost if the app quit first. A mutation
      // that does need Gmail fails with the command's own error instead,
      // except the actions on mail (`useThreadAction`, `useEmailChange`)
      // and loading older mail (`useOlderMail`), which keep waiting for the
      // connection, so an archive made offline still reaches Gmail once
      // it's back.
      mutations: { networkMode: "always" },
    },
  });
}
