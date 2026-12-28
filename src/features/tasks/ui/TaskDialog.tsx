import { useEffect, useId, useRef, useState } from "react";
import { commands, type AiProvider, type NewEmailTask } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { imeKey, primaryKey } from "../../../shared/lib/platform";
import { useAppSettings, useTodoistConnect } from "../../../shared/lib/queries";
import { AiIcon, ClearIcon, LinkIcon, TaskIcon } from "../../../shared/ui/icons";
import { PROVIDER_NAMES } from "../../ai/model/providers";
import { newRequestId } from "../../ai/ui/stream";
import {
  fillIn,
  localDay,
  startingDraft,
  TASK_APP_NAMES,
  type TaskDraft,
  type TaskForm,
} from "../model/task";
import { taskPrefs } from "./taskPrefs";

const FIELD =
  "rounded-md bg-selection px-2 outline-none placeholder:text-content/40 focus-visible:ring-2 focus-visible:ring-accent/70";
const LABEL = "w-14 shrink-0 pt-2 text-xs text-content/55";
const CLEAR =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-content/55 hover:bg-selection hover:text-content";
const BUTTON = "h-7 shrink-0 rounded-md bg-selection px-3 hover:bg-selection-strong";
const PRIMARY =
  "h-7 shrink-0 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-60";

/**
 * "Create a task…": the form over the reader, open at once with the email's
 * subject and due today. `provider` (Settings → AI) then reads the email
 * and fills in what it supports, except in fields already changed here.
 * Designed with the owner, 2026-12-27.
 */
export function TaskDialog({
  form,
  provider,
  onAdd,
  onClose,
}: {
  form: TaskForm;
  /** Who fills in the fields; null for no one. */
  provider: AiProvider | null;
  /** Saves the task; the form stays open, saying why, if that fails. */
  onAdd: (task: NewEmailTask, archive: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(() => startingDraft(form, localDay(new Date())));
  const changed = useRef(new Set<keyof TaskDraft>());
  const set = <K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) => {
    changed.current.add(key);
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const { archive } = taskPrefs.use();
  const [error, setError] = useState(form.error ?? null);
  const [busy, setBusy] = useState(false);
  // The date's field and its "Add a due date" take each other's place, so
  // the one that comes takes the focus the other had.
  const dateSwapped = useRef(false);
  const focusSwapped = (el: HTMLElement | null) => {
    if (el && dateSwapped.current) {
      dateSwapped.current = false;
      el.focus();
    }
  };
  // Read when the form opens; it opens again (a new one) for another email.
  const [asked] = useState(form.typed ? null : provider);
  const [fill, setFill] = useState<"reading" | "filled" | "none">(asked ? "reading" : "none");
  const app = TASK_APP_NAMES.todoist;
  const connected = useAppSettings().data?.taskApp != null;
  const todoist = useTodoistConnect();

  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    // One that opens again by itself can come while the person is typing
    // somewhere else, so no field takes what they type next.
    if (form.error) el?.focus();
    else title.current?.select();
    return () => el?.close();
  }, [form.error]);

  const { messageId } = form;
  useEffect(() => {
    if (!asked) return;
    let open = true;
    const request = newRequestId();
    unwrap(commands.aiTaskFields(messageId, request)).then(
      (fields) => {
        if (!open) return;
        const found = fillIn(NOTHING, fields, changed.current) !== NOTHING;
        setDraft((d) => fillIn(d, fields, changed.current));
        setFill(found ? "filled" : "none");
      },
      // The defaults stand; the form works without it.
      () => {
        if (open) setFill("none");
      },
    );
    return () => {
      open = false;
      void commands.aiCancel(request);
    };
  }, [asked, messageId]);

  const canAdd = connected && !busy && draft.title.trim() !== "";
  const add = () => {
    if (!canAdd) return;
    setBusy(true);
    setError(null);
    onAdd({ messageId, ...draft }, form.inInbox && archive).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    });
  };

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-labelledby={`${id}-heading`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="dialog m-auto w-[30rem] max-w-[calc(100vw-2rem)] rounded-xl p-5 text-[13px] text-content outline-none"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
        onKeyDown={(e) => {
          // Return adds it from the title; in the notes it's a new line.
          if (e.key === "Enter" && primaryKey(e) && !imeKey(e)) {
            e.preventDefault();
            add();
          }
        }}
      >
        <div className="flex items-center gap-2">
          <TaskIcon size={16} className="shrink-0 text-content/55" />
          <h2 id={`${id}-heading`} className="text-sm font-semibold">
            New task
          </h2>
          <span className="ml-auto text-xs text-content/55">{app} · Inbox</span>
        </div>
        {/* Always there with AI on, so the fields don't move when it answers. */}
        {asked && (
          <div
            role="status"
            className="mt-1 flex h-4 items-center gap-1.5 pl-6 text-xs text-content/55"
          >
            {fill !== "none" && (
              <>
                <AiIcon size={12} className="shrink-0 text-accent" />
                {fill === "reading"
                  ? "Reading the email…"
                  : `Filled in from the email by ${PROVIDER_NAMES[asked]}`}
              </>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-col gap-2.5">
          <div className="flex gap-2">
            <label htmlFor={`${id}-title`} className={LABEL}>
              Title
            </label>
            <input
              id={`${id}-title`}
              ref={title}
              value={draft.title}
              onChange={(e) => set("title", e.target.value)}
              className={`h-8 min-w-0 flex-1 ${FIELD}`}
            />
          </div>
          <div className="flex gap-2">
            <label htmlFor={`${id}-due`} className={LABEL}>
              Due
            </label>
            {draft.due === null ? (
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
                  className={`h-8 ${FIELD}`}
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
          </div>
          <div className="flex gap-2">
            <label htmlFor={`${id}-notes`} className={LABEL}>
              Notes
            </label>
            <textarea
              id={`${id}-notes`}
              ref={notes}
              rows={3}
              value={draft.notes}
              placeholder="Add notes"
              onChange={(e) => set("notes", e.target.value)}
              className={`min-w-0 flex-1 resize-none py-1.5 leading-normal ${FIELD}`}
            />
          </div>
          {draft.link && (
            <div className="flex items-center gap-1.5 pl-16 text-xs text-content/70">
              <LinkIcon size={13} className="shrink-0 text-content/55" />
              Link to this email in Gmail
              <button
                type="button"
                aria-label="Leave out the link"
                title="Leave out the link"
                onClick={() => {
                  set("link", false);
                  notes.current?.focus();
                }}
                className={CLEAR}
              >
                <ClearIcon size={12} />
              </button>
            </div>
          )}
        </div>
        {error && (
          <p role="alert" className="selectable mt-3 text-xs text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {form.inInbox && (
            <label className="mr-auto flex items-center gap-2 text-content/80">
              <input
                type="checkbox"
                checked={archive}
                onChange={(e) => taskPrefs.set({ archive: e.target.checked })}
              />
              Archive the email
            </label>
          )}
          <button type="button" disabled={busy} onClick={onClose} className={BUTTON}>
            Cancel
          </button>
          {/* Each its own button (`key`): one turned into another while it's
              clicked would take the click too, and add the task. */}
          {connected ? (
            <button key="add" type="submit" disabled={!canAdd} className={PRIMARY}>
              Add to {app}
            </button>
          ) : todoist.waiting ? (
            <button key="stop" type="button" onClick={todoist.cancel} className={BUTTON}>
              Stop waiting for the browser
            </button>
          ) : (
            // The sign-in ended: connected again here, so nothing typed is lost.
            <button key="connect" type="button" onClick={todoist.connect} className={PRIMARY}>
              Connect {app}…
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** For asking `fillIn` whether an answer fills in anything at all. */
const NOTHING: TaskDraft = { title: "", due: null, notes: "", link: true };
