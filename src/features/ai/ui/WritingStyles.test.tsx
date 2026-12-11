import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../../../platform/tauri/bindings";

let accounts: Account[] = [];
const mutate = vi.fn();

vi.mock("../../../shared/lib/queries", () => ({
  useAccounts: () => ({ data: accounts }),
  useAppInfo: () => ({ data: { writingStyleMax: 300 } }),
  useSetWritingStyle: () => ({ mutate: (...a: unknown[]) => mutate(...a) }),
}));
vi.mock("../../../shared/lib/toast", () => ({ showToast: vi.fn() }));

const { WritingStyles } = await import("./WritingStyles");

const account = (id: number, email: string, writingStyle = ""): Account => ({
  id,
  email,
  displayName: null,
  avatarUrl: null,
  color: "#5b8def",
  oauthClient: "default",
  missingPermissions: [],
  writingStyle,
});

afterEach(() => {
  cleanup();
  mutate.mockClear();
});

describe("WritingStyles", () => {
  it("shows nothing without accounts", () => {
    accounts = [];
    const { container } = render(<WritingStyles />);
    expect(container.textContent).toBe("");
  });

  it("gives each account its own box, labeled by its address", () => {
    accounts = [account(1, "maya@x.example", "Professional."), account(2, "maya@example.com")];
    render(<WritingStyles />);
    expect(screen.getByLabelText("maya@x.example")).toHaveProperty("value", "Professional.");
    expect(screen.getByLabelText("maya@example.com")).toHaveProperty("value", "");
  });

  it("saves a box when it loses focus, only if it changed", () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    fireEvent.blur(box);
    fireEvent.change(box, { target: { value: " Brief. \n" } });
    fireEvent.blur(box);
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "Casual and warm." } });
    fireEvent.blur(box);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]![0]).toEqual({ account: 1, style: "Casual and warm." });
  });

  it("adds a phrase to that account's style and saves it", () => {
    accounts = [account(1, "maya@x.example", "Friendly."), account(2, "maya@example.com")];
    render(<WritingStyles />);
    fireEvent.click(screen.getAllByRole("button", { name: "Professional" })[0]!);
    expect(screen.getByLabelText("maya@x.example")).toHaveProperty(
      "value",
      "Friendly. Professional.",
    );
    expect(mutate.mock.calls[0]![0]).toEqual({ account: 1, style: "Friendly. Professional." });
    expect(screen.getByLabelText("maya@example.com")).toHaveProperty("value", "");
  });

  it("shows a style saved elsewhere, without remounting the box", () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    const { rerender } = render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    accounts = [account(1, "maya@x.example", "Casual.")];
    rerender(<WritingStyles />);
    expect(screen.getByLabelText("maya@x.example")).toBe(box);
    expect(box).toHaveProperty("value", "Casual.");
  });

  it("counts characters against the limit", () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    render(<WritingStyles />);
    expect(screen.getByText("6 / 300")).toBeTruthy();
  });
});
