import type { OpenAtLogin } from "../../../platform/tauri/bindings";
import { PLATFORM, type Platform } from "../../../shared/lib/platform";
import { APP_NAME } from "../../../shared/lib/brand";

/**
 * Settings → General → System: the Open at login switch, read from the
 * system (it can be changed there too). Nothing to show where the switch
 * isn't offered (older macOS, Linux for now, demo mode).
 */
export function openAtLoginRow(
  state: OpenAtLogin,
  platform: Platform = PLATFORM,
): { on: boolean; description: string; action?: string } | undefined {
  const loginWhen = platform === "windows" ? "sign in to Windows" : "log in";
  const description = `Opens when you ${loginWhen}, so it syncs mail and shows notifications from the start.`;
  switch (state.kind) {
    case "on":
      return { on: true, description };
    case "off":
      return { on: false, description };
    case "needsApproval":
      return {
        on: true,
        description: `Allow ${APP_NAME} in System Settings → General → Login Items for it to open when you log in.`,
        action: "Open System Settings",
      };
    case "unsupported":
      return undefined;
  }
}
