import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import {
  commands,
  type EmailTaskId,
  type MessageId,
  type NewEmailTask,
} from "../../../platform/tauri/bindings";
import { IpcError, IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { showToast, TOAST_MS } from "../../../shared/lib/toast";
import { type TaskForm, TASK_APP_NAMES } from "../model/task";

/**
 * How long a task waits before it's sent: as long as its toast offers Undo,
 * and a little more, so an Undo pressed as the toast goes still counts.
 */
export const SEND_AFTER_MS = TOAST_MS + 500;

/** What an earlier run left is looked at once, however often the window's
 *  parts mount. */
let sentLeftovers = false;

/**
 * Adding tasks from emails: saved in Rust at once, and sent to the task app
 * once Undo is over (the app may only add tasks, so it couldn't take one
 * back). One that couldn't be added comes back through `reopen`, with what
 * was typed and the reason. `ready`: the accounts have loaded, so tasks an
 * earlier run saved and never sent can go now.
 */
export function useSendTasks(reopen: (form: TaskForm) => void, ready: boolean) {
  const qc = useQueryClient();
  const reopenNow = useRef(reopen);
  useEffect(() => {
    reopenNow.current = reopen;
  });
  const refresh = useCallback(
    (email: MessageId) => void qc.invalidateQueries({ queryKey: keys.emailTasks(email) }),
    [qc],
  );
  const send = useCallback(
    async (id: EmailTaskId, form: TaskForm) => {
      try {
        await unwrap(commands.emailTaskSend(id));
      } catch (e) {
        // Rust counts the task app as disconnected now.
        if (e instanceof IpcError && e.kind === "task_app_signed_out")
          void qc.invalidateQueries({ queryKey: keys.appSettings });
        reopenNow.current({ ...form, error: e instanceof Error ? e.message : String(e) });
      } finally {
        refresh(form.messageId);
      }
    },
    [qc, refresh],
  );

  useEffect(() => {
    if (!IS_TAURI || !ready || sentLeftovers) return;
    sentLeftovers = true;
    void (async () => {
      for (const { id, task, threadId, maybeAdded } of await unwrap(commands.emailTasksUnsent())) {
        const form: TaskForm = {
          threadId,
          messageId: task.messageId,
          subject: task.title,
          // Archived when the form was sent, if it was to be.
          inInbox: false,
          typed: task,
        };
        if (maybeAdded) {
          // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
          await unwrap(commands.emailTaskForget(id));
          reopenNow.current({
            ...form,
            error: `This may already be in ${TASK_APP_NAMES.todoist}. Check there before adding it again.`,
          });
        } else {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await send(id, form);
        }
      }
    })().catch(() => {
      // Left as they are for the next start.
    });
  }, [ready, send]);

  /** Saves the task and starts its wait. Returns its Undo. */
  return useCallback(
    async (form: TaskForm, task: NewEmailTask): Promise<() => void> => {
      const { id } = await unwrap(commands.emailTaskAdd(task));
      refresh(form.messageId);
      const timer = window.setTimeout(() => void send(id, { ...form, typed: task }), SEND_AFTER_MS);
      return () => {
        window.clearTimeout(timer);
        unwrap(commands.emailTaskUndo(id))
          .then((undone) => {
            if (!undone)
              showToast({ tone: "error", message: "Too late to undo: the task was added." });
          })
          .catch((e: Error) => showToast({ tone: "error", message: `Couldn’t undo: ${e.message}` }))
          .finally(() => refresh(form.messageId));
      };
    },
    [refresh, send],
  );
}
