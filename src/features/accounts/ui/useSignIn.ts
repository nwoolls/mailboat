import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { signInErrorMessage } from "../model/signIn";

export type SignIn = ReturnType<typeof useSignIn>;

/** Browser sign-in for a new (or re-authorizing) account, with cancel. */
export function useSignIn() {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ hint, paid }: { hint: string | null; paid: boolean }) =>
      unwrap(commands.accountAdd(hint, paid)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.accounts });
      void qc.invalidateQueries({ queryKey: keys.syncStates });
      void qc.invalidateQueries({ queryKey: keys.oauthSetup });
      // Invitation cards that asked for this sign-in can answer now.
      void qc.invalidateQueries({ queryKey: ["invite"] });
      void qc.invalidateQueries({ queryKey: keys.rules });
      void qc.invalidateQueries({ queryKey: keys.vacations });
      // The demo's last account brings its saved searches and mail servers.
      void qc.invalidateQueries({ queryKey: keys.savedSearches });
      void qc.invalidateQueries({ queryKey: keys.smtpIdentities });
    },
  });
  return {
    /**
     * Signs in `loginHint`'s account again, or a new one. `paid` asks for
     * the paid route for a new account (the first-launch screens); the app
     * otherwise keeps each account's route.
     */
    start: (loginHint: string | null = null, paid = false) =>
      mutation.mutate({ hint: loginHint, paid }),
    cancel: () => void commands.accountAddCancel(),
    pending: mutation.isPending,
    /** Whose sign-in is running or failed: an address, null for a new account, undefined before any. */
    hint: mutation.variables?.hint,
    error: signInErrorMessage(mutation.error),
  };
}
