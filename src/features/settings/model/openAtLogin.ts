import type { OpenAtLogin } from "../../../platform/tauri/bindings";
import { PLATFORM, type Platform } from "../../../shared/lib/platform";
import { APP_NAME } from "../../../shared/lib/brand";

/**
 * Settings → General → Running: the Open at login switch, read from the
 * system (it can be changed there too), and on the Mac a line saying that
 * closing the window keeps the app running. Nothing to show where the
 * switch isn't offered (older macOS, Linux for now, demo mode) and closing
 * the window quits.
 */
export function runningRows(
  state: OpenAtLogin,
  platform: Platform = PLATFORM,
): {
  /** The Open at login switch, if offered. */
  login?: { on: boolean; description: string; action?: string };
  /** What closing the window does, where it doesn't quit. */
  closing?: string;
} {
  const closing =
    platform === "mac"
      ? `${APP_NAME} keeps running and goes on syncing mail and showing notifications. Click its Dock icon to open the window again, and choose Quit (⌘Q) to end it.`
      : undefined;
  const loginWhen = platform === "windows" ? "sign in to Windows" : "log in";
  const description = `Opens when you ${loginWhen}, so it syncs mail and shows notifications from the start.`;
  switch (state.kind) {
    case "on":
      return { login: { on: true, description }, closing };
    case "off":
      return { login: { on: false, description }, closing };
    case "needsApproval":
      return {
        login: {
          on: true,
          description: `Allow ${APP_NAME} in System Settings → General → Login Items for it to open when you log in.`,
          action: "Open System Settings",
        },
        closing,
      };
    case "unsupported":
      return { closing };
  }
}
