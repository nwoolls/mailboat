import type { OpenAtLogin } from "../../../platform/tauri/bindings";

import { APP_NAME } from "../../../shared/lib/brand";

/**
 * Settings → General → System: the Open at login switch, read from the
 * system (it can be changed there too). Nothing to show where the switch
 * isn't offered (older macOS, Linux for now, demo mode).
 */
export function openAtLoginRow(
  state: OpenAtLogin,
): { on: boolean; description?: string; action?: string } | undefined {
  switch (state.kind) {
    case "on":
      return { on: true };
    case "off":
      return { on: false };
    case "needsApproval":
      return {
        on: true,
        description: `Allow ${APP_NAME} in System Settings → General → Login Items.`,
        action: "Open System Settings",
      };
    case "unsupported":
      return undefined;
  }
}
