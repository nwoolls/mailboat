import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { type Account, commands, STORE_NAME } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { APP_NAME } from "../../../shared/lib/brand";
import { IS_MAC } from "../../../shared/lib/platform";
import {
  ACTIVATE_LICENSE,
  keys,
  useAccounts,
  useLicense,
  useOAuthSetup,
} from "../../../shared/lib/queries";
import { CheckIcon } from "../../../shared/ui/icons";
import { useSignIn } from "../../accounts/ui/useSignIn";
import type { Route } from "../../onboarding/model/onboarding";
import { GoogleStage } from "../../onboarding/ui/GoogleStage";
import { KeyStage } from "../../onboarding/ui/KeyStage";
import { onboarding } from "../../onboarding/ui/progress";
import { activationError, isLicensed, switchProgress } from "../model/license";

/** This computer, as people call it on their system. */
const THIS = IS_MAC ? "this Mac" : "this computer";
const This = THIS.charAt(0).toUpperCase() + THIS.slice(1);

type Step = "confirm" | "key" | "google" | "moving";

const BUTTON = "h-7 rounded-md px-3 text-[13px] disabled:opacity-50";
const PRIMARY = `${BUTTON} bg-accent font-medium text-white hover:brightness-110`;
const QUIET = `${BUTTON} bg-selection hover:bg-selection-strong`;

/**
 * Switching route from Settings → Subscription (docs/PAID.md → Switching
 * route), in one dialog: what changes, then what the new route needs (a
 * license key for the paid one, the Google Cloud setup for the user's
 * own) when it isn't here yet, then each account signing in on the new
 * route. The route stays as it is until that last step starts (a key
 * accepted or a credentials file saved on the way is kept); from then on the
 * route is the new one, and an account not moved yet waits for its
 * sign-in. `resume` opens on that last step, for a switch left unfinished.
 */
export function SwitchRoute({
  to,
  trial = false,
  resume = false,
  onClose,
}: {
  to: Route;
  /** Opened by Start free trial: Continue opens the store's checkout. */
  trial?: boolean;
  resume?: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  const qc = useQueryClient();
  const accounts = useAccounts().data ?? [];
  const license = useLicense().data;
  const setup = useOAuthSetup().data;
  const progress = onboarding.use();
  const configured = setup?.configured ?? false;
  const [step, setStep] = useState<Step>(resume ? "moving" : "confirm");
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const signIn = useSignIn();
  // The account whose sign-in was started last.
  const [current, setCurrent] = useState<number | null>(null);

  // Signs in the accounts still moving, one after another, each once per
  // pass. A sign-in that fails or is canceled stops the pass; one where
  // someone else signed in goes on to the next account, and that account
  // keeps its Sign in button. Closing the dialog, or starting a new pass,
  // ends the old one: a sign-in or list read still under way for it
  // starts nothing more.
  // Once the dialog is gone (closed, or Settings closed under it), nothing
  // more opens the browser, and a sign-in it left waiting is canceled.
  const pass = useRef(0);
  const tried = useRef(new Set<number>());
  const mounted = useRef(true);
  const waiting = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pass.current += 1;
      if (waiting.current) void commands.accountAddCancel();
    };
  }, []);
  const signInNext = (list: readonly Account[], n: number) => {
    if (n !== pass.current || !mounted.current) return;
    const next = list.find((a) => a.moving && !tried.current.has(a.id));
    if (!next) return;
    tried.current.add(next.id);
    setCurrent(next.id);
    waiting.current = true;
    signIn.start(next.email, null, (account) => {
      waiting.current = false;
      if (!account || n !== pass.current) return;
      void unwrap(commands.accountsList()).then(
        (fresh) => signInNext(fresh, n),
        () => {},
      );
    });
  };
  /** A new pass over `list`, in its order. */
  const begin = (list: readonly Account[]) => {
    pass.current += 1;
    tried.current = new Set();
    signInNext(list, pass.current);
  };

  // A second press while the switch is being made (a double click, or
  // the Google setup's own button) is ignored.
  const starting = useRef(false);
  const switching = useMutation({
    mutationFn: () => unwrap(commands.routeSwitch(to === "paid")),
    onSuccess: (list) => {
      qc.setQueryData(keys.accounts, list);
      void qc.invalidateQueries({ queryKey: keys.syncStates });
      void qc.invalidateQueries({ queryKey: keys.license });
      setStep("moving");
      begin(list);
    },
    onSettled: () => {
      starting.current = false;
    },
  });
  const start = () => {
    if (starting.current) return;
    starting.current = true;
    switching.mutate();
  };
  // A key still being checked would decide the license after the dialog
  // closed, so the dialog stays until the store answers.
  const activating = useIsMutating({ mutationKey: ACTIVATE_LICENSE }) > 0;
  const busy = switching.isPending || activating;

  const confirm = () => {
    if (to === "paid") {
      if (trial && license?.checkout && !isLicensed(license)) {
        void unwrap(commands.licenseOpen("checkout")).then(
          () => setCheckoutOpen(true),
          () => {},
        );
      }
      if (isLicensed(license)) start();
      else setStep("key");
    } else if (configured) start();
    else setStep("google");
  };

  // Leaving: a sign-in still waiting for the browser is canceled, and the
  // accounts not moved yet show Sign in again until they are.
  const close = () => {
    pass.current += 1;
    if (signIn.pending) signIn.cancel();
    onClose();
  };
  const wide = step === "key" || step === "google";
  const error = switching.isError ? activationError(switching.error) : null;

  return (
    <dialog
      ref={ref}
      aria-labelledby={wide ? undefined : "switch-route-title"}
      aria-label={
        step === "key" ? "License key" : step === "google" ? "Google Cloud setup" : undefined
      }
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className={`dialog m-auto max-h-[calc(100vh-4rem)] overflow-y-auto rounded-xl p-6 text-[13px] text-content ${
        wide ? "w-[min(44rem,calc(100vw-4rem))]" : "w-[min(28rem,calc(100vw-4rem))]"
      }`}
    >
      {step === "confirm" &&
        (to === "paid" ? (
          <ToPaid accounts={accounts} licensed={isLicensed(license)} />
        ) : (
          <ToOwn configured={configured} />
        ))}
      {/* Their own headings: the onboarding screens, as they are. */}
      {step === "key" &&
        (isLicensed(license) ? (
          <p className="leading-relaxed text-content/70">
            Your license is active on {THIS}. Next, each account signs in once more.
          </p>
        ) : (
          <KeyStage license={license} trial={checkoutOpen} onNext={start} onActivated={start} />
        ))}
      {step === "google" && (
        <GoogleStage
          progress={progress}
          configured={configured}
          projectId={setup?.projectId ?? null}
          switching
          onNext={start}
        />
      )}
      {step === "moving" && (
        <Moving
          accounts={accounts}
          to={to}
          current={current}
          signIn={signIn}
          onSignIn={(account) => begin([account, ...accounts.filter((a) => a.id !== account.id)])}
          onContinue={() => begin(accounts)}
        />
      )}

      {error && (
        <p role="alert" className="selectable mt-4 text-[12px] text-danger">
          {error}
        </p>
      )}
      <div className="mt-6 flex items-center justify-end gap-2">
        {step === "moving" ? (
          switchProgress(accounts, to).done ? (
            <button type="button" className={PRIMARY} onClick={onClose}>
              Done
            </button>
          ) : (
            <button type="button" className={QUIET} onClick={close}>
              Finish later
            </button>
          )
        ) : (
          <>
            <button type="button" className={QUIET} disabled={busy} onClick={close}>
              Cancel
            </button>
            {(step === "confirm" || (step === "key" && isLicensed(license))) && (
              <button
                type="button"
                className={PRIMARY}
                disabled={switching.isPending}
                onClick={step === "confirm" ? confirm : start}
              >
                {switching.isPending
                  ? "Working…"
                  : step === "confirm" && to === "own" && !configured
                    ? "Set up my own project"
                    : "Continue"}
              </button>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

function ToPaid({ accounts, licensed }: { accounts: readonly Account[]; licensed: boolean }) {
  return (
    <>
      <h2 id="switch-route-title" className="text-[16px] font-semibold">
        Switch to {APP_NAME}’s sign-in
      </h2>
      <p className="mt-2 leading-relaxed text-content/70">
        {licensed
          ? "Each account signs in with Google once more, in your browser."
          : "First, start your free trial or enter a license key. Then each account signs in with Google once more, in your browser."}{" "}
        Your mail stays on this computer.
      </p>
      <ul className="mt-4 divide-y divide-stroke rounded-lg ring-1 ring-stroke">
        {accounts.map((a) => (
          <li key={a.id} className="flex items-center gap-3 px-3 py-2">
            <span className="selectable min-w-0 flex-1 truncate">{a.email}</span>
            <span className="shrink-0 text-[12px] text-content/55">Signs in once more</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[12px] leading-relaxed text-content/60">
        As each account moves, {APP_NAME} asks Google to remove your own project’s access to it. You
        can delete the project in Google Cloud whenever you like.
      </p>
    </>
  );
}

function ToOwn({ configured }: { configured: boolean }) {
  return (
    <>
      <h2 id="switch-route-title" className="text-[16px] font-semibold">
        Use your own Google Cloud project?
      </h2>
      <p className="mt-2 leading-relaxed text-content/70">
        {APP_NAME} will sign in through your project.{" "}
        {configured
          ? "It’s free, and yours is already set up."
          : "It’s free, and setting it up takes about 10 minutes."}
      </p>
      <ul className="mt-4 list-disc space-y-2 pl-5 leading-relaxed text-content/70">
        <li>
          {This} leaves your license, freeing its place. Your subscription carries on until you
          cancel it on {STORE_NAME}.
        </li>
        <li>Each account signs in with Google once more. Your mail stays on this computer.</li>
        <li>
          Google signs your accounts out every 7 days, and each address has to be added to your
          project as a test user.
        </li>
      </ul>
    </>
  );
}

function Moving({
  accounts,
  to,
  current,
  signIn,
  onSignIn,
  onContinue,
}: {
  accounts: readonly Account[];
  to: Route;
  current: number | null;
  signIn: ReturnType<typeof useSignIn>;
  onSignIn: (account: Account) => void;
  onContinue: () => void;
}) {
  const { done, title, lead } = switchProgress(accounts, to);
  const waiting = accounts.find((a) => a.id === current && a.moving && signIn.pending);
  return (
    <>
      <h2 id="switch-route-title" className="text-[16px] font-semibold">
        {title}
      </h2>
      <p role="status" className="mt-2 leading-relaxed text-content/70">
        {lead}
      </p>
      <ul className="mt-4 divide-y divide-stroke rounded-lg ring-1 ring-stroke">
        {accounts.map((a) => (
          <li key={a.id} className="flex min-h-11 items-center gap-3 px-3 py-2">
            <span className="selectable min-w-0 flex-1 truncate">{a.email}</span>
            {!a.moving ? (
              <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-content/70">
                <CheckIcon size={14} strokeWidth={2.4} className="text-accent" />
                Moved
              </span>
            ) : a === waiting ? (
              <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-accent">
                <span
                  aria-hidden
                  className="size-3 animate-spin rounded-full border-2 border-accent/25 border-t-accent motion-reduce:animate-none"
                />
                Waiting for you in the browser
              </span>
            ) : (
              <button
                type="button"
                disabled={signIn.pending}
                aria-label={`Sign in to ${a.email}`}
                onClick={() => onSignIn(a)}
                className="shrink-0 rounded-md border border-content/10 px-2.5 py-1 text-[12px] text-content/75 hover:bg-selection hover:text-content disabled:opacity-40"
              >
                Sign in
              </button>
            )}
          </li>
        ))}
      </ul>
      {signIn.error && !signIn.pending && (
        <p role="alert" className="selectable mt-3 text-[12px] text-danger">
          {signIn.error}
        </p>
      )}
      {!done && (
        <p className="mt-4 text-[12px] leading-relaxed text-content/60">
          {waiting ? (
            <>
              Browser closed by mistake?{" "}
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => onSignIn(waiting)}
              >
                Open it again
              </button>
              .{" "}
            </>
          ) : (
            !signIn.pending && (
              <>
                <button type="button" className="text-accent hover:underline" onClick={onContinue}>
                  Sign in to the next account
                </button>
                .{" "}
              </>
            )
          )}
          Finish later, and an account not moved yet shows “Sign in again” until it is. Its mail
          stays.
        </p>
      )}
    </>
  );
}
