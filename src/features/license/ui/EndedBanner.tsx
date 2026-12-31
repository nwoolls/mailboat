import { useState } from "react";
import type { Account, LicenseInfo } from "../../../platform/tauri/bindings";
import { STORE_NAME } from "../../../platform/tauri/bindings";
import { SubscriptionIcon } from "../../../shared/ui/icons";
import { endedBanner } from "../model/license";
import { openStore, SubscribeAgain, useRenew } from "./SubscribeAgain";
import { SwitchRoute } from "./SwitchRoute";

const BUTTON =
  "h-7 rounded-md border border-stroke bg-background-base px-2.5 text-[12px] hover:bg-selection";
const PRIMARY =
  "h-7 rounded-md bg-accent px-2.5 text-[12px] font-medium text-white hover:brightness-110";

/**
 * Above the mail once the paid route has stopped (docs/PAID.md → When a
 * subscription ends): what happened, that the mail stays, and the ways on:
 * renew (or, once that was tried, subscribe again), enter a key, or switch
 * to the user's own credentials. With no license here (this computer was
 * taken off it), a key comes first, as the subscription may be fine. It
 * can't be dismissed, as sync stays stopped until one of them is done.
 */
export function EndedBanner({
  info,
  accounts,
  onEnterKey,
}: {
  /** The license and accounts, as the shell already reads them. */
  info: LicenseInfo | undefined;
  accounts: Account[];
  onEnterKey: () => void;
}) {
  const [switching, setSwitching] = useState(false);
  // Which button opened the store's portal while this banner has been up: "Renew"
  // or, with no license here, "Open". Opening one says nothing about
  // the other, so removing this computer after a renewal starts over.
  const [opened, setOpened] = useState<"renew" | "look" | null>(null);
  const { renew } = useRenew((what) => what && setOpened(what === "portal" ? "renew" : null));
  const banner = endedBanner(info, accounts);
  const noLicense = info?.state === "none";
  const opens = noLicense ? "look" : "renew";
  if (opened && (!banner || opened !== opens)) setOpened(null);
  if (!banner && !switching) return null;
  const enterKey = (
    <button type="button" onClick={onEnterKey} className={noLicense ? PRIMARY : BUTTON}>
      Enter a key
    </button>
  );
  return (
    <>
      {banner && (
        <div
          role="status"
          aria-label="Subscription"
          className="mx-2 mb-1 flex items-start gap-3 rounded-xl border border-stroke bg-content/[0.035] px-4 py-3.5"
        >
          <SubscriptionIcon size={16} className="mt-0.5 shrink-0 text-content/60" />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium">{banner.title}</div>
            <p className="mt-0.5 text-[12px] leading-normal text-content/60">{banner.text}</p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {noLicense && enterKey}
              {info?.portal && (
                <button
                  type="button"
                  onClick={() =>
                    noLicense
                      ? void openStore("portal").then((ok) => {
                          if (ok) setOpened("look");
                        })
                      : renew()
                  }
                  className={noLicense ? BUTTON : PRIMARY}
                >
                  {noLicense ? `Open ${STORE_NAME}` : `Renew on ${STORE_NAME}`}
                </button>
              )}
              {!noLicense && enterKey}
              <button type="button" onClick={() => setSwitching(true)} className={BUTTON}>
                Use your own Google Cloud project
              </button>
            </div>
            {opened === opens && info?.checkout && (
              <p className="mt-2.5 text-[12px] leading-normal text-content/60">
                <SubscribeAgain noLicense={noLicense} onKey={onEnterKey} />
              </p>
            )}
          </div>
        </div>
      )}
      {switching && <SwitchRoute to="own" onClose={() => setSwitching(false)} />}
    </>
  );
}
