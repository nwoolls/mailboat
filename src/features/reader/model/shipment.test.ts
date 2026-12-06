import { describe, expect, it } from "vitest";
import type { Shipment } from "../../../platform/tauri/bindings";
import {
  arrivingLine,
  detailsLine,
  itemLine,
  orderTitle,
  shipmentHeadline,
  trackTitle,
} from "./shipment";

const base: Shipment = {
  trackingNumber: "1Z999AA10123456784",
  carrier: "ups",
  trackUrl: "https://www.ups.com/track?tracknum=1Z999AA10123456784",
  trackFromEmail: false,
  status: "outForDelivery",
  orderNumber: null,
  orderUrl: null,
  item: null,
  moreItems: 0,
  store: null,
  expected: null,
  emails: 1,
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

  it("adds the store after the carrier, and names the new statuses and carriers", () => {
    expect(shipmentHeadline({ ...base, store: "Fernhill Paper Co." })).toBe(
      "Out for delivery · UPS · Fernhill Paper Co.",
    );
    expect(shipmentHeadline({ status: "ordered", carrier: null, store: "Maple and Pine" })).toBe(
      "Ordered · Maple and Pine",
    );
    expect(shipmentHeadline({ status: "delivered", carrier: "canadaPost", store: null })).toBe(
      "Delivered · Canada Post",
    );
  });

  it("says when the package should arrive, until it has", () => {
    const now = new Date(2026, 11, 5, 15, 0);
    expect(arrivingLine({ expected: "2026-12-09", status: "shipped" }, now)).toBe(
      "Arriving Wed, Dec 9",
    );
    expect(arrivingLine({ expected: "2026-12-05", status: "shipped" }, now)).toBe("Arriving today");
    expect(arrivingLine({ expected: "2027-01-04", status: "ordered" }, now)).toBe(
      "Arriving Mon, Jan 4, 2027",
    );
    expect(arrivingLine({ expected: "2026-12-04", status: "shipped" }, now)).toBeNull();
    expect(arrivingLine({ expected: "2026-12-09", status: "delivered" }, now)).toBeNull();
    expect(arrivingLine({ expected: null, status: "shipped" }, now)).toBeNull();
  });

  it("counts the emails the card joins", () => {
    expect(detailsLine(base)).toBe("Tracking number 1Z999AA10123456784");
    expect(detailsLine({ trackingNumber: null, orderNumber: "FP-1042", emails: 3 })).toBe(
      "Order FP-1042 · From 3 emails",
    );
    expect(detailsLine({ trackingNumber: null, orderNumber: null, emails: 1 })).toBeNull();
  });

  it("says which site the email's own tracking link opens", () => {
    const fromEmail: Shipment = {
      ...base,
      carrier: null,
      trackUrl: "https://track.maple.example/t/1",
      trackFromEmail: true,
    };
    expect(trackTitle(fromEmail)).toBe("Open track.maple.example");
  });
});
