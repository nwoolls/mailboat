import { useEffect, useId, useRef, useState } from "react";
import {
  type Address,
  type AiProvider,
  commands,
  type MessageId,
  type NewEmailEvent,
  type RefusedEmailEvent,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useAccounts, useSyncStates } from "../../../shared/lib/queries";
import { CalendarIcon, ClearIcon } from "../../../shared/ui/icons";
import { useSignIn } from "../../accounts/ui/useSignIn";
import type { EmailForm } from "../../emailForms/model/emailForm";
import {
  BUTTON,
  FIELD,
  FieldRow,
  FormDialog,
  LinkRow,
  PRIMARY,
} from "../../emailForms/ui/FormDialog";
import { useFormFields } from "../../emailForms/ui/useFormFields";
import {
  foundInEmail,
  lastDay,
  moveDate,
  moveStart,
  nextHour,
  startingEvent,
  type When,
} from "../model/event";
import { eventPrefs } from "./eventPrefs";

const ask = async (messageId: MessageId, request: number) =>
  foundInEmail(await unwrap(commands.aiEventFields(messageId, request)), new Date());

/**
 * "Create an event…": the form over the reader, for the calendar of the
 * account the email is in. It starts with the subject, the next whole hour,
 * the people on the email and its text, or what AI finds in it. Designed
 * with the owner, 2026-12-27.
 */
export function EventDialog({
  form,
  refused,
  provider,
  onSignedIn,
  onAdd,
  onClose,
}: {
  form: EmailForm;
  /** The event that wasn't added, when the form opens again for it. */
  refused: RefusedEmailEvent | null;
  /** Who fills in the fields; null for no one. */
  provider: AiProvider | null;
  /** The account signed in again, which goes for its other forms too. */
  onSignedIn: () => void;
  /** Saves the event; the form stays open, saying why, if that fails. */
  onAdd: (event: NewEmailEvent, archive: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const id = useId();
  const title = useRef<HTMLInputElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const { messageId, accountId } = form;
  const fields = useFormFields({
    start: () => startingEvent(form, refused, new Date()),
    provider: refused ? null : provider,
    messageId,
    ask,
  });
  const { draft, set, setDefaults, waits, look } = fields;
  const { when } = draft;
  const { hours } = when;
  const [error, setError] = useState(refused?.error ?? null);

  // The people on the email and its text: at once when it's stored here.
  const [starting, setStarting] = useState(refused === null);
  const setLate = useRef(setDefaults);
  useEffect(() => {
    setLate.current = setDefaults;
  });
  useEffect(() => {
    if (!starting) return;
    let open = true;
    unwrap(commands.emailEventStart(messageId))
      .then((start) => open && setLate.current(start))
      // The form works without them.
      .catch(() => {})
      .finally(() => open && setStarting(false));
    return () => {
      open = false;
    };
  }, [starting, messageId]);

  // The times to go back to when All day is unticked.
  const timed = useRef(hours);
  const setWhen = (next: When) => {
    if (hours) timed.current = hours;
    set("when", next);
  };
  // A last day before the first, while it's typed ("2" of "20"): the draft
  // keeps the first day, and the field what's typed until it's left. Nothing
  // is added meanwhile, as it would be with another day than the field shows.
  const [typedLast, setTypedLast] = useState<string | null>(null);

  const account = useAccounts().data?.find((a) => a.id === accountId);
  const signedOut = useSyncStates().data?.some(
    (s) => s.accountId === accountId && s.status === "authError",
  );
  // Calendar can refuse a sign-in before the account's next sync notices.
  // An account added before the app asked for the calendar, or signed out.
  const needsSignIn =
    refused?.needsSignIn || signedOut || account?.missingPermissions.includes("calendar");
  const signIn = useSignIn();

  return (
    <FormDialog
      form={form}
      reopened={refused !== null}
      heading="New event"
      icon={<CalendarIcon size={16} />}
      where={
        account && (
          <>
            <span
              aria-hidden="true"
              className="inline-block size-2 shrink-0 rounded-full"
              style={{ background: account.color }}
            />
            <span className="truncate">{account.email}</span>
          </>
        )
      }
      fields={fields}
      first={title}
      error={error ?? signIn.error}
      setError={setError}
      prefs={eventPrefs}
      addLabel="Add to Calendar"
      canAdd={!starting && typedLast === null && draft.title.trim() !== ""}
      instead={
        !needsSignIn ? null : signIn.pending ? (
          <button key="stop" type="button" onClick={signIn.cancel} className={BUTTON}>
            Stop waiting for the browser
          </button>
        ) : (
          // Signed in from here, so nothing typed is lost.
          <button
            key="signIn"
            type="button"
            title="Your calendar needs a new sign-in to Google"
            onClick={() => {
              setError(null);
              signIn.start(account?.email ?? null, null, (signedIn) => {
                if (signedIn?.id === accountId) onSignedIn();
              });
            }}
            className={PRIMARY}
          >
            Sign in again…
          </button>
        )
      }
      onAdd={(archive) => {
        const { when: _, ...rest } = draft;
        return onAdd({ messageId, ...rest, ...when, lastDate: lastDay(when) }, archive);
      }}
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
      <FieldRow label="Starts">
        {waits("when") ? (
          <div className="h-8 w-60 rounded-md bg-selection" />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <input
              type="date"
              aria-label="First day"
              value={when.date}
              onChange={(e) => {
                // Empty while a date is being typed, as the times are.
                if (e.target.value) setWhen(moveDate(when, e.target.value));
              }}
              className={`h-8 ${FIELD} ${look("when")}`}
            />
            {hours && (
              <input
                type="time"
                aria-label="Start"
                value={hours.start}
                onChange={(e) => {
                  if (e.target.value) setWhen(moveStart({ ...when, hours }, e.target.value));
                }}
                className={`h-8 ${FIELD} ${look("when")}`}
              />
            )}
            <label className="ml-auto flex items-center gap-1.5 text-content/80">
              <input
                type="checkbox"
                checked={hours === null}
                onChange={(e) =>
                  setWhen({
                    ...when,
                    hours: e.target.checked ? null : (timed.current ?? nextHour(new Date()).hours),
                  })
                }
              />
              All day
            </label>
          </div>
        )}
      </FieldRow>
      <FieldRow label="Ends">
        {waits("when") ? (
          <div className="h-8 w-60 rounded-md bg-selection" />
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <input
              type="date"
              aria-label="Last day"
              min={when.date}
              value={typedLast ?? lastDay(when)}
              onChange={(e) => {
                const lastDate = e.target.value;
                if (!lastDate) return;
                setTypedLast(lastDate < when.date ? lastDate : null);
                setWhen({ ...when, lastDate: lastDate < when.date ? when.date : lastDate });
              }}
              onBlur={() => setTypedLast(null)}
              className={`h-8 ${FIELD} ${look("when")}`}
            />
            {hours && (
              <input
                type="time"
                aria-label="End"
                value={hours.end}
                onChange={(e) => {
                  if (e.target.value)
                    setWhen({ ...when, hours: { ...hours, end: e.target.value } });
                }}
                className={`h-8 ${FIELD} ${look("when")}`}
              />
            )}
          </div>
        )}
      </FieldRow>
      <FieldRow id={`${id}-place`} label="Where">
        <input
          id={`${id}-place`}
          value={waits("place") ? "" : draft.place}
          aria-busy={waits("place")}
          placeholder={waits("place") ? undefined : "Add a place"}
          onChange={(e) => set("place", e.target.value)}
          className={`h-8 min-w-0 flex-1 ${FIELD} ${look("place")}`}
        />
      </FieldRow>
      {draft.guests.length > 0 && (
        <FieldRow label="Guests">
          <Guests
            guests={draft.guests}
            onRemove={(guest, next) => {
              const left = draft.guests.filter((g) => g !== guest);
              set("guests", left);
              if (left.length === 0) notes.current?.focus();
              else next?.focus();
            }}
          />
          <label
            title="Google emails them an invitation"
            className="flex h-8 shrink-0 items-center gap-1.5 text-content/80"
          >
            <input
              type="checkbox"
              checked={draft.invite}
              onChange={(e) => set("invite", e.target.checked)}
            />
            Invite
          </label>
        </FieldRow>
      )}
      <FieldRow id={`${id}-notes`} label="Notes">
        <textarea
          id={`${id}-notes`}
          ref={notes}
          rows={4}
          value={waits("notes") ? "" : draft.notes}
          aria-busy={waits("notes") || starting}
          placeholder={waits("notes") || starting ? undefined : "Add notes"}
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

/** The people on the email, each with a button that leaves them out. */
function Guests({
  guests,
  onRemove,
}: {
  guests: Address[];
  /** `next`: the button to take the focus, while there is one. */
  onRemove: (guest: Address, next: HTMLElement | null | undefined) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  return (
    <ul ref={list} className="flex max-h-24 min-w-0 flex-1 flex-wrap gap-1.5 overflow-y-auto py-1">
      {guests.map((guest, i) => {
        const name = guest.name || guest.email;
        return (
          <li
            key={guest.email}
            title={guest.email}
            className="flex h-6 max-w-full items-center rounded-full bg-selection pl-2.5"
          >
            <span className="truncate">{name}</span>
            <button
              type="button"
              aria-label={`Leave out ${name}`}
              onClick={() => {
                const buttons = list.current?.querySelectorAll("button");
                onRemove(guest, buttons?.[i + 1] ?? buttons?.[i - 1]);
              }}
              className="flex size-6 shrink-0 items-center justify-center rounded-full text-content/55 hover:text-content"
            >
              <ClearIcon size={10} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
