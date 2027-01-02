import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account, AccountRules, Rule } from "../../../platform/tauri/bindings";

const account: Account = {
  id: 1,
  email: "maya@x.example",
  displayName: "Maya Chen",
  avatarUrl: null,
  color: "#4c7cf0",
  oauthClient: "own",
  missingPermissions: [],
  writingStyle: "",
  moving: false,
  notifications: true,
  notifyAbout: "inbox",
  inAll: true,
  active: true,
};

/** `n` made-up rules, each for its own sender, so a page's rows tell which page it is. */
function rules(n: number): Rule[] {
  return Array.from({ length: n }, (_, i) => ({
    accountId: 1,
    filterId: `f${i}`,
    criteria: {
      from: `sender${i + 1}@x.example`,
      to: "",
      subject: "",
      hasWords: "",
      doesntHave: "",
      hasAttachment: false,
      size: null,
    },
    actions: {
      skipInbox: true,
      markRead: false,
      star: false,
      labels: [],
      neverSpam: false,
      trash: false,
      importance: "leave",
      category: null,
      forwardTo: null,
    },
  }));
}

let listed: AccountRules[] = [];

vi.mock("../../../shared/lib/queries", () => ({
  useRules: () => ({ data: listed, isPending: false, error: null }),
  useLabels: () => ({ data: [] }),
  useDeleteRule: () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null }),
}));
vi.mock("../../accounts/ui/useSignIn", () => ({
  useSignIn: () => ({ start: vi.fn(), pending: false, error: null }),
}));
vi.mock("../../accounts/ui/AccountAvatar", () => ({ AccountAvatar: () => null }));
vi.mock("./RuleEditor", () => ({ RuleEditor: () => null }));

const { RulesSection } = await import("./RulesSection");

afterEach(cleanup);

function show(count: number) {
  listed = [{ accountId: 1, state: { kind: "ready", rules: rules(count) } }];
  render(<RulesSection accounts={[account]} header={(action) => action} />);
}

const pager = () => screen.getByRole("navigation", { name: "Rules for maya@x.example, pages" });

describe("RulesSection's pages", () => {
  it("has no pager when every rule fits on one page", () => {
    show(10);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("numbers the pages and jumps straight to one", () => {
    show(25);
    expect(screen.getByText("1–10 of 25")).toBeTruthy();
    const nav = within(pager());
    expect(nav.getByRole("button", { name: "Page 1" }).getAttribute("aria-current")).toBe("page");
    expect(nav.getByRole("button", { name: "Previous page" })).toHaveProperty("disabled", true);

    fireEvent.click(nav.getByRole("button", { name: "Page 3" }));
    expect(screen.getByText("21–25 of 25")).toBeTruthy();
    expect(screen.getByText(/sender21@x\.example/)).toBeTruthy();
    expect(nav.getByRole("button", { name: "Next page" })).toHaveProperty("disabled", true);

    fireEvent.click(nav.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText("11–20 of 25")).toBeTruthy();
  });

  it("goes back to the first page when the search changes", () => {
    show(25);
    fireEvent.click(within(pager()).getByRole("button", { name: "Page 3" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search rules" }), {
      target: { value: "x.example" },
    });
    expect(screen.getByText("1–10 of 25")).toBeTruthy();
  });
});
