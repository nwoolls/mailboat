import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const updateCheck = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/bindings", async (original) => ({
  ...(await original<object>()),
  commands: { updateCheck },
}));

import { checkForUpdates, lookForNewest, useUpdateState } from "./updateStore";

const found = (version: string) => Promise.resolve({ status: "ok", data: { version } });

it("an update found earlier is looked past, and stands if the look fails", async () => {
  const version = () => {
    const { result } = renderHook(() => useUpdateState());
    return result.current.kind === "available" ? result.current.version : null;
  };
  updateCheck.mockImplementationOnce(() => found("0.8.0"));
  await checkForUpdates();
  expect(version()).toBe("0.8.0");
  updateCheck.mockImplementationOnce(() =>
    Promise.resolve({ status: "error", error: { kind: "network", message: "offline" } }),
  );
  await lookForNewest();
  expect(version()).toBe("0.8.0");
  updateCheck.mockImplementationOnce(() => found("0.9.0"));
  await lookForNewest();
  expect(version()).toBe("0.9.0");
});
