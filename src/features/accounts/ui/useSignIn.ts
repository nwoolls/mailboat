import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type Account, commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys, SIGN_IN } from "../../../shared/lib/queries";
import { signInErrorMessage } from "../model/signIn";

export type SignIn = ReturnType<typeof useSignIn>;

/** Browser sign-in for a new (or re-authorizing) account, with cancel. */
export function useSignIn() {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationKey: SIGN_IN,
    mutationFn: ({ hint, paid }: { hint: string | null; paid: boolean | null }) =>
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
     * Signs in `loginHint`'s account again, or a new one. `paid` is the
     * route the first-launch screens chose for the first account; left out
     * elsewhere, where the accounts (or a license here) decide. `then` runs
     * once it's over, either way, while the caller is still on screen.
     */
    start: (
      loginHint: string | null = null,
      paid: boolean | null = null,
      then?: (account: Account | null) => void,
    ) =>
      mutation.mutate(
        { hint: loginHint, paid },
        then && { onSuccess: (account) => then(account), onError: () => then(null) },
      ),
    cancel: () => void commands.accountAddCancel(),
    pending: mutation.isPending,
    /** Whose sign-in is running or failed: an address, null for a new account, undefined before any. */
    hint: mutation.variables?.hint,
    error: signInErrorMessage(mutation.error),
  };
}
