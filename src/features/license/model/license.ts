import type { LicenseInfo } from "../../../platform/tauri/bindings";
import { STORE_NAME } from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";
import { APP_NAME } from "../../../shared/lib/brand";
import { accountsRoute, plainError, type Route } from "../../onboarding/model/onboarding";

/**
 * The paid option's license (docs/PAID.md → The license), as the screens
 * need it. Rust keeps it and checks it with the store; this only reads it.
 */

/**
 * Whether the license lets the paid route sign in now: the store's last yes is
 * less than 7 days old, whatever it said since.
 */
export function isLicensed(info: LicenseInfo | undefined): boolean {
  return info?.state === "active" || info?.state === "unverified" || info?.state === "refused";
}

/** What to tell someone whose key wasn't activated. */
export function activationError(error: unknown): string {
  if (error instanceof IpcError && error.kind === "network")
    return `Can’t reach ${STORE_NAME} right now. Check your connection, then try again.`;
  return plainError(error);
}

/** How the license looks in Settings → Subscription. */
export type LicenseStatus = {
  /** The dot's color: fine, a warning, or stopped. */
  tone: "ok" | "warn" | "off";
  label: string;
  text: string;
  /** Whether a key can be entered here (none, or one that's ending or ended). */
  needsKey: boolean;
};

/** "Dec 14", in the reader's language. */
function day(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Midnight before `t`, local time. */
const start = (t: number) => new Date(t).setHours(0, 0, 0, 0);

/** "today", "yesterday" or "on Dec 14", for when the store last answered. */
function when(ms: number, now: number): string {
  const days = Math.round((start(now) - start(ms)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `on ${day(ms)}`;
}

const PAUSED = "Gmail sync and sending are paused. Your mail stays here to read and search.";

/**
 * The license's state in words, for Settings → Subscription. On the free
 * route (`paid` false) nothing depends on the license, so nothing is said
 * to pause or to stop working on a date.
 */
export function licenseStatus(info: LicenseInfo, now: number, paid = true): LicenseStatus {
  const status = paidStatus(info, now);
  if (paid || info.state === "active") return status;
  if (info.state === "unverified")
    return {
      ...status,
      text: `Can’t reach ${STORE_NAME} right now. Your accounts don’t use this license.`,
    };
  if (info.state === "ended")
    return {
      ...status,
      label: "Not confirmed",
      text: `${STORE_NAME} hasn’t confirmed the license for 7 days. Your accounts don’t use this license.`,
    };
  return { ...status, text: "Your accounts don’t use this license." };
}

function paidStatus(info: LicenseInfo, now: number): LicenseStatus {
  const until = info.until === null ? null : day(info.until);
  switch (info.state) {
    case "active":
      return {
        tone: "ok",
        label: "Active",
        text:
          info.checkedAt === null ? "" : `Checked with ${STORE_NAME} ${when(info.checkedAt, now)}.`,
        needsKey: false,
      };
    case "unverified":
      return {
        tone: "warn",
        label: "Active",
        text: `Can’t reach ${STORE_NAME} right now. ${APP_NAME} keeps working${until ? ` until ${until}` : ""}, and keeps trying.`,
        needsKey: false,
      };
    case "refused":
      return {
        tone: "warn",
        label: "Ending",
        text: `${STORE_NAME} no longer accepts this license here. ${APP_NAME} keeps working${until ? ` until ${until}` : ""}.`,
        needsKey: true,
      };
    case "ended":
      return {
        tone: "off",
        label: "Paused",
        text: `${STORE_NAME} hasn’t confirmed the license for 7 days. Gmail sync and sending are paused until it does.`,
        needsKey: true,
      };
    case "endedRefused":
      return { tone: "off", label: "Ended", text: PAUSED, needsKey: true };
    case "none":
      return {
        tone: "off",
        label: "No license on this computer",
        text: PAUSED,
        needsKey: true,
      };
  }
}

/**
 * Whether Settings shows Subscription: in a build with the paid option, on
 * either route. On the paid route it shows the license; on the free route,
 * what the paid one offers and the way to switch.
 */
export function showsSubscription(info: LicenseInfo | undefined): boolean {
  return info?.available ?? false;
}

/**
 * The route Settings → Subscription shows: the accounts' (one route per
 * app), or with no accounts on either (none yet, or only the demo's), paid
 * while there's a license here.
 */
export function subscriptionRoute(
  info: LicenseInfo | undefined,
  accounts: readonly { oauthClient: string }[],
): Route {
  return accountsRoute(accounts) ?? (info && info.state !== "none" ? "paid" : "own");
}

/** Where the sign-out tip's "Don't show this again" is kept. */
export const SIGN_OUT_TIP_STORAGE_KEY = "prefs.signOutTipHidden";

/** The tip under the signed-out notice, on the free route. */
export const SIGN_OUT_TIP = `On your own credentials, Google ends sign-ins every 7 days. ${APP_NAME}’s own sign-in, verified by Google, stays signed in.`;

/**
 * Whether the signed-out notice carries the tip: in a build with the paid
 * option, on the free route, while Google has signed an account out (not
 * one waiting to finish a switch), until "Don't show this again".
 */
export function showsSignOutTip(
  info: LicenseInfo | undefined,
  accounts: readonly { oauthClient: string }[],
  signedOut: readonly { moving: boolean }[],
  hidden: boolean,
): boolean {
  return (
    !hidden &&
    showsSubscription(info) &&
    subscriptionRoute(info, accounts) === "own" &&
    signedOut.some((a) => !a.moving)
  );
}

/** The banner above the mail once the paid route has stopped. */
export type EndedBanner = { title: string; text: string };

/**
 * What the banner says when the accounts are on the paid route and the
 * license no longer lets them sync (docs/PAID.md → When a subscription
 * ends), or null while there's nothing to say. Only then: the license's
 * state otherwise lives in Settings → Subscription.
 */
export function endedBanner(
  info: LicenseInfo | undefined,
  accounts: readonly { oauthClient: string }[],
): EndedBanner | null {
  if (!info?.available || isLicensed(info) || accountsRoute(accounts) !== "paid") return null;
  switch (info.state) {
    case "ended":
      return {
        title: "Can’t confirm your subscription",
        text: licenseStatus(info, 0).text,
      };
    case "endedRefused":
      return { title: "Your subscription has ended", text: PAUSED };
    default:
      return { title: "No license on this computer", text: PAUSED };
  }
}

/** Where switching route stands, for its progress dialog. */
export function switchProgress(
  accounts: readonly { moving: boolean }[],
  to: Route,
): { done: boolean; title: string; lead: string } {
  const moved = accounts.filter((a) => !a.moving).length;
  const done = moved === accounts.length;
  if (done)
    return {
      done,
      title: "All set",
      lead:
        to === "paid"
          ? `Every account now uses ${APP_NAME}’s sign-in.`
          : "Every account now signs in through your own Google Cloud project.",
    };
  return {
    done,
    title: "Moving your accounts",
    lead: `Sign in to each account in your browser. ${moved} of ${accounts.length} done.`,
  };
}

/** How many computers the license covers, as the store says, in words. */
export function covers(limit: number | null): string {
  if (limit === null) return "";
  return `Your license covers ${limit === 1 ? "1 computer" : `up to ${limit} computers`}. `;
}
