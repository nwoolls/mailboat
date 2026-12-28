import { useRef, useState } from "react";
import {
  commands,
  type LicenseInfo,
  type StorePage,
  STORE_NAME,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useActivateLicense } from "../../../shared/lib/queries";
import { ExternalIcon } from "../../../shared/ui/icons";
import { activationError } from "../../license/model/license";

const openStore = (page: StorePage) => void unwrap(commands.licenseOpen(page)).catch(() => {});

/**
 * The paid route's license key: copied from Polar's page after the checkout
 * (its email only links there; Rust picks the key out of a longer paste),
 * then activated on this computer. Once the license is active, a quiet tick
 * and the way on to the accounts.
 */
export function KeyStage({
  license,
  trial = false,
  onNext,
  onActivated,
}: {
  license: LicenseInfo | undefined;
  /** Polar's checkout was just handed to the browser for a trial. */
  trial?: boolean;
  onNext: () => void;
  /** A key was accepted. */
  onActivated: () => void;
}) {
  // Accepted while Polar's last answer was yes, or it couldn't be asked
  // since; after a no (`refused`), the field is back for another key.
  if (license?.state === "active" || license?.state === "unverified")
    return <Accepted onNext={onNext} />;
  return <Entry license={license} trial={trial} onActivated={onActivated} />;
}

function Entry({
  license,
  trial,
  onActivated,
}: {
  license: LicenseInfo | undefined;
  trial: boolean;
  onActivated: () => void;
}) {
  const checkoutOpen = trial && !!license?.checkout;
  const [key, setKey] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const activate = useActivateLicense();
  const checking = activate.isPending;
  const error = activate.isError ? activationError(activate.error) : null;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    // Back to the field after a refusal, to correct the key.
    if (key.trim() && !checking)
      activate.mutate(key, { onSuccess: onActivated, onError: () => field.current?.focus() });
  };

  return (
    <form onSubmit={submit} className="flex max-w-[30rem] flex-col">
      {checkoutOpen && (
        <div
          role="status"
          className="mb-7 flex gap-3 rounded-xl bg-accent/10 px-4 py-3.5 text-[13px] leading-relaxed ring-1 ring-accent/35"
        >
          <ExternalIcon size={18} className="mt-px shrink-0 text-accent" />
          <p>
            <span className="font-semibold">Finish the checkout in your browser.</span>
            <br />
            <span className="text-content/70">
              Start the trial on {STORE_NAME}’s page, then copy the license key shown there.
            </span>{" "}
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => openStore("checkout")}
            >
              Open the checkout again
            </button>
          </p>
        </div>
      )}
      <h1 className="text-[22px] font-semibold tracking-tight">
        {checkoutOpen ? "Then paste your license key" : "Paste your license key"}
      </h1>
      {!checkoutOpen && (
        <p className="mt-1 text-content/60">
          {STORE_NAME} shows you a license key when you start a trial or subscribe.{" "}
          {license?.checkout && (
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => openStore("checkout")}
            >
              Open {STORE_NAME}’s checkout
            </button>
          )}
        </p>
      )}

      <label htmlFor="license-key" className="mt-8 text-[12px] font-medium text-content/70">
        License key
      </label>
      <div className="mt-1.5 flex gap-2">
        <input
          id="license-key"
          ref={field}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={key}
          readOnly={checking}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "license-key-error" : undefined}
          onChange={(e) => {
            setKey(e.target.value);
            if (activate.isError) activate.reset();
          }}
          className={`selectable h-[38px] min-w-0 flex-1 rounded-lg bg-background-raised px-3 font-mono text-[13px] ring-1 outline-none focus:ring-2 focus:ring-accent ${
            error ? "ring-danger" : "ring-stroke"
          }`}
        />
        <button
          type="submit"
          disabled={!key.trim() || checking}
          className="flex h-[38px] items-center gap-2 rounded-lg bg-accent px-4 text-[14px] font-medium text-white disabled:opacity-45"
        >
          {checking && <Spinner />}
          {checking ? "Checking" : "Activate"}
        </button>
      </div>

      <div className="mt-2.5 min-h-16">
        {error && (
          <p
            id="license-key-error"
            role="alert"
            className="onb-rise selectable text-[13px] leading-relaxed text-danger"
          >
            {error}{" "}
            {license?.portal && (
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => openStore("portal")}
              >
                Open your {STORE_NAME} page
              </button>
            )}
          </p>
        )}
      </div>

      <section className="mt-5 border-t border-stroke pt-5">
        <h2 className="text-[13px] font-semibold">Where’s my key?</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-content/60">
          On {STORE_NAME}’s page, right after the checkout. {STORE_NAME}’s email links back to that
          page.{" "}
          {license?.portal && (
            <>
              You can also copy the key from{" "}
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => openStore("portal")}
              >
                your {STORE_NAME} account
              </button>
              .
            </>
          )}
        </p>
      </section>
    </form>
  );
}

function Accepted({ onNext }: { onNext: () => void }) {
  return (
    <div className="flex flex-col items-center pt-12 text-center">
      <svg
        width="56"
        height="56"
        viewBox="0 0 56 56"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className="text-accent"
      >
        <circle
          className="onb-ring"
          cx="28"
          cy="28"
          r="24"
          stroke="currentColor"
          strokeWidth="2"
          transform="rotate(-90 28 28)"
        />
        <path
          className="onb-check"
          d="M19 28.5l6 6 12-13"
          stroke="currentColor"
          strokeWidth="2.4"
        />
      </svg>
      <h1
        className="onb-rise mt-5 text-[24px] font-semibold tracking-tight"
        style={{ animationDelay: "420ms" }}
      >
        You’re all set
      </h1>
      <p
        className="onb-rise mt-2 max-w-[25rem] text-[14px] leading-relaxed text-content/60"
        style={{ animationDelay: "480ms" }}
      >
        Your license is active on this computer. Next, sign in to your Gmail accounts.
      </p>
      <button
        type="button"
        autoFocus
        onClick={onNext}
        className="onb-rise mt-7 rounded-lg bg-accent px-5 py-2.5 text-[14px] font-medium text-white"
        style={{ animationDelay: "540ms" }}
      >
        Add a Gmail account
      </button>
    </div>
  );
}

function Spinner() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden
      className="animate-spin motion-reduce:animate-none"
    >
      <path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" />
    </svg>
  );
}
