import { commands, type PolarPage } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";

export const openPolar = (page: PolarPage) =>
  void unwrap(commands.licenseOpen(page)).catch(() => {});

/**
 * Shown once Renew on Polar was pressed: Polar's page can renew for 14 days
 * after a trial ends, and has nothing to press once a subscription is over
 * for good (docs/PAID.md → When a subscription ends). The app can't tell
 * which it is. A new subscription has a new key, so `onKey` opens its field.
 */
export function SubscribeAgain({ onKey }: { onKey: () => void }) {
  return (
    <>
      Nothing to renew there?{" "}
      <button
        type="button"
        onClick={() => {
          openPolar("checkout");
          onKey();
        }}
        className="text-accent hover:underline"
      >
        Subscribe again
      </button>
      , then enter the new key.
    </>
  );
}
