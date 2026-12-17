import { useIsMutating } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { commands, type LicenseInfo, type PolarPage } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { IS_MAC } from "../../../shared/lib/platform";
import {
  ACTIVATE_LICENSE,
  useActivateLicense,
  useDeactivateLicense,
  useLicense,
} from "../../../shared/lib/queries";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { Button, Group, Row } from "../../settings/ui/controls";
import { activationError, covers, licenseStatus } from "../model/license";

const openPolar = (page: PolarPage) => void unwrap(commands.licenseOpen(page)).catch(() => {});

// The status dot: green while the license holds, amber while it's ending.
const TONE = { ok: "bg-[hsl(145_55%_45%)]", warn: "bg-warn", off: "bg-content/35" } as const;

/** This computer, as people call it on their system. */
const THIS = IS_MAC ? "this Mac" : "this computer";

/**
 * Settings → Subscription, on the paid route (docs/PAID.md → The license):
 * the license's state, a key to enter when there's none or it's ending,
 * Polar's page for the plan, and removing this computer from the license.
 */
export function SubscriptionSection() {
  const info = useLicense().data;
  if (!info) return null;
  return (
    <>
      <LicenseGroup info={info} />
      {info.portal && (
        <Group title="Plan and billing">
          <Row
            label="Polar"
            description="Change your plan, payment, or the computers on your license, on Polar."
          >
            <Button onClick={() => openPolar("portal")}>Open Polar</Button>
          </Row>
        </Group>
      )}
      {info.state !== "none" && <ComputerGroup limit={info.deviceLimit} />}
    </>
  );
}

function LicenseGroup({ info }: { info: LicenseInfo }) {
  // When the page opened is close enough for "today" or "yesterday".
  const [now] = useState(() => Date.now());
  const status = licenseStatus(info, now);
  const [entering, setEntering] = useState(false);
  // Once open, the field stays until the key is accepted or canceled, even
  // if a check meanwhile says the old license still works.
  const keyField = entering;
  return (
    <Group title="Your license">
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
            {info.portal && <Button onClick={() => openPolar("portal")}>Renew on Polar</Button>}
            <Button onClick={() => setEntering(true)}>Enter a key</Button>
          </>
        )}
      </Row>
      {info.email && (
        <Row label="Licensed to" description={<span className="selectable">{info.email}</span>} />
      )}
      {info.displayKey && (
        <Row
          label="License key"
          description={<span className="selectable font-mono">{info.displayKey}</span>}
        />
      )}
      {keyField && <KeyRow onDone={() => setEntering(false)} />}
    </Group>
  );
}

/** A key pasted here, as on the first-launch key screen. */
function KeyRow({ onDone }: { onDone: () => void }) {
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
        License key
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
        description={`${covers(limit)}Removing ${THIS} frees its place; Gmail sync and sending pause here until you enter a key again.`}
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
          <p>
            Its place on the license is freed for another computer. Your mail stays here to read and
            search, and syncs again once you enter a key.
          </p>
        </ConfirmDialog>
      )}
    </Group>
  );
}
