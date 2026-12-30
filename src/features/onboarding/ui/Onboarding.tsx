import { useIsMutating, useMutationState } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type Account, commands, type OAuthSetup } from "../../../platform/tauri/bindings";
import { IS_TAURI, unwrap } from "../../../platform/tauri/ipc";
import { APP_NAME } from "../../../shared/lib/brand";
import { ACTIVATE_LICENSE, SIGN_IN, useLicense } from "../../../shared/lib/queries";
import { BackIcon, CheckIcon } from "../../../shared/ui/icons";
import { isLicensed } from "../../license/model/license";
import {
  type Flow,
  accountsRoute,
  nextStage,
  type Route,
  shownStage,
  type Stage,
  STAGES,
} from "../model/onboarding";
import { AccountsStage } from "./AccountsStage";
import { GoogleStage } from "./GoogleStage";
import { KeyStage } from "./KeyStage";
import { onboarding, updateProgress } from "./progress";
import { RouteStage } from "./RouteStage";
import { WelcomeStage } from "./WelcomeStage";
import { YoursStage } from "./YoursStage";

const OWN_RAIL: { stage: Stage; label: string }[] = [
  { stage: "google", label: "Google Cloud" },
  { stage: "accounts", label: "Gmail accounts" },
  { stage: "yours", label: "Make it yours" },
];

const PAID_RAIL: { stage: Stage; label: string }[] = [
  { stage: "key", label: "License" },
  { stage: "accounts", label: "Gmail accounts" },
  { stage: "yours", label: "Make it yours" },
];

/** The stages shown full-window, without the rail. */
const FULL: ReadonlySet<Stage> = new Set<Stage>(["welcome", "route"]);

/**
 * The first launch, shown instead of the mail until it's finished: the
 * welcome, then a rail of the stages on the left and one at a time on
 * the right. Progress is saved, so quitting halfway comes back to it.
 */
export function Onboarding({
  setup,
  accounts,
}: {
  setup: OAuthSetup | undefined;
  accounts: Account[];
}) {
  const progress = onboarding.use();
  const licenseQuery = useLicense();
  // Back would change the route under a key still being checked, or a
  // sign-in still open in the browser, so it waits for them.
  const activating = useIsMutating({ mutationKey: ACTIVATE_LICENSE });
  const signingIn = useIsMutating({ mutationKey: SIGN_IN });
  const busy = activating + signingIn > 0;
  // A sign-in that went through: its account may not be listed yet.
  const signedIn =
    useMutationState({ filters: { mutationKey: SIGN_IN, status: "success" } }).length > 0;
  const license = licenseQuery.data;
  const configured = setup?.configured ?? false;
  const paidAvailable = license?.available ?? false;
  const licensed = isLicensed(license);
  // The project in use: the client file's, or the one made by the command.
  const projectId = setup?.projectId ?? progress.projectId;
  // Whether the last move went back, so the stage slides in from the left.
  const [back, setBack] = useState(false);
  // Whether the paid route was chosen by starting a trial and the store's
  // checkout opened, for the key screen's note; not saved, since it's only
  // true right after the click. Each choice counts, so a browser that
  // answers late can't bring the note back after another choice.
  const [trial, setTrial] = useState(false);
  const choices = useRef(0);
  const flow = (route: Route | null): Flow => ({
    configured,
    paidAvailable,
    licensed,
    route,
  });
  // Once an account is here, its route is the app's, whatever was chosen
  // on the route screen: signing in follows the accounts.
  const route = accountsRoute(accounts) ?? progress.route;
  const stage = shownStage(progress.stage, {
    ...flow(route),
    accounts: accounts.length,
  });
  const paid = paidAvailable && route === "paid";

  const go = (to: Stage) => {
    setBack(STAGES.indexOf(to) < STAGES.indexOf(stage));
    updateProgress({ stage: to });
  };
  const next = () => {
    const to = nextStage(stage, flow(route));
    if (to) go(to);
    else updateProgress({ finished: true });
  };
  const choose = (chosen: Route) => {
    const to = nextStage("route", flow(chosen));
    setBack(false);
    updateProgress({ route: chosen, ...(to ? { stage: to } : {}) });
  };
  // A stage can be opened once the ones before it are done.
  const reachable = (s: Stage) =>
    s === "google" ||
    s === "key" ||
    (s === "accounts" && (paid ? licensed : configured)) ||
    (s === "yours" && accounts.length > 0);

  // Whether the paid option exists decides the first screens, so they wait
  // for the license (a moment, read from this computer).
  if (IS_TAURI && licenseQuery.isPending) return null;

  if (FULL.has(stage))
    return (
      <div className="flex h-full flex-col bg-glass-panel">
        <div data-tauri-drag-region className="h-11 shrink-0" />
        <div
          key={stage}
          data-back={back || undefined}
          className="onb-stage min-h-0 flex-1 px-3 pb-3"
        >
          {stage === "welcome" && <WelcomeStage onNext={next} />}
          {stage === "route" && (
            <div className="panel h-full overflow-hidden">
              <RouteStage
                price={license?.price ?? null}
                onChoose={(chosen) => {
                  choices.current += 1;
                  setTrial(false);
                  choose(chosen);
                }}
                onTrial={
                  license?.checkout
                    ? () => {
                        const choice = ++choices.current;
                        setTrial(false);
                        // The note only once the browser has the checkout;
                        // if it couldn't open, the key screen's own link
                        // to the checkout is there to try again.
                        void unwrap(commands.licenseOpen("checkout")).then(
                          () => {
                            if (choice === choices.current) setTrial(true);
                          },
                          () => {},
                        );
                        choose("paid");
                      }
                    : null
                }
              />
            </div>
          )}
        </div>
      </div>
    );

  const RAIL = paid ? PAID_RAIL : OWN_RAIL;
  const at = RAIL.findIndex((r) => r.stage === stage);
  return (
    <div className="flex h-full bg-glass-panel">
      <nav aria-label="Setup" className="flex w-56 shrink-0 flex-col bg-glass-sidebar">
        <div data-tauri-drag-region className="h-11 shrink-0" />
        <div className="px-5 pt-4 pb-6 text-[13px] font-semibold text-content/70">
          Set up {APP_NAME}
        </div>
        <ol className="space-y-1 px-3">
          {RAIL.map((r, i) => {
            const done = i < at;
            const current = i === at;
            return (
              <li key={r.stage}>
                <button
                  type="button"
                  aria-current={current ? "step" : undefined}
                  disabled={!current && !reachable(r.stage)}
                  onClick={() => go(r.stage)}
                  className={`relative flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-[13px] transition-colors duration-150 disabled:cursor-default ${
                    current
                      ? "bg-selection font-medium"
                      : "text-content/60 enabled:hover:bg-selection-subtle"
                  }`}
                >
                  <span
                    className={`flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] ${
                      done
                        ? "bg-accent text-white"
                        : current
                          ? "bg-content text-background-base"
                          : "bg-selection-strong text-content/50"
                    }`}
                  >
                    {done ? <CheckIcon size={11} strokeWidth={3} /> : i + 1}
                  </span>
                  {r.label}
                </button>
              </li>
            );
          })}
        </ol>
        {/* Back to the choice of route, at the rail's foot as Settings has
            its Back, on both routes alike. Only while nothing is committed:
            no license on this computer, no account and no sign-in that went
            through. From then on the route stays until it's changed from inside
            the app (docs/PAID.md → Switching clients). */}
        {paidAvailable && license?.state === "none" && accounts.length === 0 && !signedIn && (
          <div className="mt-auto flex shrink-0 items-center px-3 pt-2 pb-3">
            <button
              type="button"
              onClick={() => go("route")}
              title="Back to choosing how to connect"
              // Not while a key is being checked: its answer decides the
              // route.
              disabled={busy}
              className="flex h-7 w-full items-center gap-2 rounded-md pl-2 text-left text-[13px] text-content/75 transition-colors duration-[120ms] enabled:hover:bg-selection enabled:hover:text-content disabled:opacity-45"
            >
              <span className="flex w-4 shrink-0 justify-center text-content/55">
                <BackIcon size={15} />
              </span>
              Back
            </button>
          </div>
        )}
      </nav>
      <main className="flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region className="h-11 shrink-0" />
        <div className="min-h-0 flex-1 overflow-y-auto px-10 pb-10">
          <div
            key={stage}
            data-back={back || undefined}
            className="onb-stage mx-auto max-w-[44rem] pt-6"
          >
            {stage === "key" && (
              <KeyStage
                license={license}
                trial={trial}
                onNext={next}
                // A license now decides the route, as it does for signing
                // in; the key screen stays for "You're all set".
                onActivated={() => updateProgress({ route: "paid", stage: "key" })}
              />
            )}
            {stage === "google" && (
              <GoogleStage
                progress={progress}
                configured={configured}
                projectId={setup?.projectId ?? null}
                onNext={next}
              />
            )}
            {stage === "accounts" && (
              <AccountsStage
                accounts={accounts}
                paid={paid}
                projectId={projectId}
                onNext={next}
                onFix={() => go("google")}
              />
            )}
            {stage === "yours" && <YoursStage onFinish={next} />}
          </div>
        </div>
      </main>
    </div>
  );
}
