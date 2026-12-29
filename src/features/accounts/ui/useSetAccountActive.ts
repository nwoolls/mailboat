import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AccountId } from "../../../platform/tauri/bindings";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { saveOpenDrafts } from "../../compose/ui/useCompose";
import { mailChanges } from "../../mailbox/model/accountQueue";

/**
 * Turns an account on or off (Settings → Accounts). Turning it off waits
 * for messages being sent (Undo send's wait too), drafts being saved and
 * the account's changes on their way to Gmail.
 */
export function useSetAccountActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ account, on }: { account: AccountId; on: boolean }) => {
      // Drafts that can't reach Gmail are kept on this computer.
      if (!on) await saveOpenDrafts();
      return mailChanges.run(account, () => unwrap(commands.accountSetActive(account, on)));
    },
    // Every list, count and picker is of the accounts in use. Lists start
    // over, as some keep rows read during a visit (`keepReadRows`).
    onSuccess: () => {
      void qc.resetQueries({ queryKey: ["threads"] });
      void qc.invalidateQueries();
    },
  });
}
