import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { IS_MAC } from "../lib/platform";
import { Toast } from "./Toast";

afterEach(cleanup);

const noop = () => {};

describe("Toast", () => {
  it("shows the undo key in a key cap inside an Undo button", () => {
    render(
      <Toast
        toast={{
          id: 1,
          message: "Conversation archived",
          action: { label: "Undo", run: noop, undo: true },
        }}
        onDismiss={noop}
      />,
    );
    const button = screen.getByRole("button", { name: "Undo" });
    const key = button.querySelector("kbd");
    expect(key?.getAttribute("aria-hidden")).toBe("true");
    // The key shown and the one announced are the same, on either system.
    expect([key?.textContent, button.getAttribute("aria-keyshortcuts")]).toEqual(
      IS_MAC ? ["⌘Z", "Meta+Z"] : ["Ctrl+Z", "Control+Z"],
    );
  });

  it("shows no key for a button that isn't an Undo", () => {
    render(
      <Toast
        toast={{ id: 2, message: "Saved", action: { label: "Show in Finder", run: noop } }}
        onDismiss={noop}
      />,
    );
    const button = screen.getByRole("button", { name: "Show in Finder" });
    expect(button.querySelector("kbd")).toBeNull();
    expect(button.hasAttribute("aria-keyshortcuts")).toBe(false);
  });
});
