import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
const request = (id: number, detail: string) => ({
  id,
  at: Date.now(),
  client: "claude-ai",
  tool: "search_mail",
  accountId: null,
  threadId: null,
  subject: null,
  detail,
  ok: true,
});
let log = [request(1, '"invoice": 2 conversations')];
vi.mock("../../../platform/tauri/bindings", () => ({ commands: {}, events: {} }));
vi.mock("../../../shared/lib/queries", () => ({
  useAppSettings: () => ({ data: { ai: {}, mcp: { read: [], drafts: [] } } }),
  useSaveAppSettings: () => ({ mutate: save }),
  useAccounts: () => ({
    data: [
      { id: 1, email: "me@gmail.com", color: "#f00" },
      { id: 2, email: "me@work.example", color: "#00f" },
    ],
  }),
  useMcpSetup: () => ({
    data: {
      program: "/Applications/App.app/Contents/MacOS/app",
      claudeCodeCommand: "",
      claudeCodeInstalled: true,
      claudeCodeConnected: false,
      claudeDesktopConnected: true,
    },
  }),
  useMcpConnect: () => ({ mutate: vi.fn(), isPending: false }),
  useMcpLog: (page: number, size: number) => ({
    data: { entries: log.slice(page * size, (page + 1) * size), total: log.length },
  }),
}));

const { AiAppsGroups } = await import("./AiAppsGroups");

beforeEach(() => {
  log = [request(1, '"invoice": 2 conversations')];
});
afterEach(cleanup);

describe("AiAppsGroups", () => {
  it("is off for every account, and allowing drafts shares the account too", () => {
    render(<AiAppsGroups />);
    const read = screen.getByRole("switch", { name: "AI apps can read me@work.example" });
    expect(read.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(
      screen.getByRole("switch", { name: "AI apps can save drafts in me@work.example" }),
    );
    expect(save.mock.calls[0]![0].mcp).toEqual({ read: [2], drafts: [2] });
  });

  it("lists what AI apps asked for, by app", () => {
    render(<AiAppsGroups />);
    expect(screen.getByText("Searched “invoice”: 2 conversations")).toBeTruthy();
    expect(screen.getByText(/^Claude Desktop · /)).toBeTruthy();
  });

  it("shows ten requests a page, with a button for each page", () => {
    log = Array.from({ length: 23 }, (_, i) => request(i + 1, `"term ${i + 1}": 1 conversation`));
    render(<AiAppsGroups />);
    expect(screen.queryAllByText(/^Searched “term/)).toHaveLength(10);
    expect(screen.getByText("1–10 of 23")).toBeTruthy();
    const current = () => screen.getByRole("button", { current: "page" }).textContent;
    expect(current()).toBe("1");
    expect(screen.getByRole("button", { name: "Previous page" }).hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Page 3" }));
    expect(current()).toBe("3");
    expect(screen.getByText("21–23 of 23")).toBeTruthy();
    expect(screen.queryAllByText(/^Searched “term/)).toHaveLength(3);
    expect(screen.getByText("Searched “term 23”: 1 conversation")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next page" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByText("11–20 of 23")).toBeTruthy();
    expect(current()).toBe("2");
  });

  it("shows no pager for ten requests or fewer", () => {
    render(<AiAppsGroups />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});
