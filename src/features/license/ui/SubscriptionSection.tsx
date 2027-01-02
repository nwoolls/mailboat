import { useIsMutating } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { LicenseInfo, LicensePrice } from "../../../platform/tauri/bindings";
import { STORE_NAME } from "../../../platform/tauri/bindings";
import { SUPPORT_EMAIL } from "../../../shared/lib/brand";
import { IS_MAC } from "../../../shared/lib/platform";
import {
  ACTIVATE_LICENSE,
  useAccounts,
  useActivateLicense,
  useDeactivateLicense,
  useLicense,
} from "../../../shared/lib/queries";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { Button, Group, Row } from "../../settings/ui/controls";
import type { Route } from "../../onboarding/model/onboarding";
import { LINK, PRIMARY, RouteCards } from "../../onboarding/ui/RouteStage";
import {
  activationError,
  covers,
  isLicensed,
  licenseStatus,
  subscriptionRoute,
} from "../model/license";
import { openStore, renew, SubscribeAgain } from "./SubscribeAgain";
import { SwitchRoute } from "./SwitchRoute";

// The status dot: green while the license holds, amber while it's ending.
const TONE = { ok: "bg-[hsl(145_55%_45%)]", warn: "bg-warn", off: "bg-content/35" } as const;

const ignore = () => {};

/** This computer, as people call it on their system. */
const THIS = IS_MAC ? "this Mac" : "this computer";

/**
 * Settings → Subscription. On the paid route (docs/PAID.md → The license):
 * the license's state, a key to enter when there's none or it's ending,
 * The store's page for the plan, removing this computer from the license, and
 * switching to the user's own credentials. On the free route: the two
 * routes side by side, as on the first launch, with the way to switch.
 */
export function SubscriptionSection({
  keyWanted = false,
  onKeySeen = ignore,
}: {
  /** Arrived to enter a key (the ended banner's Enter a key): its field opens. */
  keyWanted?: boolean;
  onKeySeen?: () => void;
} = {}) {
  const info = useLicense().data;
  const accounts = useAccounts().data ?? [];
  // Which switch is open, and how it was asked for.
  const [switching, setSwitching] = useState<{
    to: Route;
    trial?: boolean;
    resume?: boolean;
  } | null>(null);
  if (!info) return null;
  const route = subscriptionRoute(info, accounts);
  const moving = accounts.filter((a) => a.moving).length;
  return (
    <>
      {moving > 0 && (
        <Group title="Switching">
          <Row
            label="Finish switching"
            description={`${moving === 1 ? "1 account still needs" : `${moving} accounts still need`} to sign in once more. Until then, ${moving === 1 ? "it doesn’t" : "they don’t"} sync.`}
          >
            <Button onClick={() => setSwitching({ to: route, resume: true })}>Continue</Button>
          </Row>
        </Group>
      )}
      {route === "paid" ? (
        <>
          <LicenseGroup info={info} paid keyWanted={keyWanted} onKeySeen={onKeySeen} />
          {info.portal && (
            <Group title="Plan and billing">
              <Row label={STORE_NAME} description="Change your plan, payment or computers.">
                <Button onClick={() => void openStore("portal")}>Open {STORE_NAME}</Button>
              </Row>
            </Group>
          )}
          {info.state !== "none" && <ComputerGroup limit={info.deviceLimit} />}
          <Group title="Sign-in">
            <Row label="Use your own Google Cloud project" description="Free, and you set it up.">
              <Button onClick={() => setSwitching({ to: "own" })}>Switch…</Button>
            </Row>
          </Group>
          <ContactGroup />
        </>
      ) : (
        <>
          <Pitch
            checkout={info.checkout}
            price={info.price}
            licensed={isLicensed(info)}
            unfinished={moving > 0}
            onSwitch={(trial) => setSwitching({ to: "paid", trial })}
          />
          {/* A license here before the switch (a key entered, then the
              switch left undone) can still be managed or removed. */}
          {info.state !== "none" && (
            <>
              <LicenseGroup info={info} />
              <ComputerGroup limit={info.deviceLimit} />
              <ContactGroup />
            </>
          )}
        </>
      )}
      {switching && <SwitchRoute {...switching} onClose={() => setSwitching(null)} />}
    </>
  );
}

/**
 * The free route's page: the paid route's case beside the one in use, in
 * the first launch's cards (side by side when there's room, one under the
 * other when there isn't).
 */
function Pitch({
  checkout,
  price,
  licensed,
  unfinished,
  onSwitch,
}: {
  checkout: boolean;
  price: LicensePrice | null;
  /** A license here already: the switch uses it. */
  licensed: boolean;
  /** Accounts still have to sign in on this route. */
  unfinished: boolean;
  onSwitch: (trial: boolean) => void;
}) {
  return (
    <>
      {/* Under "Finish switching": the gap sections have between them. */}
      <p className={`mb-5 text-[13px] leading-relaxed text-content/70 ${unfinished ? "pt-8" : ""}`}>
        Either way, your mail goes straight from Google to this computer.
      </p>
      <RouteCards
        inUse
        unfinished={unfinished}
        licensed={licensed}
        price={price}
        paid={
          licensed ? (
            <button type="button" className={PRIMARY} onClick={() => onSwitch(false)}>
              Switch with your license
            </button>
          ) : checkout ? (
            <>
              <button type="button" className={PRIMARY} onClick={() => onSwitch(true)}>
                Start free trial
              </button>
              <button type="button" className={LINK} onClick={() => onSwitch(false)}>
                I have a license key
              </button>
            </>
          ) : (
            <button type="button" className={PRIMARY} onClick={() => onSwitch(false)}>
              Enter a license key
            </button>
          )
        }
        own={
          <p className="text-[13px] text-content/60">
            {unfinished
              ? "Finish switching to sign in this way."
              : "You’re signed in this way now."}
          </p>
        }
      />
      <p className="mt-5 text-[12px] leading-relaxed text-content/55">
        {checkout && !price && "The trial needs no card. "}
        {STORE_NAME}, which sells the subscription, never gets your mail.
      </p>
    </>
  );
}

function LicenseGroup({
  info,
  paid = false,
  keyWanted = false,
  onKeySeen = ignore,
}: {
  info: LicenseInfo;
  /** On the paid route. The free route's cards have the checkout already. */
  paid?: boolean;
  keyWanted?: boolean;
  onKeySeen?: () => void;
}) {
  // When the page opened is close enough for "today" or "yesterday".
  const [now] = useState(() => Date.now());
  const status = licenseStatus(info, now, paid);
  const [entering, setEntering] = useState(false);
  // Once open (here or from the banner), the field stays until the key is
  // accepted, Cancel, or leaving Subscription, even if a check meanwhile
  // says the old license still works.
  const keyField = entering || keyWanted;
  // "Renew" opened the store's portal, and the license still needs it. With
  // no license here (this computer was removed meanwhile), nothing says so.
  const [renewing, setRenewing] = useState(false);
  const renewable = status.needsKey && info.state !== "none";
  if (!renewable && renewing) setRenewing(false);
  return (
    <Group title="Your license">
      <div className="border-b border-content/5 last:border-b-0">
        {/* Its own box, so the row's line isn't drawn above the text below. */}
        <div>
          <Row
            label={
              <span className="flex items-center gap-2">
                <span aria-hidden className={`size-2 rounded-full ${TONE[status.tone]}`} />
                {status.label}
              </span>
            }
            description={status.text}
          >
            {status.needsKey && !keyField && (
              <>
                {/* With no license here, Plan and billing opens the store. */}
                {info.portal && renewable && (
                  <Button onClick={() => renew((what) => what && setRenewing(what === "portal"))}>
                    Renew on {STORE_NAME}
                  </Button>
                )}
                <Button onClick={() => setEntering(true)}>Enter a key</Button>
              </>
            )}
          </Row>
        </div>
        {/* After the buttons, so Tab reaches it from "Renew". */}
        <div role="status">
          {paid && renewing && !keyField && info.checkout && (
            <p className="-mt-1.5 px-4 pb-3.5 text-[12px] leading-relaxed text-muted">
              <SubscribeAgain onKey={() => setEntering(true)} />
            </p>
          )}
        </div>
      </div>
      {info.email && (
        <Row label="Licensed to" description={<span className="selectable">{info.email}</span>} />
      )}
      {info.displayKey && (
        <Row
          label="License key"
          description={<span className="selectable font-mono">{info.displayKey}</span>}
        />
      )}
      {keyField && (
        <KeyRow
          another={info.displayKey !== null}
          onDone={() => {
            setEntering(false);
            onKeySeen();
          }}
        />
      )}
    </Group>
  );
}

/** A key pasted here, as on the first-launch key screen. */
function KeyRow({
  another,
  onDone,
}: {
  /** The page shows the key in use above this. */
  another: boolean;
  onDone: () => void;
}) {
  const [key, setKey] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const activate = useActivateLicense();
  const checking = activate.isPending;
  const error = activate.isError ? activationError(activate.error) : null;
  return (
    <form
      data-settings-row
      className="border-b border-content/5 px-4 py-3.5 last:border-b-0"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim() && !checking)
          activate.mutate(key, { onSuccess: onDone, onError: () => field.current?.focus() });
      }}
    >
      <label htmlFor="settings-license-key" className="text-[13px] font-medium text-content">
        {another ? "New license key" : "License key"}
      </label>
      <div className="mt-2 flex gap-2">
        <input
          id="settings-license-key"
          ref={field}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          value={key}
          readOnly={checking}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "settings-license-key-error" : undefined}
          onChange={(e) => {
            setKey(e.target.value);
            if (activate.isError) activate.reset();
          }}
          className={`selectable h-8 min-w-0 flex-1 rounded-md bg-background-raised px-2.5 font-mono text-[12px] ring-1 outline-none focus:ring-2 focus:ring-accent ${
            error ? "ring-danger" : "ring-stroke"
          }`}
        />
        <button
          type="submit"
          disabled={!key.trim() || checking}
          className="h-8 rounded-md bg-accent px-3 text-[12px] font-medium text-white disabled:opacity-45"
        >
          {checking ? "Checking" : "Activate"}
        </button>
        <Button onClick={onDone} disabled={checking}>
          Cancel
        </Button>
      </div>
      {error && (
        <p
          id="settings-license-key-error"
          role="alert"
          className="selectable mt-2 text-[12px] leading-relaxed text-danger"
        >
          {error}
        </p>
      )}
    </form>
  );
}

/**
 * Where to write to us, to copy: once a subscription has ended,
 * sending is paused, so Help → Email us isn't there.
 */
function ContactGroup() {
  return (
    <Group title="Contact us">
      <Row label="Email" description={<span className="selectable">{SUPPORT_EMAIL}</span>} />
    </Group>
  );
}

function ComputerGroup({ limit }: { limit: number | null }) {
  const [confirming, setConfirming] = useState(false);
  const remove = useDeactivateLicense();
  // A key still being checked could replace this license; removing would
  // then free the new one's place, so it waits.
  const activating = useIsMutating({ mutationKey: ACTIVATE_LICENSE }) > 0;
  const This = THIS.charAt(0).toUpperCase() + THIS.slice(1);
  return (
    <Group title={This}>
      <Row
        label={`Remove ${THIS}`}
        description={`${covers(limit)}Sync and sending pause here until you enter a key.`}
      >
        <Button danger disabled={activating} onClick={() => setConfirming(true)}>
          Remove {THIS}
        </Button>
      </Row>
      {confirming && (
        <ConfirmDialog
          title={`Remove ${THIS} from your license?`}
          confirmLabel={`Remove ${THIS}`}
          danger
          busy={remove.isPending}
          error={remove.isError ? activationError(remove.error) : null}
          onCancel={() => {
            remove.reset();
            setConfirming(false);
          }}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirming(false) })}
        >
          <p>Your mail stays here to read and search, and syncs again once you enter a key.</p>
        </ConfirmDialog>
      )}
    </Group>
  );
}
