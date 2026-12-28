import { commands, type MessageId } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useEmailTasks } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { TaskIcon } from "../../../shared/ui/icons";
import { cardLine } from "../model/task";

/**
 * The tasks made from an email, above it in the invitation card's style.
 * What they say is what the form sent: the app can't read the task app, so
 * it doesn't know what became of them there.
 */
export function TaskCards({ messageId }: { messageId: MessageId }) {
  const tasks = useEmailTasks(messageId).data;
  return tasks?.map((task) => (
    <div
      key={task.id}
      className="message-notice-strong mb-3 flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-[13px]"
    >
      <span className="shrink-0 text-content/55">
        <TaskIcon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="selectable truncate font-medium" title={task.title}>
          {task.title}
        </div>
        <div className="mt-0.5 text-xs text-content/60">{cardLine(task)}</div>
      </div>
      {/* Once it's there, after its Undo. */}
      {task.canOpen && (
        <button
          type="button"
          onClick={() =>
            void unwrap(commands.emailTaskOpen(task.id)).catch((e: Error) =>
              showToast({ tone: "error", message: e.message }),
            )
          }
          className="shrink-0 rounded-md bg-content/8 px-3 py-1 text-xs text-content/80 transition-colors duration-[120ms] hover:bg-content/12 hover:text-content"
        >
          Open task
        </button>
      )}
    </div>
  ));
}
