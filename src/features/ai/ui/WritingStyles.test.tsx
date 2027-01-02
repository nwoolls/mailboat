import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../../../platform/tauri/bindings";

let accounts: Account[] = [];
/** Each save as the command gets it; answers right away unless held. */
const mutate = vi.fn<(v: { account: number; style: string }) => Promise<void>>(() =>
  Promise.resolve(),
);

vi.mock("../../../shared/lib/queries", () => ({
  useAccounts: () => ({ data: accounts }),
  useAppInfo: () => ({ data: { writingStyleMax: 300 } }),
  useSetWritingStyle: () => ({
    mutateAsync: (v: { account: number; style: string }) => mutate(v),
  }),
}));
vi.mock("../../../shared/lib/toast", () => ({ showToast: vi.fn() }));

const { WritingStyles } = await import("./WritingStyles");
const { forgetStyleSaves, styleSavesSettled } = await import("./styleSaves");

const account = (id: number, email: string, writingStyle = ""): Account => ({
  id,
  email,
  displayName: null,
  avatarUrl: null,
  color: "#5b8def",
  oauthClient: "default",
  missingPermissions: [],
  writingStyle,
  moving: false,
  notifications: true,
  notifyAbout: "inbox",
  inAll: true,
  active: true,
});

afterEach(async () => {
  cleanup();
  // A test that failed before releasing a held save mustn't hold up the next.
  await Promise.race([styleSavesSettled(), new Promise((r) => setTimeout(r, 500))]);
  forgetStyleSaves();
  mutate.mockClear();
  mutate.mockImplementation(() => Promise.resolve());
});

/** Holds the next save's answer until `release` is called (before or after it starts). */
function holdNextSave(): () => void {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  mutate.mockImplementationOnce(() => held);
  return () => release();
}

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

  it("saves a box when it loses focus, only if it changed", async () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    fireEvent.blur(box);
    fireEvent.change(box, { target: { value: " Brief. \n" } });
    fireEvent.blur(box);
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "Casual and warm." } });
    fireEvent.blur(box);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]![0]).toEqual({ account: 1, style: "Casual and warm." });
  });

  it("adds a phrase to that account's style and saves it", async () => {
    accounts = [account(1, "maya@x.example", "Friendly."), account(2, "maya@example.com")];
    render(<WritingStyles />);
    fireEvent.click(screen.getAllByRole("button", { name: "Professional" })[0]!);
    expect(screen.getByLabelText("maya@x.example")).toHaveProperty(
      "value",
      "Friendly. Professional.",
    );
    await waitFor(() =>
      expect(mutate.mock.calls[0]![0]).toEqual({ account: 1, style: "Friendly. Professional." }),
    );
    expect(screen.getByLabelText("maya@example.com")).toHaveProperty("value", "");
  });

  it("keeps the box's text when the saved style comes back", () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    const { rerender } = render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    fireEvent.change(box, { target: { value: "Warm." } });
    fireEvent.blur(box);
    // Typed back to the old value while "Warm." is on its way.
    fireEvent.change(box, { target: { value: "Brief." } });
    accounts = [account(1, "maya@x.example", "Warm.")];
    rerender(<WritingStyles />);
    expect(screen.getByLabelText("maya@x.example")).toBe(box);
    expect(box).toHaveProperty("value", "Brief.");
  });

  it("opens on the last style sent, and keeps saves in order across a reopen", async () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    const release = holdNextSave();
    const first = render(<WritingStyles />);
    let box = screen.getByLabelText("maya@x.example");
    fireEvent.change(box, { target: { value: "Warm." } });
    fireEvent.blur(box);
    fireEvent.change(box, { target: { value: "Casual." } });
    fireEvent.blur(box);
    // Settings is left and opened again before the saves answer; the
    // account's value hasn't caught up.
    first.unmount();
    render(<WritingStyles />);
    box = screen.getByLabelText("maya@x.example");
    expect(box).toHaveProperty("value", "Casual.");
    fireEvent.change(box, { target: { value: "Formal." } });
    fireEvent.blur(box);
    release();
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(3));
    expect(mutate.mock.calls.map((c) => c[0].style)).toEqual(["Warm.", "Casual.", "Formal."]);
  });

  it("saves a change back while the change is still on its way, in order", async () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    const release = holdNextSave();
    fireEvent.change(box, { target: { value: "Warm." } });
    fireEvent.blur(box);
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    // Back to what the account still says, before the first save answers.
    fireEvent.change(box, { target: { value: "Brief." } });
    fireEvent.blur(box);
    // The second waits for the first, so the database ends on the second.
    expect(mutate).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(2));
    expect(mutate.mock.calls.map((c) => c[0].style)).toEqual(["Warm.", "Brief."]);
  });

  it("names each account's phrases by its address", () => {
    accounts = [account(1, "maya@x.example"), account(2, "maya@example.com")];
    render(<WritingStyles />);
    const group = screen.getByRole("group", { name: "Add to the style for maya@example.com" });
    expect(group.querySelectorAll("button")).toHaveLength(5);
  });

  it("saves what was typed when the box goes away without losing focus", async () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    const { unmount } = render(<WritingStyles />);
    fireEvent.change(screen.getByLabelText("maya@x.example"), { target: { value: "Warm." } });
    unmount();
    await waitFor(() => expect(mutate).toHaveBeenCalledTimes(1));
    expect(mutate.mock.calls[0]![0]).toEqual({ account: 1, style: "Warm." });
  });

  it("keeps a long paste whole, leaving the limit to the counter", () => {
    accounts = [account(1, "maya@x.example")];
    render(<WritingStyles />);
    const box = screen.getByLabelText("maya@x.example");
    expect(box.hasAttribute("maxlength")).toBe(false);
    fireEvent.change(box, { target: { value: `Be${" ".repeat(600)}brief.` } });
    expect(screen.getByText("9 / 300")).toBeTruthy();
  });

  it("counts characters against the limit", () => {
    accounts = [account(1, "maya@x.example", "Brief.")];
    render(<WritingStyles />);
    expect(screen.getByText("6 / 300")).toBeTruthy();
  });
});
