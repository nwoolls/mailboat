import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  commands,
  type Account,
  type SmtpIdentity,
  type SmtpIdentityInput,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import {
  useRemoveSmtpIdentity,
  useSaveSmtpIdentity,
  useSmtpIdentities,
} from "../../../shared/lib/queries";
import { plainError } from "../../onboarding/model/onboarding";
import { CheckIcon } from "../../../shared/ui/icons";
import { showToast } from "../../../shared/lib/toast";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import {
  emptyForm,
  formFrom,
  needsNewPassword,
  SECURITY_LABEL,
  serverLine,
  type SmtpForm,
  toInput,
  withEmail,
  withSecurity,
} from "../model/smtpAddresses";
import { Button, Row, Segmented } from "./controls";

// Rust's messages start with their kind ("invalid input: …"), which isn't for people.
const errorText = plainError;

/**
 * Settings → Accounts, under "Send mail as": the account's addresses sent
 * through their own mail server, each with its server, Edit and Remove.
 */
export function SmtpAddressesRow({ account }: { account: Account }) {
  const mine = (useSmtpIdentities().data ?? []).filter((a) => a.accountId === account.id);
  const [editing, setEditing] = useState<SmtpIdentity | "new" | null>(null);
  const [removing, setRemoving] = useState<SmtpIdentity | null>(null);
  const remove = useRemoveSmtpIdentity();
  return (
    <>
      <Row
        label="Send through your own mail server"
        description={
          <>
            For an address at another provider. Mail goes through its server, and the copy goes in
            this account’s Sent.
            {mine.length > 0 && (
              <ul className="mt-2 divide-y divide-content/8 rounded-md border border-content/10">
                {mine.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-content/75">{a.email}</span>
                        {a.isDefault && (
                          <span className="rounded bg-content/8 px-1.5 py-px text-[11px] text-content/60">
                            Default
                          </span>
                        )}
                      </div>
                      <div className="truncate">{serverLine(a)}</div>
                    </div>
                    <Button label={`Edit ${a.email}`} onClick={() => setEditing(a)}>
                      Edit
                    </Button>
                    <Button label={`Remove ${a.email}`} onClick={() => setRemoving(a)}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        }
      >
        <Button onClick={() => setEditing("new")}>Add address…</Button>
      </Row>
      {editing && (
        <SmtpAddressDialog
          account={account}
          saved={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.email}?`}
          confirmLabel="Remove"
          danger
          busy={remove.isPending}
          error={remove.error ? errorText(remove.error) : null}
          onCancel={() => {
            remove.reset();
            setRemoving(null);
          }}
          onConfirm={() =>
            remove.mutate(
              { account: removing.accountId, id: removing.id },
              { onSuccess: () => setRemoving(null) },
            )
          }
        >
          <p>
            The address and its saved password are removed from this computer. Mail already sent
            stays in Gmail.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

const FIELD =
  "h-8 w-full min-w-0 rounded-md bg-selection px-2 outline-none focus-visible:ring-2 focus-visible:ring-accent/70";

function Field({
  label,
  children,
  className = "",
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 ${className}`}>
      <span className="text-xs text-content/55">{label}</span>
      {children}
    </label>
  );
}

/** Adding or changing an address with its own mail server. */
function SmtpAddressDialog({
  account,
  saved,
  onClose,
}: {
  account: Account;
  saved: SmtpIdentity | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<SmtpForm>(() => (saved ? formFrom(saved) : emptyForm()));
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSaveSmtpIdentity();
  const test = useMutation({
    mutationFn: (input: SmtpIdentityInput) => unwrap(commands.smtpIdentityTest(input)),
  });
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    first.current?.focus();
    return () => el?.close();
  }, []);
  const busy = save.isPending || test.isPending;
  // The fields are locked while a save or test runs (below), so what it
  // answers is about what's on screen.
  const change = (next: SmtpForm) => {
    if (busy) return;
    setForm(next);
    setProblem(null);
    test.reset();
    save.reset();
  };
  const passwordAgain = needsNewPassword(form, saved);
  const checked = () => {
    // Asked for by the hint under the field, not as an error.
    if (passwordAgain) {
      password.current?.focus();
      return null;
    }
    const r = toInput(form, account.id, saved?.id ?? null);
    if ("problem" in r) {
      setProblem(r.problem);
      return null;
    }
    return r.input;
  };
  const error = problem ?? (save.error ? errorText(save.error) : null);
  return (
    <dialog
      ref={ref}
      aria-labelledby="smtp-address-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      className="dialog m-auto w-[30rem] max-w-[calc(100vw-2rem)] rounded-xl p-5 text-[13px] text-content"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          const input = checked();
          if (!input) return;
          save.mutate(input, {
            onSuccess: () => {
              showToast({ message: saved ? "Address saved" : "Address added" });
              onClose();
            },
          });
        }}
        className="flex flex-col gap-3"
      >
        <div>
          <h2 id="smtp-address-title" className="text-sm font-semibold">
            {saved ? "Edit address" : "Add an address"}
          </h2>
          <p className="mt-1 text-xs text-content/55">
            For {account.email}. Your provider’s help pages list these settings.
          </p>
        </div>
        <fieldset disabled={busy} className="contents">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Email address">
              <input
                ref={first}
                type="email"
                value={form.email}
                spellCheck={false}
                placeholder="name@example.com"
                onChange={(e) => change(withEmail(form, e.target.value))}
                className={FIELD}
              />
            </Field>
            <Field label="Name">
              <input
                value={form.name}
                onChange={(e) => change({ ...form, name: e.target.value })}
                className={FIELD}
              />
            </Field>
          </div>
          <Field
            label={
              <>
                Reply-To <span className="text-content/40">(optional)</span>
              </>
            }
          >
            <input
              type="email"
              value={form.replyTo}
              spellCheck={false}
              placeholder={`Replies go to ${form.email.trim() || "the address you send from"}`}
              onChange={(e) => change({ ...form, replyTo: e.target.value })}
              className={FIELD}
            />
          </Field>
          <div className="grid grid-cols-[3fr_1fr] gap-3">
            <Field label="Server">
              <input
                value={form.host}
                spellCheck={false}
                placeholder="smtp.example.com"
                onChange={(e) => change({ ...form, host: e.target.value })}
                className={FIELD}
              />
            </Field>
            <Field label="Port">
              <input
                inputMode="numeric"
                value={form.port}
                onChange={(e) => change({ ...form, port: e.target.value })}
                className={FIELD}
              />
            </Field>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-content/55">Encryption</span>
            <Segmented
              label="Encryption"
              value={form.security}
              options={(["tls", "starttls"] as const).map((value) => ({
                value,
                label: SECURITY_LABEL[value],
              }))}
              onChange={(security) => change(withSecurity(form, security))}
            />
            <span className="text-xs text-content/45">
              TLS usually uses port 465, STARTTLS 587. Mail is never sent unencrypted.
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="User name">
              <input
                value={form.username}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => change({ ...form, username: e.target.value })}
                className={FIELD}
              />
            </Field>
            <Field label="Password">
              <input
                ref={password}
                type="password"
                aria-describedby="smtp-password-note"
                value={form.password}
                autoComplete="off"
                placeholder={saved && !passwordAgain ? "Unchanged" : ""}
                onChange={(e) => change({ ...form, password: e.target.value })}
                className={FIELD}
              />
            </Field>
          </div>
          <span id="smtp-password-note" className="-mt-1 text-xs text-content/45">
            {passwordAgain
              ? "The server or user name changed, so enter the password again."
              : "Kept in the system keychain. Use an app password if your provider has them."}
          </span>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={form.isDefault}
              onChange={(e) => change({ ...form, isDefault: e.target.checked })}
            />
            Use as this account’s default From
          </label>
        </fieldset>
        {test.isSuccess && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-accent">
            <CheckIcon size={13} strokeWidth={2.5} aria-hidden />
            Connected and signed in. Nothing was sent.
          </p>
        )}
        {test.error && (
          <p role="alert" className="selectable text-xs text-danger">
            {errorText(test.error)}
          </p>
        )}
        {error && (
          <p role="alert" className="selectable text-xs text-danger">
            {error}
          </p>
        )}
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const input = checked();
              if (input) test.mutate(input);
            }}
            className="h-7 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            {test.isPending ? "Testing…" : "Test connection"}
          </button>
          <span className="flex-1" />
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-7 rounded-md bg-selection px-3 hover:bg-selection-strong disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="h-7 rounded-md bg-accent px-3 font-medium text-white hover:brightness-110 disabled:opacity-60"
          >
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
