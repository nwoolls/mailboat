import { describe, expect, it } from "vitest";
import { openAtLoginRow } from "./openAtLogin";

describe("openAtLoginRow", () => {
  it("shows the switch as the system has it", () => {
    expect(openAtLoginRow({ kind: "on" })?.on).toBe(true);
    expect(openAtLoginRow({ kind: "off" })?.on).toBe(false);
  });

  it("points to System Settings while macOS waits for approval", () => {
    const row = openAtLoginRow({ kind: "needsApproval" });
    expect(row?.on).toBe(true);
    expect(row?.description).toContain("Login Items");
    expect(row?.action).toBe("Open System Settings");
  });

  it("offers no switch where the system can't", () => {
    expect(openAtLoginRow({ kind: "unsupported" })).toBeUndefined();
  });
});
