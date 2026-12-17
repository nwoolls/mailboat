import { describe, expect, it } from "vitest";
import type { LicenseInfo, LicenseState } from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";
import { activationError, isLicensed } from "./license";

const info = (state: LicenseState): LicenseInfo => ({
  available: true,
  state,
  until: null,
  displayKey: null,
  checkedAt: null,
  checkout: true,
  portal: true,
});

describe("isLicensed", () => {
  it("lets the paid route sign in until the 7 days are over", () => {
    expect(isLicensed(info("active"))).toBe(true);
    expect(isLicensed(info("unverified"))).toBe(true);
    expect(isLicensed(info("refused"))).toBe(true);
    expect(isLicensed(info("none"))).toBe(false);
    expect(isLicensed(info("ended"))).toBe(false);
    expect(isLicensed(info("endedRefused"))).toBe(false);
    expect(isLicensed(undefined)).toBe(false);
  });
});

describe("activationError", () => {
  it("says Polar can't be reached in words, not the network error", () => {
    const e = new IpcError({
      kind: "network",
      message: "network error: error sending request",
    });
    expect(activationError(e)).toBe(
      "Can’t reach Polar right now. Check your connection, then try again.",
    );
  });

  it("passes Polar's refusals and other problems on as they are", () => {
    const refused = new IpcError({
      kind: "license",
      message: "This license key wasn't recognized.",
    });
    expect(activationError(refused)).toBe("This license key wasn't recognized.");
    const empty = new IpcError({
      kind: "invalid",
      message: "invalid input: Enter a license key.",
    });
    expect(activationError(empty)).toBe("Enter a license key.");
  });
});
