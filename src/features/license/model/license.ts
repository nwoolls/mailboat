import type { LicenseInfo } from "../../../platform/tauri/bindings";
import { IpcError } from "../../../platform/tauri/ipc";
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
