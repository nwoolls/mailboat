import { useId, useRef, useState } from "react";
import {
  type AiProvider,
  commands,
  type MessageId,
  type NewEmailTask,
  type RefusedEmailTask,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useAppSettings, useTodoistConnect } from "../../../shared/lib/queries";
import { ClearIcon, TaskIcon } from "../../../shared/ui/icons";
import { type EmailForm, localDay } from "../../emailForms/model/emailForm";
import {
  BUTTON,
  CLEAR,
  FIELD,
  FieldRow,
  FormDialog,
  LinkRow,
  PRIMARY,
} from "../../emailForms/ui/FormDialog";
import { useFormFields } from "../../emailForms/ui/useFormFields";
import { foundInEmail, startingDraft, TASK_APP_NAMES } from "../model/task";
import { taskPrefs } from "./taskPrefs";

const ask = async (messageId: MessageId, request: number) =>
  foundInEmail(await unwrap(commands.aiTaskFields(messageId, request)));

/**
 * "Create a task…": the form over the reader, with the email's subject and
 * due today, or what AI finds in the email. Designed with the owner,
 * 2026-12-27.
 */
export function TaskDialog({
  form,
  refused,
  provider,
  onAdd,
  onClose,
}: {
  form: EmailForm;
  /** The task that wasn't added, when the form opens again for it. */
  refused: RefusedEmailTask | null;
  /** Who fills in the fields; null for no one. */
  provider: AiProvider | null;
  /** Saves the task; the form stays open, saying why, if that fails. */
  onAdd: (task: NewEmailTask, archive: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const title = useRef<HTMLInputElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const { messageId } = form;
  const fields = useFormFields({
    start: () => startingDraft(form, refused, localDay(new Date())),
    provider: refused ? null : provider,
    messageId,
    ask,
  });
  const { draft, set, waits, look } = fields;
  const [error, setError] = useState(refused?.error ?? null);
  // The date's field and its "Add a due date" take each other's place, so
  // the one that comes takes the focus the other had.
  const dateSwapped = useRef(false);
  const focusSwapped = (el: HTMLElement | null) => {
    if (el && dateSwapped.current) {
      dateSwapped.current = false;
      el.focus();
    }
  };
  const app = TASK_APP_NAMES.todoist;
  const connected = useAppSettings().data?.taskApp != null;
  // Said here: a toast would be under the form.
  const todoist = useTodoistConnect(setError);

  return (
    <FormDialog
      form={form}
      reopened={refused !== null}
      heading="New task"
      icon={<TaskIcon size={16} />}
      where={`${app} · Inbox`}
      fields={fields}
      first={title}
      error={error}
      setError={setError}
      prefs={taskPrefs}
      addLabel={`Add to ${app}`}
      canAdd={draft.title.trim() !== ""}
      instead={
        connected ? null : todoist.waiting ? (
          <button key="stop" type="button" onClick={todoist.cancel} className={BUTTON}>
            Stop waiting for the browser
          </button>
        ) : (
          // The sign-in ended: connected again here, so nothing typed is lost.
          <button
            key="connect"
            type="button"
            onClick={() => {
              setError(null);
              todoist.connect();
            }}
            className={PRIMARY}
          >
            Connect {app}…
          </button>
        )
      }
      onAdd={(archive) => onAdd({ messageId, ...draft }, archive)}
      onClose={onClose}
    >
      <FieldRow id={`${id}-title`} label="Title">
        <input
          id={`${id}-title`}
          ref={title}
          value={waits("title") ? "" : draft.title}
          aria-busy={waits("title")}
          onChange={(e) => set("title", e.target.value)}
          className={`h-8 min-w-0 flex-1 ${FIELD} ${look("title")}`}
        />
      </FieldRow>
      <FieldRow id={`${id}-due`} label="Due">
        {waits("due") ? (
          <div className="h-8 w-24 rounded-md bg-selection" />
        ) : draft.due === null ? (
          <button
            id={`${id}-due`}
            ref={focusSwapped}
            type="button"
            aria-label="Add a due date"
            onClick={() => {
              dateSwapped.current = true;
              set("due", localDay(new Date()));
            }}
            className="h-8 rounded-md px-2 text-content/55 hover:bg-selection hover:text-content"
          >
            Add a date
          </button>
        ) : (
          <div className="flex items-center gap-1">
            <input
              id={`${id}-due`}
              ref={focusSwapped}
              type="date"
              value={draft.due}
              onChange={(e) => {
                // Empty while a date is being typed.
                if (e.target.value) set("due", e.target.value);
              }}
              className={`h-8 ${FIELD} ${look("due")}`}
            />
            <button
              type="button"
              aria-label="Clear the due date"
              title="Clear the due date"
              onClick={() => {
                dateSwapped.current = true;
                set("due", null);
              }}
              className={CLEAR}
            >
              <ClearIcon size={12} />
            </button>
          </div>
        )}
      </FieldRow>
      <FieldRow id={`${id}-notes`} label="Notes">
        <textarea
          id={`${id}-notes`}
          ref={notes}
          rows={3}
          value={waits("notes") ? "" : draft.notes}
          aria-busy={waits("notes")}
          placeholder={waits("notes") ? undefined : "Add notes"}
          onChange={(e) => set("notes", e.target.value)}
          className={`min-w-0 flex-1 resize-none py-1.5 leading-normal ${FIELD} ${look("notes")}`}
        />
      </FieldRow>
      {draft.link && (
        <LinkRow
          onRemove={() => {
            set("link", false);
            notes.current?.focus();
          }}
        />
      )}
    </FormDialog>
  );
}
