import type { Mailto } from "../../../platform/tauri/bindings";
import { APP_NAME, SUPPORT_EMAIL } from "../../../shared/lib/brand";
import { PLATFORM, type Platform } from "../../../shared/lib/platform";

const SYSTEM: Record<Platform, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

/**
 * Help → Email us: a new message to us, with the version and system
 * under the space to write, where the person can see and delete them.
 */
export function supportEmail(version: string | undefined, platform: Platform = PLATFORM): Mailto {
  const app = version ? `${APP_NAME} ${version}` : APP_NAME;
  return {
    to: [SUPPORT_EMAIL],
    cc: [],
    bcc: [],
    subject: "",
    body: `\n\n${app} on ${SYSTEM[platform]}`,
  };
}
