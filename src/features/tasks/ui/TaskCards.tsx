import { commands, type MessageId } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useEmailTasks } from "../../../shared/lib/queries";
import { TaskIcon } from "../../../shared/ui/icons";
import { MadeCard } from "../../emailForms/ui/MadeCard";
import { cardLine } from "../model/task";

/**
 * The tasks made from an email. What they say is what the form sent: the
 * app can't read the task app, so it doesn't know what became of them there.
 */
export function TaskCards({ messageId }: { messageId: MessageId }) {
  const tasks = useEmailTasks(messageId).data;
  return tasks?.map((task) => (
    <MadeCard
      key={task.id}
      icon={<TaskIcon size={16} />}
      title={task.title}
      line={cardLine(task)}
      openLabel="Open task"
      open={task.canOpen ? () => unwrap(commands.emailTaskOpen(task.id)) : null}
    />
  ));
}
