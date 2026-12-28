import {
  commands,
  type NewEmailTask,
  type RefusedEmailTask,
} from "../../../platform/tauri/bindings";
import { IpcError, unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import type { Sendable } from "../../emailForms/ui/useSendLater";

/** Tasks, for `useSendLater`. */
export const TASKS: Sendable<NewEmailTask, RefusedEmailTask> = {
  noun: "task",
  add: (task, replaces) => unwrap(commands.emailTaskAdd(task, replaces)),
  send: (id) => unwrap(commands.emailTaskSend(id)),
  undo: (id) => unwrap(commands.emailTaskUndo(id)),
  unsent: () => unwrap(commands.emailTasksUnsent()),
  cards: (email) => (email ? keys.emailTasks(email) : ["emailTasks"]),
  onRefused: (e, qc) => {
    // Rust counts the task app as disconnected now.
    if (e instanceof IpcError && e.kind === "task_app_signed_out")
      void qc.invalidateQueries({ queryKey: keys.appSettings });
  },
};
