import { QueryClient } from "@tanstack/react-query";

/**
 * The app's query client. Every query and mutation calls the Rust side,
 * which reads the local cache or does its own networking.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      // Data is local (SQLite via IPC); refreshes are driven by sync events.
      queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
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
