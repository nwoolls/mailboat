import { describe, expect, it } from "vitest";
import { runningRows } from "./openAtLogin";

describe("runningRows", () => {
  it("shows the switch as the system has it", () => {
    expect(runningRows({ kind: "on" }, "mac").login?.on).toBe(true);
    expect(runningRows({ kind: "off" }, "mac").login?.on).toBe(false);
  });

  it("says Windows' own word for logging in", () => {
    expect(runningRows({ kind: "off" }, "windows").login?.description).toContain(
      "sign in to Windows",
    );
    expect(runningRows({ kind: "off" }, "mac").login?.description).toContain("log in");
  });

  it("points to System Settings while macOS waits for approval", () => {
    const row = runningRows({ kind: "needsApproval" }, "mac").login;
    expect(row?.on).toBe(true);
    expect(row?.description).toContain("Login Items");
    expect(row?.action).toBe("Open System Settings");
  });

  it("offers no switch where the system can't", () => {
    expect(runningRows({ kind: "unsupported" }, "mac").login).toBeUndefined();
  });

  it("says closing the window keeps the app running on the Mac only", () => {
    expect(runningRows({ kind: "unsupported" }, "mac").closing).toContain("keeps running");
    expect(runningRows({ kind: "off" }, "windows").closing).toBeUndefined();
    expect(runningRows({ kind: "unsupported" }, "linux")).toEqual({ closing: undefined });
  });
});
