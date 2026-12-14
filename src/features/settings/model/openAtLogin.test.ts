import { describe, expect, it } from "vitest";
import { openAtLoginRow } from "./openAtLogin";

describe("openAtLoginRow", () => {
  it("shows the switch as the system has it", () => {
    expect(openAtLoginRow({ kind: "on" }, "mac")?.on).toBe(true);
    expect(openAtLoginRow({ kind: "off" }, "mac")?.on).toBe(false);
  });

  it("says Windows' own word for logging in", () => {
    expect(openAtLoginRow({ kind: "off" }, "windows")?.description).toContain("sign in to Windows");
    expect(openAtLoginRow({ kind: "off" }, "mac")?.description).toContain("log in");
  });

  it("points to System Settings while macOS waits for approval", () => {
    const row = openAtLoginRow({ kind: "needsApproval" }, "mac");
    expect(row?.on).toBe(true);
    expect(row?.description).toContain("Login Items");
    expect(row?.action).toBe("Open System Settings");
  });

  it("offers no switch where the system can't", () => {
    expect(openAtLoginRow({ kind: "unsupported" }, "mac")).toBeUndefined();
    expect(openAtLoginRow({ kind: "unsupported" }, "linux")).toBeUndefined();
  });
});
