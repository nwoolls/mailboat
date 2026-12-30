import { describe, expect, it } from "vitest";
import type { LicenseInfo, LicenseState } from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";
import {
  activationError,
  covers,
  endedBanner,
  isLicensed,
  licenseStatus,
  showsSignOutTip,
  showsSubscription,
  subscriptionRoute,
  switchProgress,
} from "./license";

const info = (state: LicenseState): LicenseInfo => ({
  available: true,
  state,
  until: null,
  displayKey: null,
  email: null,
  deviceLimit: null,
  checkedAt: null,
  checkout: true,
  price: null,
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
  it("says Freemius can't be reached in words, not the network error", () => {
    const e = new IpcError({
      kind: "network",
      message: "network error: error sending request",
    });
    expect(activationError(e)).toBe(
      "Can’t reach Freemius right now. Check your connection, then try again.",
    );
  });

  it("passes Freemius's refusals and other problems on as they are", () => {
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

describe("licenseStatus", () => {
  const now = new Date(2026, 11, 17, 15, 0).getTime();
  const at = (over: Partial<LicenseInfo>): LicenseInfo => ({
    available: true,
    state: "active",
    until: new Date(2026, 11, 24).getTime(),
    displayKey: "MADEUP-…1F37",
    email: null,
    deviceLimit: null,
    checkedAt: new Date(2026, 11, 17, 9, 0).getTime(),
    checkout: true,
    price: null,
    portal: true,
    ...over,
  });
  const dec = (d: number) =>
    new Date(2026, 11, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  it("says when Freemius last answered an active license", () => {
    expect(licenseStatus(at({}), now)).toMatchObject({
      tone: "ok",
      label: "Active",
      needsKey: false,
    });
    expect(licenseStatus(at({}), now).text).toBe("Checked with Freemius today.");
    const yesterday = new Date(2026, 11, 16, 23, 0).getTime();
    expect(licenseStatus(at({ checkedAt: yesterday }), now).text).toBe(
      "Checked with Freemius yesterday.",
    );
    const earlier = new Date(2026, 11, 14, 8, 0).getTime();
    expect(licenseStatus(at({ checkedAt: earlier }), now).text).toBe(
      `Checked with Freemius on ${dec(14)}.`,
    );
  });

  it("says how long the app keeps working while Freemius can't be reached or says no", () => {
    const offline = licenseStatus(at({ state: "unverified" }), now);
    expect(offline).toMatchObject({ tone: "warn", label: "Active", needsKey: false });
    expect(offline.text).toContain(`until ${dec(24)}`);
    const refused = licenseStatus(at({ state: "refused" }), now);
    expect(refused).toMatchObject({ tone: "warn", label: "Ending", needsKey: true });
    expect(refused.text).toContain(`until ${dec(24)}`);
  });

  it("says Gmail is paused once the license has ended, or there is none", () => {
    for (const state of ["ended", "endedRefused", "none"] as const) {
      const s = licenseStatus(at({ state, until: null }), now);
      expect(s.tone).toBe("off");
      expect(s.needsKey).toBe(true);
      expect(s.text).toContain("paused");
    }
    expect(licenseStatus(at({ state: "ended", until: null }), now).text).toContain(
      "hasn’t confirmed the license for 7 days",
    );
  });

  it("says nothing stops on the free route, whose accounts don't use the license", () => {
    const own = (state: LicenseState) => licenseStatus(at({ state }), now, false);
    for (const state of ["unverified", "refused", "ended", "endedRefused"] as const) {
      expect(own(state).text).toContain("Your accounts don’t use this license.");
      expect(`${own(state).label} ${own(state).text}`).not.toMatch(/paused|until/i);
    }
    // Why still differs: Freemius can't be reached, or doesn't accept the key.
    expect(own("unverified").text).toContain("Can’t reach Freemius");
    expect(own("ended").label).toBe("Not confirmed");
    expect(own("ended").text).toContain("hasn’t confirmed the license for 7 days");
    expect(own("endedRefused").label).toBe("Ended");
    expect(licenseStatus(at({}), now, false).text).toBe("Checked with Freemius today.");
  });
});

describe("showsSubscription", () => {
  const license = (over: Partial<LicenseInfo>): LicenseInfo => ({
    available: true,
    state: "none",
    until: null,
    displayKey: null,
    email: null,
    deviceLimit: null,
    checkedAt: null,
    checkout: true,
    price: null,
    portal: true,
    ...over,
  });

  it("shows on either route, in a build with the paid option", () => {
    expect(showsSubscription(license({}))).toBe(true);
    expect(showsSubscription(license({ available: false, state: "active" }))).toBe(false);
    expect(showsSubscription(undefined)).toBe(false);
  });
});

describe("subscriptionRoute", () => {
  const license = (state: LicenseState): LicenseInfo => info(state);

  it("follows the accounts, then the license when no account says", () => {
    // An account on the user's own client: own, even with a license here
    // (activated, then the switch never started).
    expect(subscriptionRoute(license("active"), [{ oauthClient: "default" }])).toBe("own");
    expect(subscriptionRoute(license("none"), [{ oauthClient: "paid" }])).toBe("paid");
    // No accounts, or only the demo's: the license decides.
    expect(subscriptionRoute(license("none"), [])).toBe("own");
    expect(subscriptionRoute(license("ended"), [{ oauthClient: "demo" }])).toBe("paid");
    expect(subscriptionRoute(undefined, [])).toBe("own");
  });
});

describe("endedBanner", () => {
  const paid = [{ oauthClient: "paid" }];

  it("shows only on the paid route once the license stops it", () => {
    for (const state of ["active", "unverified", "refused"] as const)
      expect(endedBanner(info(state), paid)).toBeNull();
    // The free route, the demo's own client, or no accounts: nothing stopped.
    expect(endedBanner(info("endedRefused"), [{ oauthClient: "default" }])).toBeNull();
    expect(endedBanner(info("endedRefused"), [{ oauthClient: "demo" }])).toBeNull();
    expect(endedBanner(info("endedRefused"), [])).toBeNull();
    // A build without the paid option says nothing about it.
    expect(endedBanner({ ...info("endedRefused"), available: false }, paid)).toBeNull();
    expect(endedBanner(undefined, paid)).toBeNull();
  });

  it("says why sync stopped", () => {
    expect(endedBanner(info("endedRefused"), paid)?.title).toBe("Your subscription has ended");
    expect(endedBanner(info("none"), paid)?.title).toBe("No license on this computer");
    // Not a refusal: Freemius hasn't answered for 7 days, so it may come back.
    const unconfirmed = endedBanner(info("ended"), paid);
    expect(unconfirmed?.title).toBe("Can’t confirm your subscription");
    expect(unconfirmed?.text).toMatch(/paused until it does/);
    for (const state of ["ended", "endedRefused", "none"] as const)
      expect(endedBanner(info(state), paid)?.text).toMatch(/paused/);
  });
});

describe("showsSignOutTip", () => {
  const own = [{ oauthClient: "default" }];
  const out = [{ moving: false }];

  it("shows on the free route while Google has signed an account out", () => {
    expect(showsSignOutTip(info("none"), own, out, false)).toBe(true);
    // The demo's accounts, without a license here, count as the free route.
    expect(showsSignOutTip(info("none"), [{ oauthClient: "demo" }], out, false)).toBe(true);
  });

  it("stays away otherwise", () => {
    // Hidden for good, nobody signed out, or only an account finishing a switch.
    expect(showsSignOutTip(info("none"), own, out, true)).toBe(false);
    expect(showsSignOutTip(info("none"), own, [], false)).toBe(false);
    expect(showsSignOutTip(info("none"), own, [{ moving: true }], false)).toBe(false);
    // The paid route, and a build without the paid option.
    expect(showsSignOutTip(info("active"), [{ oauthClient: "paid" }], out, false)).toBe(false);
    expect(showsSignOutTip({ ...info("none"), available: false }, own, out, false)).toBe(false);
    expect(showsSignOutTip(undefined, own, out, false)).toBe(false);
  });
});

describe("switchProgress", () => {
  it("counts the accounts moved, and is done when none is left", () => {
    const partway = switchProgress([{ moving: false }, { moving: true }], "paid");
    expect(partway.done).toBe(false);
    expect(partway.lead).toContain("1 of 2 done");
    const done = switchProgress([{ moving: false }, { moving: false }], "own");
    expect(done).toMatchObject({ done: true, title: "All set" });
    expect(done.lead).toContain("your own Google Cloud project");
  });
});

describe("covers", () => {
  it("says the limit Freemius gave, and nothing without one", () => {
    expect(covers(3)).toBe("Your license covers up to 3 computers. ");
    expect(covers(1)).toBe("Your license covers 1 computer. ");
    expect(covers(null)).toBe("");
  });
});
