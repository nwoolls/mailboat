import type { Editor } from "@tiptap/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import type { Identity, Template } from "../../../platform/tauri/bindings";
import { accelLabel, imeKey, primaryKey } from "../../../shared/lib/platform";
import { useSaveTemplate, useTemplateAction, useTemplates } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { TemplateIcon } from "../../../shared/ui/icons";
import { type Draft, textToHtml } from "../../compose/model/draft";
import { templateIdentity, withTemplateFields } from "../model/apply";
import {
  type FieldValues,
  fillBody,
  fillSubjectHtml,
  subjectText,
  startingValues,
  withoutFieldMarks,
} from "../model/fields";
import { FillInDialog } from "./FillInDialog";
import { focusWhereItWas, insertHtmlAtCursor } from "./fieldNode";
import { openTemplateSettings, TemplatePicker } from "./TemplatePicker";

/**
 * The composer's Templates button (and ⇧⌘T): the list to pick from, Fill
 * in for a template with fields, then the template's text at the cursor as
 * one undo step. In a new message it also fills From, the people and the
 * subject where they're empty; a reply only gets the text. The signature
 * and the quote sit outside the text, so they're never touched.
 */
export function ComposerTemplates({
  editor,
  draft,
  identities,
  open,
  onOpenChange,
  onChange,
  disabled,
  className = "",
}: {
  className?: string;
  editor: Editor | null;
  draft: Draft;
  identities: Identity[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (change: (d: Draft) => Draft) => void;
  disabled?: boolean;
}) {
  const templates = useTemplates().data;
  const used = useTemplateAction();
  const [filling, setFilling] = useState<{ template: Template; initial: FieldValues } | null>(null);
  const [savingAs, setSavingAs] = useState(false);

  // A new message started from a template in ⌘K: it goes in once both the
  // editor and the list are ready. One with fields opens Fill in, set here
  // during render (once) rather than from an effect. Fill in keeps that copy
  // of the template, so a refresh of the list while it's open changes
  // nothing; the effect below takes the template off the draft, so a card
  // shown again (after Settings minimized it) doesn't open Fill in again.
  const pending = draft.pendingTemplate;
  const [pendingOpened, setPendingOpened] = useState(false);
  const pendingTemplate =
    pending !== undefined && !pendingOpened && editor && templates
      ? templates.find((x) => x.id === pending)
      : undefined;
  if (pendingTemplate && pendingTemplate.fields.length > 0) {
    setPendingOpened(true);
    setFilling(fillingFor(pendingTemplate));
  }

  // Fill in closes first (at once), so the text can take focus: nothing
  // outside a modal dialog can while it's open.
  const closeFillIn = () => flushSync(() => setFilling(null));
  const insert = (t: Template, values: FieldValues) => {
    closeFillIn();
    putIn(t, values);
  };
  const putIn = (t: Template, values: FieldValues) => {
    if (!editor || editor.isDestroyed) return;
    const body = fillBody(t.body, t.fields, values);
    // The subject as the subject line shows it (a field left empty kept as
    // a field), and as plain text, which is what's sent.
    const subjectHtml = t.subject ? fillSubjectHtml(t.subject, t.fields, values) : "";
    const subject = subjectText(subjectHtml);
    // From, people and subject first: putting the text in counts as writing,
    // after which From no longer changes.
    onChange((d) => {
      const next = withTemplateFields(d, t, identities, subject);
      // Only when this template supplies the subject: a new message whose
      // subject was empty. A subject already there is kept as it is.
      const supplies = d.kind === "new" && d.subject.trim() === "" && subject !== "";
      // Its HTML only while a field is left in it; otherwise it's plain text.
      const waiting = subjectHtml.includes("data-field") ? subjectHtml : undefined;
      return supplies ? { ...next, subjectHtml: waiting } : next;
    });
    if (body.trim()) insertHtmlAtCursor(editor, body);
    else focusWhereItWas(editor);
    used.mutate({ id: t.id, action: "used" });
  };
  // Fill in's template and starting values. What the message will have
  // once the template is in: its people if it has none, and its From if
  // nothing is written yet, which "your first name" is taken from.
  function fillingFor(t: Template) {
    const to = draft.kind === "new" && draft.to.length === 0 ? t.to : draft.to;
    const identity = templateIdentity(draft, t, identities);
    const from = identity ? { name: identity.name, email: identity.email } : draft.from;
    return { template: t, initial: startingValues(t.fields, { to, from, now: new Date() }) };
  }
  const pick = (t: Template) => {
    onOpenChange(false);
    if (t.fields.length === 0) return insert(t, {});
    setFilling(fillingFor(t));
  };

  // Once the editor and the list are ready, the pending template comes off
  // the draft. One without fields (or one deleted meanwhile) goes in
  // straight away: that's the editor, so it's an effect. One with fields
  // has opened Fill in by now (above, in the same render). `putIn` reads
  // the draft as it is now, which is what's wanted.
  //
  // It waits for a microtask, which the cleanup cancels. React's StrictMode
  // (development builds) unmounts and mounts the card once more straight
  // after its first effects, and TipTap takes the editor off the page while
  // it does, so focus put in the text before that ended up on the page's
  // body. Only the run after that second mount goes ahead; a release
  // build has no second mount, and the microtask runs right away.
  const takePending = useEffectEvent((t: Template | undefined) => {
    onChange((d) => ({ ...d, pendingTemplate: undefined }));
    if (pendingOpened) return;
    if (t) putIn(t, {});
    else showToast({ tone: "error", message: "That template no longer exists." });
  });
  const started = useRef(false);
  useEffect(() => {
    if (pending === undefined || !editor || !templates || started.current) return;
    let live = true;
    queueMicrotask(() => {
      if (!live || started.current) return;
      started.current = true;
      takePending(templates.find((x) => x.id === pending));
    });
    return () => {
      live = false;
    };
  }, [pending, editor, templates]);

  const written = draft.text.trim() !== "" || draft.subject.trim() !== "";
  return (
    <span className={`relative flex ${className}`}>
      <button
        type="button"
        aria-label="Templates"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`Templates (${accelLabel("Shift+Cmd+T")})`}
        disabled={disabled}
        onClick={() => onOpenChange(!open)}
        className={`flex h-7 w-7 items-center justify-center rounded-md hover:bg-selection hover:text-content disabled:opacity-35 ${
          open ? "bg-selection text-accent" : "text-content/60"
        }`}
      >
        <TemplateIcon />
      </button>
      {open && (
        <TemplatePicker
          templates={templates ?? []}
          canSaveAs={written}
          onPick={pick}
          onSaveAs={() => {
            onOpenChange(false);
            setSavingAs(true);
          }}
          onClose={() => {
            onOpenChange(false);
            if (editor) focusWhereItWas(editor);
          }}
        />
      )}
      {/* In the page's body, not inside the message's own form: a form
          can't hold another, and its keys mustn't send the message. */}
      {filling &&
        createPortal(
          <FillInDialog
            template={filling.template}
            initial={filling.initial}
            people={peoplePreview(draft, filling.template, identities)}
            onInsert={(values) => insert(filling.template, values)}
            onCancel={() => {
              closeFillIn();
              if (editor) focusWhereItWas(editor);
            }}
          />,
          document.body,
        )}
      {savingAs &&
        createPortal(
          <SaveAsTemplateDialog
            draft={draft}
            onClose={() => {
              flushSync(() => setSavingAs(false));
              if (editor) focusWhereItWas(editor);
            }}
          />,
          document.body,
        )}
    </span>
  );
}

/**
 * Who a new message will be to once the template is in, by the same rules
 * as inserting it (`withTemplateFields`), for Fill in to show; none when the
 * template adds no one or the message is a reply.
 */
function peoplePreview(draft: Draft, t: Template, identities: Identity[]) {
  if (draft.kind !== "new" || t.to.length + t.cc.length + t.bcc.length === 0) return null;
  const { to, cc, bcc } = withTemplateFields(draft, t, identities, "");
  return { to, cc, bcc };
}

/**
 * Save as template: what's written (and the subject and people, if
 * ticked) as a new template. "Save and edit" opens it in Settings, for
 * adding fields. The signature (under the text, as in Send again's copy),
 * a reply's quote and attachments are never part of it. Also used for an
 * email you sent (its menu's Save as template).
 */
/**
 * What Keep From and the people would keep that isn't the original's, from
 * Send again's note (review): a Bcc Gmail couldn't give, an address that's
 * no longer yours.
 */
function peopleNotes(draft: Draft): string[] {
  const note = draft.sendAgainNote;
  if (!note) return [];
  return [
    note.bccUnknown && "The original’s Bcc couldn’t be read from Gmail, so it isn’t kept.",
    note.fromNoLongerYours &&
      `It was sent from ${note.fromNoLongerYours}, which is no longer one of your addresses, so From is ${draft.from.email}.`,
  ].filter((l): l is string => !!l);
}

export function SaveAsTemplateDialog({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const [name, setName] = useState(draft.subject.trim());
  const hasSubject = draft.kind === "new" && draft.subject.trim() !== "";
  // Also when Gmail couldn't give the Bcc (sent only to Bcc): From can
  // still be kept, and the note says the Bcc can't (review).
  const hasPeople =
    draft.kind === "new" &&
    (draft.to.length + draft.cc.length + draft.bcc.length > 0 || !!draft.sendAgainNote?.bccUnknown);
  const [keepSubject, setKeepSubject] = useState(hasSubject);
  const [keepPeople, setKeepPeople] = useState(false);
  const save = useSaveTemplate();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    el?.querySelector("input")?.select();
    return () => el?.close();
  }, []);
  const submit = (thenEdit: boolean) =>
    save.mutate(
      {
        id: null,
        input: {
          name,
          from: keepPeople ? draft.from.email : null,
          to: keepPeople ? draft.to : [],
          cc: keepPeople ? draft.cc : [],
          bcc: keepPeople ? draft.bcc : [],
          subject: keepSubject ? textToHtml(draft.subject) : "",
          body: withoutFieldMarks(draft.html),
          fields: [],
        },
      },
      {
        onSuccess: (t) => {
          onClose();
          showToast({ message: `Saved as the template “${t.name}”` });
          if (thenEdit) openTemplateSettings({ edit: t.id });
        },
      },
    );
  const check = "flex items-center gap-2";
  return (
    <dialog
      ref={ref}
      aria-labelledby="save-template-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!save.isPending) onClose();
      }}
      onKeyDown={(e) => {
        // React passes keys up its own tree, portal or not: none reach the message.
        e.stopPropagation();
        if (e.key === "Enter" && primaryKey(e) && !save.isPending && !imeKey(e)) {
          e.preventDefault();
          submit(false);
        }
      }}
      className="dialog m-auto w-[26rem] max-w-[92vw] rounded-xl p-5 text-[13px] text-content"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          // React passes a submit up its own tree, through the portal, to
          // the message's form, whose submit sends.
          e.stopPropagation();
          submit(false);
        }}
      >
        <h2 id="save-template-title" className="mb-3 text-sm font-semibold">
          Save as template
        </h2>
        <label className="grid gap-1">
          <span className="text-content/70">Name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-7 rounded-md bg-transparent px-2 ring-1 ring-stroke outline-none focus-visible:ring-2 focus-visible:ring-accent/70"
          />
        </label>
        {(hasSubject || hasPeople) && (
          <div className="mt-3 grid gap-1.5">
            {hasSubject && (
              <label className={check}>
                <input
                  type="checkbox"
                  checked={keepSubject}
                  onChange={(e) => setKeepSubject(e.target.checked)}
                />
                Keep the subject
              </label>
            )}
            {hasPeople && (
              <label className={check}>
                <input
                  type="checkbox"
                  checked={keepPeople}
                  onChange={(e) => setKeepPeople(e.target.checked)}
                />
                Keep From and the people it’s to
              </label>
            )}
            {keepPeople &&
              peopleNotes(draft).map((line) => (
                <p key={line} role="note" className="text-xs text-content/60">
                  {line}
                </p>
              ))}
          </div>
        )}
        <p className="mt-3 text-xs text-content/50">
          Attachments and the signature under the message aren’t kept. Add fields to fill in each
          time in Settings → Templates.
        </p>
        {save.error && <p className="selectable mt-3 text-xs text-danger">{save.error.message}</p>}
        <div className="mt-4 flex items-center gap-2">
          <span className="flex-1" />
          <button
            type="button"
            disabled={save.isPending}
            onClick={onClose}
            className="h-7 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => submit(true)}
            className="h-7 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            Save and edit
          </button>
          <button
            type="submit"
            title={accelLabel("Cmd+Enter")}
            disabled={save.isPending}
            className="h-7 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-50"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
