import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { imeKey, primaryKey } from "../../../shared/lib/platform";
import type { LocalStore } from "../../../shared/lib/localStore";
import { AiIcon, ClearIcon, LinkIcon } from "../../../shared/ui/icons";
import { PROVIDER_NAMES } from "../../ai/model/providers";
import { Shimmer, ThinkingSparkle } from "../../ai/ui/paced";
import type { EmailForm, FormPrefs } from "../model/emailForm";
import type { useFormFields } from "./useFormFields";

export const FIELD =
  "rounded-md bg-selection px-2 outline-none placeholder:text-content/40 focus-visible:ring-2 focus-visible:ring-accent/70";
export const CLEAR =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-content/55 hover:bg-selection hover:text-content";
export const BUTTON = "h-7 shrink-0 rounded-md bg-selection px-3 hover:bg-selection-strong";
export const PRIMARY =
  "h-7 shrink-0 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-60";

/**
 * The form over the reader that makes something from an email: a task or an
 * event. Its heading, the line that says AI is filling it in, its fields
 * (`children`), and its footer. Designed with the owner, 2026-12-27.
 */
export function FormDialog({
  form,
  reopened,
  heading,
  icon,
  where,
  fields,
  first,
  children,
  error,
  setError,
  prefs,
  addLabel,
  canAdd,
  instead,
  onAdd,
  onClose,
}: {
  form: EmailForm;
  /** It opened by itself, for something that couldn't be added. */
  reopened: boolean;
  heading: string;
  icon: ReactNode;
  /** Where it goes, at the heading's end. */
  where: ReactNode;
  fields: Pick<ReturnType<typeof useFormFields>, "asked" | "fill" | "reading" | "skip">;
  /** The field to start in. */
  first: RefObject<HTMLInputElement | null>;
  children: ReactNode;
  error: string | null;
  setError: (error: string | null) => void;
  /** Its Archive checkbox, as last left. */
  prefs: LocalStore<FormPrefs>;
  addLabel: string;
  canAdd: boolean;
  /** A button in place of Add, while something has to be done first. */
  instead: ReactNode;
  /** Saves it; the form stays open, saying why, if that fails. */
  onAdd: (archive: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const { asked, fill, reading, skip } = fields;
  const { archive } = prefs.use();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    // One that opens again by itself can come while the person is typing
    // somewhere else, so no field takes what they type next.
    if (reopened) el?.focus();
    else first.current?.select();
    return () => el?.close();
  }, [reopened, first]);

  // Not while fields wait: what's added is what the form shows.
  const ready = canAdd && !instead && !busy && !reading;
  // A second press can come before the button is seen to be off.
  const adding = useRef(false);
  const add = () => {
    if (!ready || adding.current) return;
    adding.current = true;
    setBusy(true);
    setError(null);
    onAdd(form.inInbox && archive).catch((e: unknown) => {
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
          <span className="shrink-0 text-content/55">{icon}</span>
          <h2 id={`${id}-heading`} className="shrink-0 text-sm font-semibold">
            {heading}
          </h2>
          <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-content/55">
            {where}
          </span>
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
                  skip();
                  first.current?.focus();
                }}
                className="rounded px-1 underline-offset-2 hover:text-content hover:underline"
              >
                Skip
              </button>
            )}
          </div>
        )}
        <div className="mt-4 flex flex-col gap-2.5">{children}</div>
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
                onChange={(e) => prefs.set({ archive: e.target.checked })}
              />
              Archive the {form.more ? "conversation" : "email"}
            </label>
          )}
          <button type="button" disabled={busy} onClick={onClose} className={BUTTON}>
            Cancel
          </button>
          {/* Each its own button (`key`): one turned into another while it's
              clicked would take the click too, and add it. */}
          {instead ?? (
            <button key="add" type="submit" disabled={!ready} className={PRIMARY}>
              {addLabel}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

/** A field with its label beside it. */
export function FieldRow({
  id,
  label,
  children,
}: {
  /** The field's; without one the row is a group with the label's name. */
  id?: string;
  label: string;
  children: ReactNode;
}) {
  const words = "w-14 shrink-0 pt-2 text-xs text-content/55";
  return id === undefined ? (
    <div role="group" aria-label={label} className="flex gap-2">
      <span aria-hidden="true" className={words}>
        {label}
      </span>
      {children}
    </div>
  ) : (
    <div className="flex gap-2">
      <label htmlFor={id} className={words}>
        {label}
      </label>
      {children}
    </div>
  );
}

/** "Link to this email in Gmail", which goes after the notes. */
export function LinkRow({ onRemove }: { onRemove: () => void }) {
  return (
    <div className="flex items-center gap-1.5 pl-16 text-xs text-content/70">
      <LinkIcon size={13} className="shrink-0 text-content/55" />
      Link to this email in Gmail
      <button
        type="button"
        aria-label="Leave out the link"
        title="Leave out the link"
        onClick={onRemove}
        className={CLEAR}
      >
        <ClearIcon size={12} />
      </button>
    </div>
  );
}

function FillLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className="flex w-4 shrink-0 justify-center">{icon}</span>
      <span>{children}</span>
    </>
  );
}
