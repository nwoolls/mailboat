import type { Carrier, Shipment, ShipmentStatus } from "../../../platform/tauri/bindings";

const CARRIERS: Record<Carrier, string> = {
  ups: "UPS",
  usps: "USPS",
  fedex: "FedEx",
  dhl: "DHL",
  canadaPost: "Canada Post",
  royalMail: "Royal Mail",
  ontrac: "OnTrac",
  australiaPost: "Australia Post",
  amazon: "Amazon",
};

const STATUSES: Record<ShipmentStatus, string> = {
  ordered: "Ordered",
  shipped: "Shipped",
  outForDelivery: "Out for delivery",
  delivered: "Delivered",
};

/** The card's first line: the status, carrier and store, as far as they're known. */
export function shipmentHeadline(s: Pick<Shipment, "status" | "carrier" | "store">): string {
  const status = s.status ? STATUSES[s.status] : "Package";
  return [status, s.carrier && CARRIERS[s.carrier], s.store].filter(Boolean).join(" · ");
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Today as `YYYY-MM-DD`, in local time. */
function localDay(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * "Arriving Tue, Dec 9": the day the store expects the package, until it
 * has passed or the package is delivered. The year shows when it isn't
 * this year's.
 */
export function arrivingLine(
  s: Pick<Shipment, "expected" | "status">,
  now: Date = new Date(),
): string | null {
  const day = s.expected;
  if (!day || s.status === "delivered" || day < localDay(now)) return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!parts) return null;
  const y = Number(parts[1]);
  const date = new Date(y, Number(parts[2]) - 1, Number(parts[3]));
  if (day === localDay(now)) return "Arriving today";
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (y !== now.getFullYear()) options.year = "numeric";
  return `Arriving ${date.toLocaleDateString("en-US", options)}`;
}

/** The small line: tracking and order numbers, and how many emails the card joins. */
export function detailsLine(
  s: Pick<Shipment, "trackingNumber" | "orderNumber" | "emails">,
): string | null {
  const parts = [
    s.trackingNumber && `Tracking number ${s.trackingNumber}`,
    s.orderNumber && `Order ${s.orderNumber}`,
    s.emails > 1 && `From ${s.emails} emails`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The item line: the first item, and how many more ("Linen planner and 2 more"). */
export function itemLine(s: Pick<Shipment, "item" | "moreItems">): string | null {
  if (!s.item) return null;
  return s.moreItems > 0 ? `${s.item} and ${s.moreItems} more` : s.item;
}

/** "View order" says which site it opens, since the link may come from the email. */
export function orderTitle(url: string): string {
  try {
    return `Open ${new URL(url).host}`;
  } catch {
    return "Open the order";
  }
}

/**
 * "Track package" says where it goes: the carrier's site, or, for the
 * email's own tracking link, which site that is, as "View order" does.
 */
export function trackTitle(s: Shipment): string | null {
  if (!s.trackUrl) return null;
  if (s.trackFromEmail) return orderTitle(s.trackUrl);
  return s.carrier ? `Open ${CARRIERS[s.carrier]}’s tracking page` : null;
}
