import type { LicenseInfo } from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";
import { APP_NAME } from "../../../shared/lib/brand";
import { plainError } from "../../onboarding/model/onboarding";

/**
 * The paid option's license (docs/PAID.md → The license), as the screens
 * need it. Rust keeps it and checks it with Polar; this only reads it.
 */

/**
 * Whether the license lets the paid route sign in now: Polar's last yes is
 * less than 7 days old, whatever it said since.
 */
export function isLicensed(info: LicenseInfo | undefined): boolean {
  return info?.state === "active" || info?.state === "unverified" || info?.state === "refused";
}

/** What to tell someone whose key wasn't activated. */
export function activationError(error: unknown): string {
  if (error instanceof IpcError && error.kind === "network")
    return "Can’t reach Polar right now. Check your connection, then try again.";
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

/** "today", "yesterday" or "on Dec 14", for when Polar last answered. */
function when(ms: number, now: number): string {
  const days = Math.round((start(now) - start(ms)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return `on ${day(ms)}`;
}

const PAUSED = "Gmail sync and sending are paused. Your mail stays here to read and search.";

/** The license's state in words, for Settings → Subscription. */
export function licenseStatus(info: LicenseInfo, now: number): LicenseStatus {
  const until = info.until === null ? null : day(info.until);
  switch (info.state) {
    case "active":
      return {
        tone: "ok",
        label: "Active",
        text: info.checkedAt === null ? "" : `Checked with Polar ${when(info.checkedAt, now)}.`,
        needsKey: false,
      };
    case "unverified":
      return {
        tone: "warn",
        label: "Active",
        text: `Can’t reach Polar right now. ${APP_NAME} keeps working${until ? ` until ${until}` : ""}, and keeps trying.`,
        needsKey: false,
      };
    case "refused":
      return {
        tone: "warn",
        label: "Ending",
        text: `Polar no longer accepts this license here. ${APP_NAME} keeps working${until ? ` until ${until}` : ""}.`,
        needsKey: true,
      };
    case "ended":
      return {
        tone: "off",
        label: "Paused",
        text: `Polar hasn’t confirmed the license for 7 days. ${PAUSED} They start again once Polar confirms it.`,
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
 * Whether Settings shows Subscription: in a build with the paid option, once
 * the app is on the paid route (a license here, or an account on the paid
 * client). The free route's own page comes with switching routes.
 */
export function showsSubscription(
  info: LicenseInfo | undefined,
  accounts: { oauthClient: string }[],
): boolean {
  if (!info?.available) return false;
  return info.state !== "none" || accounts.some((a) => a.oauthClient === "paid");
}

/** How many computers the license covers, as Polar says, in words. */
export function covers(limit: number | null): string {
  if (limit === null) return "";
  return `Your license covers ${limit === 1 ? "1 computer" : `up to ${limit} computers`}. `;
}
