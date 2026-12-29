import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import type { AccountId, ThreadId } from "../../../platform/tauri/bindings";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { closeSavedDrafts, savedDrafts, saveOpenDrafts } from "../../compose/ui/useCompose";
import { mailChanges } from "../../mailbox/model/accountQueue";
import { accountOf } from "../../mailbox/ui/useThreadAction";

/**
 * Turns an account on or off (Settings → Accounts). Turning it off waits
 * for messages being sent (Undo send's wait too), drafts being saved and
 * the account's changes on their way to Gmail. It stays on, saying why, when
 * one of those can't get there now: once it's off, none could.
 */
export function useSetAccountActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ account, on }: { account: AccountId; on: boolean }) => {
      if (on) return unwrap(commands.accountSetActive(account, true));
      await finished(qc, account);
      const drafts = savedDrafts(account);
      const saved = await mailChanges.run(account, () =>
        unwrap(commands.accountSetActive(account, false)),
      );
      closeSavedDrafts(drafts);
      return saved;
    },
    // Every list, count and picker is of the accounts in use. Lists start
    // over, as some keep rows read during a visit (`keepReadRows`).
    onSuccess: () => {
      void qc.resetQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries();
    },
  });
}

/**
 * Waits until everything written, sent or changed from the account is in
 * Gmail, what's added meanwhile too. Throws when some of it can't get there.
 */
async function finished(qc: QueryClient, account: AccountId): Promise<void> {
  if (!(await saveOpenDrafts(account)))
    throw new Error("A draft couldn’t be saved to Gmail. Try again when you’re online.");
  if (waitsForConnection(qc, account))
    throw new Error("Changes to its mail haven’t reached Gmail. Try again when you’re online.");
  const changes = mailChanges.pending(account);
  if (!changes) return;
  await changes;
  return finished(qc, account);
}

/**
 * Whether a change to the account's mail was made offline and waits for the
 * connection (`useThreadAction`, `useEmailChange`): it isn't in
 * `mailChanges` until then. One whose account isn't known counts.
 */
function waitsForConnection(qc: QueryClient, account: AccountId): boolean {
  return qc
    .getMutationCache()
    .getAll()
    .filter((m) => m.state.isPaused)
    .some((m) => {
      const vars = m.state.variables as { ids?: ThreadId[]; threadId?: ThreadId } | undefined;
      const ids = vars?.ids ?? (vars?.threadId === undefined ? [] : [vars.threadId]);
      return ids.some((id) => (accountOf(qc, id) ?? account) === account);
    });
}
