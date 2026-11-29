import type { Carrier, Shipment, ShipmentStatus } from "../../../platform/tauri/bindings";

const CARRIERS: Record<Carrier, string> = {
  ups: "UPS",
  usps: "USPS",
  fedex: "FedEx",
  dhl: "DHL",
  amazon: "Amazon",
};

const STATUSES: Record<ShipmentStatus, string> = {
  shipped: "Shipped",
  outForDelivery: "Out for delivery",
  delivered: "Delivered",
};

/** The card's first line: the status and carrier, as far as they're known. */
export function shipmentHeadline(s: Shipment): string {
  const status = s.status ? STATUSES[s.status] : "Package";
  return s.carrier ? `${status} · ${CARRIERS[s.carrier]}` : status;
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

/** "Track package" says where it goes, since it opens the carrier's site. */
export function trackTitle(s: Shipment): string | null {
  return s.carrier && s.trackUrl ? `Open ${CARRIERS[s.carrier]}’s tracking page` : null;
}
