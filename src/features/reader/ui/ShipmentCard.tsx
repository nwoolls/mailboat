import type { Shipment } from "../../../platform/tauri/bindings";
import { commands } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { showToast } from "../../../shared/lib/toast";
import { PackageIcon } from "../../../shared/ui/icons";
import {
  arrivingLine,
  detailsLine,
  itemLine,
  orderTitle,
  shipmentHeadline,
  trackTitle,
} from "../model/shipment";

const BUTTON =
  "rounded-md bg-content/8 px-3 py-1 text-xs text-content/80 transition-colors duration-[120ms] hover:bg-content/12 hover:text-content";

const copy = (number: string) =>
  unwrap(commands.textCopy(number)).then(
    () => showToast({ message: "Tracking number copied" }),
    (e: Error) => showToast({ tone: "error", message: `Couldn’t copy: ${e.message}` }),
  );

/**
 * A package the email says is on its way, at the top of the email: status,
 * carrier, store, expected day, tracking and order numbers, as far as the
 * email (and the account's other emails about it) give them. "Track
 * package" opens a page the app built (the carrier's for the number, or
 * Amazon's tracker), or, when the carrier isn't known, the email's own
 * tracking link, and then says which site; "View order" may open the
 * email's own link to the order, and says which site too. Nothing is asked
 * of the carrier or store until a click. The item's picture is there only
 * when the email's images load.
 */
export function ShipmentCard({ shipment }: { shipment: Shipment }) {
  const track = trackTitle(shipment);
  const number = shipment.trackingNumber;
  const item = itemLine(shipment);
  const orderUrl = shipment.orderUrl;
  const arriving = arrivingLine(shipment);
  const details = detailsLine(shipment);
  return (
    <div className="message-notice-strong mb-3 rounded-lg px-3 py-2.5 text-[13px]">
      <div className="flex items-start gap-2.5">
        {shipment.image ? (
          <img
            src={shipment.image}
            alt=""
            referrerPolicy="no-referrer"
            className="size-10 shrink-0 rounded-md bg-white object-contain"
          />
        ) : (
          <span className="mt-0.5 shrink-0 text-content/55">
            <PackageIcon size={16} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="font-medium">{shipmentHeadline(shipment)}</div>
          {arriving && <div className="mt-0.5">{arriving}</div>}
          {item && <div className="selectable mt-0.5 truncate">{item}</div>}
          {details && <div className="selectable mt-0.5 text-xs text-content/60">{details}</div>}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {track && shipment.trackUrl && (
              <button
                type="button"
                title={track}
                onClick={() => void unwrap(commands.linkOpen(shipment.trackUrl!)).catch(() => {})}
                className={BUTTON}
              >
                Track package
              </button>
            )}
            {orderUrl && (
              <button
                type="button"
                title={orderTitle(orderUrl)}
                onClick={() => void unwrap(commands.linkOpen(orderUrl)).catch(() => {})}
                className={BUTTON}
              >
                View order
              </button>
            )}
            {number && (
              <button type="button" onClick={() => void copy(number)} className={BUTTON}>
                Copy number
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
