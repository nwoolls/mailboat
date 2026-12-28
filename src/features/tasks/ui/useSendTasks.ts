import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import {
  commands,
  type EmailTaskId,
  type MessageId,
  type NewEmailTask,
  type RefusedEmailTask,
} from "../../../platform/tauri/bindings";
import { IpcError, IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { showToast, TOAST_MS } from "../../../shared/lib/toast";

/**
 * How long a task waits before it's sent: as long as its toast offers Undo,
 * and a little more, so an Undo pressed as the toast goes still counts.
 */
export const SEND_AFTER_MS = TOAST_MS + 500;

/** What an earlier run left is looked at once, however often the window's
 *  parts mount. */
let sentLeftovers = false;

/** A task that's waiting to be sent. */
export type WaitingTask = {
  undo: () => void;
  /** Starts the wait again, for a new toast with its Undo. False when the
   *  task has gone already, so there's nothing to offer. */
  hold: () => boolean;
};

/**
 * Adding tasks from emails: saved in Rust at once, and sent to the task app
 * once Undo is over (the app may only add tasks, so it couldn't take one
 * back). Rust keeps one that wasn't added until its form is sent again or
 * closed, and `ask` opens that form. `ready`: the accounts have loaded, so
 * tasks an earlier run saved and never sent can go now.
 */
export function useSendTasks(ask: (refused: RefusedEmailTask[]) => void, ready: boolean) {
  const qc = useQueryClient();
  const askNow = useRef(ask);
  useEffect(() => {
    askNow.current = ask;
  });
  const refresh = useCallback(
    (email?: MessageId) =>
      void qc.invalidateQueries({ queryKey: email ? keys.emailTasks(email) : ["emailTasks"] }),
    [qc],
  );
  const send = useCallback(
    async (id: EmailTaskId, email?: MessageId) => {
      try {
        await unwrap(commands.emailTaskSend(id));
      } catch (e) {
        // Rust counts the task app as disconnected now.
        if (e instanceof IpcError && e.kind === "task_app_signed_out")
          void qc.invalidateQueries({ queryKey: keys.appSettings });
        askNow.current((await unwrap(commands.emailTasksUnsent())).refused);
      } finally {
        refresh(email);
      }
    },
    [qc, refresh],
  );

  useEffect(() => {
    if (!IS_TAURI || !ready || sentLeftovers) return;
    sentLeftovers = true;
    void (async () => {
      const { waiting, refused } = await unwrap(commands.emailTasksUnsent());
      if (refused.length > 0) askNow.current(refused);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
      for (const id of waiting) await send(id);
    })().catch(() => {
      // Left as they are for the next start.
    });
  }, [ready, send]);

  /** Saves the task (in place of the refused one its form was for) and
   *  starts its wait. */
  return useCallback(
    async (task: NewEmailTask, replaces: EmailTaskId | null): Promise<WaitingTask> => {
      const { id } = await unwrap(commands.emailTaskAdd(task, replaces));
      refresh(task.messageId);
      let over = false;
      const wait = () =>
        window.setTimeout(() => {
          over = true;
          send(id, task.messageId).catch(() => {
            // Kept in Rust, which asks about it at the next start.
          });
        }, SEND_AFTER_MS);
      let timer = wait();
      return {
        undo: () => {
          window.clearTimeout(timer);
          over = true;
          unwrap(commands.emailTaskUndo(id))
            .then((undone) => {
              if (!undone)
                showToast({
                  tone: "error",
                  message: "Too late to undo: the task was already sent.",
                });
            })
            .catch((e: Error) =>
              showToast({ tone: "error", message: `Couldn’t undo: ${e.message}` }),
            )
            .finally(() => refresh(task.messageId));
        },
        hold: () => {
          if (over) return false;
          window.clearTimeout(timer);
          timer = wait();
          return true;
        },
      };
    },
    [refresh, send],
  );
}
