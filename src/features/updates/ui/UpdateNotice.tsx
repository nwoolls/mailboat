import { useEffect } from "react";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { APP_NAME, DOWNLOAD_PAGE } from "../../../shared/lib/brand";
import { useAppSettings } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { pageVersion, percent, showNotice } from "../model/update";
import {
  checkForUpdates,
  installUpdate,
  lookForNewest,
  putOffUpdate,
  usePutOffUpdates,
  useUpdateRequired,
  useUpdateState,
} from "./updateStore";
import { openWhatsNew } from "./whatsNewStore";

/**
 * A new version, in a glass notice at the top right (as the sign-in code and
 * signed-out notices): what it is, and "Install and restart" or "Later".
 * Never modal, and nothing is installed without the click. "Later" puts it
 * off until the next launch. "What's new" opens the version's page in a
 * sheet (`WhatsNewSheet`), which offers the same two.
 *
 * Once Google no longer accepts this copy of the app, it's `UpdateRequired`
 * instead, which can't be put off.
 */
export function UpdateNotice() {
  const state = useUpdateState();
  const putOff = usePutOffUpdates();
  const required = useUpdateRequired();
  if (required) return <UpdateRequired />;
  if (!showNotice(state, putOff)) return null;
  if (state.kind !== "available" && state.kind !== "installing") return null;

  return (
    <section
      aria-label="Update available"
      role="status"
      className="notice-card w-[min(320px,calc(100vw-24px))] overflow-hidden rounded-xl"
    >
      <div className="px-3 py-2.5">
        <div className="text-[12px] font-semibold">Update available</div>
        <div className="text-[12px] text-content/85">
          {APP_NAME} {state.version}
        </div>
        {state.kind === "installing" ? <Progress state={state} /> : <Actions state={state} />}
      </div>
    </section>
  );
}

/** The same during onboarding, only when it's required (its What's new sheet isn't there). */
export function RequiredUpdateNotice() {
  return useUpdateRequired() ? <UpdateRequired whatsNew={false} /> : null;
}

const PRIMARY =
  "flex h-7 items-center rounded-md bg-accent px-2.5 text-[12px] font-medium text-white hover:brightness-110";
const QUIET =
  "h-7 rounded-md px-2 text-[12px] text-content/60 hover:bg-selection hover:text-content";

/**
 * Nothing syncs or sends until the app is updated, so this looks for the
 * update at once (unless looking is turned off in Settings → About: then
 * it takes a click) and stays until it's installed.
 */
function UpdateRequired({ whatsNew = true }: { whatsNew?: boolean }) {
  const state = useUpdateState();
  const settings = useAppSettings();
  // Undefined until it's known; settings that can't be read leave it to the buttons.
  const automatic = settings.isError ? false : settings.data?.autoCheckUpdates;
  // Once, when this appears (or the setting is known).
  useEffect(() => {
    if (automatic) void lookForNewest();
  }, [automatic]);
  return (
    <section
      aria-label="Update required"
      role="status"
      className="notice-card w-[min(320px,calc(100vw-24px))] overflow-hidden rounded-xl"
    >
      <div className="px-3 py-2.5">
        <div className="text-[12px] font-semibold">
          A {APP_NAME} update is required to keep signing in to Google.
        </div>
        {state.kind === "installing" ? (
          <Progress state={state} />
        ) : state.kind === "available" ? (
          <>
            <div className="mt-1 text-[12px] text-content/85">
              {APP_NAME} {state.version} is ready.
            </div>
            <Actions state={state} required whatsNew={whatsNew} />
          </>
        ) : state.kind === "checking" || (state.kind === "idle" && automatic !== false) ? (
          <p className="mt-1 text-[12px] text-content/60">Looking for the update…</p>
        ) : (
          <>
            {state.kind !== "idle" && (
              <p className="mt-1 text-[12px] text-content/85">
                {state.kind === "failed"
                  ? "Couldn’t check for the update."
                  : "No update found yet."}
              </p>
            )}
            <div className="mt-2 flex items-center gap-2">
              <button type="button" onClick={() => void checkForUpdates()} className={PRIMARY}>
                {state.kind === "idle" ? "Check for updates" : "Try again"}
              </button>
              <button
                type="button"
                onClick={() =>
                  void unwrap(commands.linkOpen(DOWNLOAD_PAGE)).catch((e: unknown) =>
                    showToast({
                      tone: "error",
                      message: `Couldn’t open the page: ${e instanceof Error ? e.message : String(e)}`,
                    }),
                  )
                }
                className={QUIET}
              >
                Download page
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Actions({
  state,
  required = false,
  whatsNew = true,
}: {
  state: { version: string; error?: string };
  required?: boolean;
  whatsNew?: boolean;
}) {
  return (
    <>
      {state.error && <p className="selectable mt-2 text-[11px] text-danger">{state.error}</p>}
      <div className="mt-2 flex items-center gap-2">
        <button type="button" onClick={() => void installUpdate()} className={PRIMARY}>
          Install and restart
        </button>
        {!required && (
          <button type="button" onClick={() => putOffUpdate(state.version)} className={QUIET}>
            Later
          </button>
        )}
        {whatsNew && pageVersion(state.version) && (
          <button
            type="button"
            onClick={() => openWhatsNew({ from: "notice", version: state.version })}
            className={`ml-auto ${QUIET}`}
          >
            What’s new
          </button>
        )}
      </div>
    </>
  );
}

function Progress({ state }: { state: { downloaded: number; total: number | null } }) {
  const done = percent(state.downloaded, state.total);
  return (
    <div className="mt-2">
      <div
        role="progressbar"
        aria-label="Downloading the update"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={done ?? undefined}
        className="h-1 overflow-hidden rounded-full bg-content/10"
      >
        <div
          className={`h-full rounded-full bg-accent ${done === null ? "w-1/3 animate-pulse" : ""}`}
          style={done === null ? undefined : { width: `${done}%` }}
        />
      </div>
      {/* Not read out at each chunk: only the bar and its value are. */}
      <p aria-live="off" className="mt-1 text-[11px] text-content/50">
        {done === null ? "Downloading…" : `Downloading… ${done}%`} The app restarts when it’s done.
      </p>
    </div>
  );
}
