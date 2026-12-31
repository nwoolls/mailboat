import { useRef, useState } from "react";
import { commands, type RenewOpened, type StorePage } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";

/** Opens the store's page in the browser; false when it couldn't be opened. */
export const openStore = (page: StorePage): Promise<boolean> =>
  unwrap(commands.licenseOpen(page)).then(
    () => true,
    () => false,
  );

/**
 * What Renew does: Rust asks the store first, then opens this license's
 * checkout or the store's portal. `onOpened` gets which, or null when neither
 * could be opened. A second press meanwhile is ignored, so two
 * checkouts never open.
 */
export function useRenew(onOpened: (what: RenewOpened | null) => void) {
  const busy = useRef(false);
  const renew = () => {
    if (busy.current) return;
    busy.current = true;
    void unwrap(commands.licenseRenew())
      .catch(() => null)
      .then((what) => {
        busy.current = false;
        onOpened(what);
      });
  };
  return { renew };
}

/**
 * Shown once "Renew" opened the store's portal rather than the checkout: it
 * may have nothing to press, as when the license was canceled for good, and
 * the app can't tell. A new subscription has a new key, so once the checkout
 * is open, `onKey` opens the key's field.
 */
export function SubscribeAgain({
  noLicense = false,
  onKey,
}: {
  /** No license on this computer, so the store's page was opened to look, not to renew. */
  noLicense?: boolean;
  onKey: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed
        ? "Couldn’t open your browser."
        : noLicense
          ? "No subscription there?"
          : "Nothing to renew there?"}{" "}
      <button
        type="button"
        onClick={() =>
          void openStore("checkout").then((opened) => {
            setFailed(!opened);
            if (opened) onKey();
          })
        }
        className="text-accent hover:underline"
      >
        Subscribe again
      </button>
      , then enter the new key.
    </>
  );
}
