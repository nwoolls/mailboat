import type {
  EmailTask,
  NewEmailTask,
  RefusedEmailTask,
  TaskApp,
  TaskFields,
} from "../../../platform/tauri/bindings";
import { type EmailForm, localDate, localDay } from "../../emailForms/model/emailForm";

export const TASK_APP_NAMES: Record<TaskApp, string> = { todoist: "Todoist" };

/** The fields a person can change. */
export type TaskDraft = Pick<NewEmailTask, "title" | "due" | "notes" | "link">;

/** The form's starting fields: the subject, due today, with the link; or
 *  those of the task that wasn't added, when the form opens again for it. */
export function startingDraft(
  form: Pick<EmailForm, "subject">,
  refused: RefusedEmailTask | null,
  today: string,
): TaskDraft {
  if (refused) {
    const { title, due, notes, link } = refused.task;
    return { title, due, notes, link };
  }
  return { title: form.subject, due: today, notes: "", link: true };
}

/** What AI read in the email, without what it says nothing about. */
export function foundInEmail({ title, due, notes }: TaskFields): Partial<TaskDraft> {
  return {
    ...(title !== null && { title }),
    ...(due !== null && { due }),
    ...(notes !== null && { notes }),
  };
}

/** "Due Thu, Dec 31", with the year when it isn't this year's. */
export function dueLine(due: string, now: Date = new Date()): string | null {
  const day = localDate(due);
  if (!day) return null;
  if (due === localDay(now)) return "Due today";
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (day.getFullYear() !== now.getFullYear()) options.year = "numeric";
  return `Due ${day.toLocaleDateString("en-US", options)}`;
}

/** The small line under a task's title on its email. */
export function cardLine(task: Pick<EmailTask, "app" | "due">, now: Date = new Date()): string {
  return [`Task in ${TASK_APP_NAMES[task.app]}`, task.due && dueLine(task.due, now)]
    .filter(Boolean)
    .join(" · ");
}
