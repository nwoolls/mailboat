import { QueryClient } from "@tanstack/react-query";

/**
 * The app's query client. Every query and mutation calls the Rust side,
 * which reads the local cache and does its own networking (queues, retries,
 * errors), so nothing here should wait for the browser to say it's online.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // Data is local (SQLite via IPC); refreshes are driven by sync events.
      queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
      // TanStack's default ("online") pauses a mutation while the computer
      // is offline, so a local change (an account's color, a setting) would
      // wait for the network and be lost if the app quit first. A mutation
      // that does need Gmail fails with the command's own error instead.
      mutations: { networkMode: "always" },
    },
  });
}
