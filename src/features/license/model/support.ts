import type { Address } from "../../../platform/tauri/bindings";
import { APP_NAME, SUPPORT_EMAIL } from "../../../shared/lib/brand";
import { PLATFORM, type Platform } from "../../../shared/lib/platform";

export const SUPPORT: Address = { name: null, email: SUPPORT_EMAIL };

const SYSTEM: Record<Platform, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

/**
 * What a new message to us starts with (Help → Email us), as the editor's
 * HTML: a line to write on, then the version and system, where the person
 * can see and delete them.
 */
export function supportBody(version: string | undefined, platform: Platform = PLATFORM): string {
  const app = version ? `${APP_NAME} ${version}` : APP_NAME;
  return `<p></p><p></p><p>${app} on ${SYSTEM[platform]}</p>`;
}
