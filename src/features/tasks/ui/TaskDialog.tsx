import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { commands, type AiProvider, type NewEmailTask } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { imeKey, primaryKey } from "../../../shared/lib/platform";
import { useAppSettings, useTodoistConnect } from "../../../shared/lib/queries";
import { AiIcon, ClearIcon, LinkIcon, TaskIcon } from "../../../shared/ui/icons";
import { PROVIDER_NAMES } from "../../ai/model/providers";
import { Shimmer, ThinkingSparkle } from "../../ai/ui/paced";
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
 * "Create a task…": the form over the reader, with the email's subject and
 * due today. With a `provider` (Settings → AI), the fields stay empty
 * while it reads the email, and only the line above them moves (owner); then
 * they show what it found, or those defaults, so no text is replaced under
 * the reader's eyes. What's typed
 * meanwhile stays. Designed with the owner, 2026-12-27.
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
  // Read when the form opens; it opens again (a new one) for another email.
  const [asked] = useState(form.refused ? null : provider);
  const [{ draft, changed, fill }, setState] = useState<State>(() => ({
    draft: startingDraft(form, localDay(new Date())),
    changed: new Set(),
    fill: asked ? "reading" : "none",
  }));
  const set = <K extends keyof TaskDraft>(key: K, value: TaskDraft[K]) =>
    setState((s) => ({
      ...s,
      draft: { ...s.draft, [key]: value },
      changed: new Set(s.changed).add(key),
    }));
  const reading = fill === "reading";
  /** Still to come from the provider. */
  const waits = (key: keyof TaskDraft) => reading && !changed.has(key);
  const look = (key: keyof TaskDraft) =>
    fill === "filled" && !changed.has(key) ? "ai-arrive" : "";
  const { archive } = taskPrefs.use();
  const [error, setError] = useState(form.refused?.error ?? null);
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
  const app = TASK_APP_NAMES.todoist;
  const connected = useAppSettings().data?.taskApp != null;
  // Said here: a toast would be under the form.
  const todoist = useTodoistConnect(setError);

  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    // One that opens again by itself can come while the person is typing
    // somewhere else, so no field takes what they type next.
    if (form.refused) el?.focus();
    else title.current?.select();
    return () => el?.close();
  }, [form.refused]);

  const { messageId } = form;
  useEffect(() => {
    if (!asked || !reading) return;
    let open = true;
    const request = newRequestId();
    unwrap(commands.aiTaskFields(messageId, request)).then(
      (fields) => {
        if (!open) return;
        setState((s) => {
          const filled = fillIn(s.draft, fields, s.changed);
          return { ...s, draft: filled, fill: filled === s.draft ? "none" : "filled" };
        });
      },
      // The defaults stand; the form works without it.
      () => {
        if (open) setState((s) => ({ ...s, fill: "none" }));
      },
    );
    return () => {
      open = false;
      void commands.aiCancel(request);
    };
  }, [asked, reading, messageId]);

  // Not while fields wait: what's added is what the form shows.
  const canAdd = connected && !busy && !reading && draft.title.trim() !== "";
  // A second press can come before the button is seen to be off.
  const adding = useRef(false);
  const add = () => {
    if (!canAdd || adding.current) return;
    adding.current = true;
    setBusy(true);
    setError(null);
    onAdd({ messageId, ...draft }, form.inInbox && archive).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
      adding.current = false;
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
          <div className="mt-1.5 flex h-4 items-center gap-2 text-xs text-content/55">
            <div role="status" className="flex items-center gap-2">
              {/* Its star under the heading's icon, its words under the heading. */}
              {reading ? (
                <FillLine icon={<ThinkingSparkle size={13} className="text-accent" />}>
                  <Shimmer>Filling in with {PROVIDER_NAMES[asked]}…</Shimmer>
                </FillLine>
              ) : (
                fill === "filled" && (
                  <FillLine icon={<AiIcon size={13} className="text-accent" />}>
                    Filled in with {PROVIDER_NAMES[asked]}
                  </FillLine>
                )
              )}
            </div>
            {reading && (
              <button
                type="button"
                onClick={() => {
                  setState((s) => ({ ...s, fill: "none" }));
                  title.current?.focus();
                }}
                className="rounded px-1 underline-offset-2 hover:text-content hover:underline"
              >
                Skip
              </button>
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
              value={waits("title") ? "" : draft.title}
              aria-busy={waits("title")}
              onChange={(e) => set("title", e.target.value)}
              className={`h-8 min-w-0 flex-1 ${FIELD} ${look("title")}`}
            />
          </div>
          <div className="flex gap-2">
            <label htmlFor={`${id}-due`} className={LABEL}>
              Due
            </label>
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
          </div>
          <div className="flex gap-2">
            <label htmlFor={`${id}-notes`} className={LABEL}>
              Notes
            </label>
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
              Archive the {form.more ? "conversation" : "email"}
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
          )}
        </div>
      </form>
    </dialog>
  );
}

type State = {
  draft: TaskDraft;
  /** The fields the person changed. */
  changed: ReadonlySet<keyof TaskDraft>;
  fill: "reading" | "filled" | "none";
};

function FillLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span>{children}</span>
    </>
  );
}
