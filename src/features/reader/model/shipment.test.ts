import { describe, expect, it } from "vitest";
import type { Shipment } from "../../../platform/tauri/bindings";
import { itemLine, orderTitle, shipmentHeadline, trackTitle } from "./shipment";

const base: Shipment = {
  trackingNumber: "1Z999AA10123456784",
  carrier: "ups",
  trackUrl: "https://www.ups.com/track?tracknum=1Z999AA10123456784",
  status: "outForDelivery",
  orderNumber: null,
  orderUrl: null,
  item: null,
  moreItems: 0,
  image: null,
};

describe("shipment card text", () => {
  it("names the status and the carrier", () => {
    expect(shipmentHeadline(base)).toBe("Out for delivery · UPS");
    expect(trackTitle(base)).toBe("Open UPS’s tracking page");
  });

  it("falls back when either is unknown", () => {
    expect(shipmentHeadline({ ...base, status: null })).toBe("Package · UPS");
    const unknown = { ...base, carrier: null, trackUrl: null };
    expect(shipmentHeadline({ ...unknown, status: "delivered" })).toBe("Delivered");
    expect(trackTitle(unknown)).toBeNull();
  });

  it("names the first item and counts the rest", () => {
    expect(itemLine(base)).toBeNull();
    expect(itemLine({ item: "Linen planner", moreItems: 0 })).toBe("Linen planner");
    expect(itemLine({ item: "Linen planner", moreItems: 2 })).toBe("Linen planner and 2 more");
  });

  it("says which site View order opens", () => {
    expect(orderTitle("https://shop.x.example/orders/1?key=abc")).toBe("Open shop.x.example");
    expect(orderTitle("not a link")).toBe("Open the order");
  });

  it("names Amazon, whose emails give no number", () => {
    const amazon: Shipment = {
      ...base,
      trackingNumber: null,
      carrier: "amazon",
      trackUrl: "https://www.amazon.com/progress-tracker/package?orderId=1-2",
      status: "shipped",
    };
    expect(shipmentHeadline(amazon)).toBe("Shipped · Amazon");
    expect(trackTitle(amazon)).toBe("Open Amazon’s tracking page");
  });
});
