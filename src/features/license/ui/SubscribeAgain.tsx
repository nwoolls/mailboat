import { useState } from "react";
import { commands, type StorePage } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";

/** Opens the store's page in the browser; false when it couldn't be opened. */
export const openStore = (page: StorePage): Promise<boolean> =>
  unwrap(commands.licenseOpen(page)).then(
    () => true,
    () => false,
  );

/**
 * Shown once "Renew" was pressed: the store's page can renew for a while
 * after a trial ends, and has nothing to press once a subscription was
 * canceled for good (docs/PAID.md → When a subscription ends). The app
 * can't tell which it is. A new subscription has a new key, so once the
 * checkout is open, `onKey` opens the key's field.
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
