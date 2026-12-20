import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiSettings, ProviderStatus } from "../../../platform/tauri/bindings";

let ai: AiSettings = {};
const save = vi.fn();
const ready = (provider: ProviderStatus["provider"]): ProviderStatus =>
  ({ provider, state: "ready", account: null }) as ProviderStatus;

vi.mock("../../../shared/lib/queries", () => ({
  useAppSettings: () => ({ data: { ai } }),
  useSaveAppSettings: () => ({ mutate: (...a: unknown[]) => save(...a) }),
  useAiStatus: () => ({ data: [ready("apple"), ready("claude"), ready("chatgpt")] }),
  useAiConnect: () => ({ mutate: vi.fn(), isPending: false }),
  useAiDisconnect: () => ({ mutate: vi.fn() }),
  useAiUsage: () => ({ data: { providers: [], limits: [] } }),
  useChatgptModels: () => ({ data: [] }),
}));
vi.mock("./CodexNotice", () => ({ CodexNoticeCard: () => null }));
vi.mock("./WritingStyles", () => ({
  WritingStyles: () => <div data-testid="writing-styles" />,
}));
vi.mock("../../mcp/ui/AiAppsGroups", () => ({ AiAppsGroups: () => null }));
const aiSummariesClear = vi.fn();
vi.mock("../../../platform/tauri/bindings", async (real) => {
  const actual = await real<typeof import("../../../platform/tauri/bindings")>();
  return {
    ...actual,
    commands: { ...actual.commands, aiSummariesClear: () => aiSummariesClear() },
  };
});
const translationSteps: string[] = [];
vi.mock("./translations", () => ({
  stopTranslations: () => translationSteps.push("stop"),
  clearTranslations: () => translationSteps.push("clear"),
}));

const { AiSection } = await import("./AiSection");

afterEach(() => {
  cleanup();
  save.mockClear();
});

/** The heading of the group a note sits directly under. */
function groupAbove(note: HTMLElement): string | null {
  return note.previousElementSibling?.querySelector("h2")?.textContent ?? null;
}

/** The nth training line on the page (a missing one fails the test with a clear message). */
function noteAt(index: number): HTMLElement {
  const note = screen.getAllByRole("note")[index];
  if (!note) throw new Error(`There is no training line number ${index + 1} on the page`);
  return note;
}

describe("AiSection's model-training notes", () => {
  it("show nothing while every feature stays on the Mac, even with a provider connected", () => {
    ai = {};
    render(<AiSection />);
    expect(screen.queryByRole("note")).toBeNull();
    cleanup();
    // Connected, but no feature uses it: it receives nothing, so no warning.
    ai = { connected: ["claude", "chatgpt"] };
    render(<AiSection />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("put a provider chosen for writing under Writing, and only there", () => {
    ai = { connected: ["claude"], writingProvider: "claude", readerSummary: "off" };
    render(<AiSection />);
    expect(screen.getAllByRole("note")).toHaveLength(1);
    expect(groupAbove(noteAt(0))).toBe("Writing");
    expect(noteAt(0).textContent).toBe(
      "Claude may use what it receives to train its models, depending on your account’s settings. We recommend turning that off in Claude’s privacy settings.",
    );
  });

  it("start with an information icon that is hidden from screen readers", () => {
    ai = { connected: ["claude"], writingProvider: "claude" };
    render(<AiSection />);
    const icon = noteAt(0).querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("class")).toContain("text-info");
  });

  it("put a provider chosen for summaries under Summaries, next to the choice, and only there", () => {
    ai = { connected: ["chatgpt"], listSummaries: "chatgpt", readerSummary: "off" };
    render(<AiSection />);
    expect(screen.getAllByRole("note")).toHaveLength(1);
    expect(groupAbove(noteAt(0))).toBe("Summaries");
    expect(noteAt(0).textContent).toMatch(/^ChatGPT may use what it receives/);
  });

  it("give each group its own providers when both use one", () => {
    ai = {
      connected: ["chatgpt", "claude"],
      listSummaries: "chatgpt",
      readerSummary: "button",
      readerProvider: "claude",
      writingProvider: "claude",
    };
    render(<AiSection />);
    expect(screen.getAllByRole("note")).toHaveLength(2);
    expect(groupAbove(noteAt(0))).toBe("Summaries");
    expect(noteAt(0).textContent).toContain("ChatGPT and Claude may use");
    expect(groupAbove(noteAt(1))).toBe("Writing");
    expect(noteAt(1).textContent).toMatch(/^Claude may use/);
  });
});

/** What the last save wrote for AI. */
function saved(): AiSettings {
  const call = save.mock.calls[0];
  if (!call) throw new Error("Nothing was saved");
  return (call[0] as { ai: AiSettings }).ai;
}

describe("AiSection's summary above a conversation", () => {
  const chooseReader = (value: string) =>
    fireEvent.change(screen.getByLabelText("Summarize with"), { target: { value } });

  it("starts as a button when Claude or ChatGPT is chosen for it", () => {
    for (const provider of ["claude", "chatgpt"] as const) {
      ai = { connected: ["claude", "chatgpt"], readerSummary: "auto", readerProvider: "apple" };
      render(<AiSection />);
      chooseReader(provider);
      expect(saved()).toMatchObject({ readerProvider: provider, readerSummary: "button" });
      cleanup();
      save.mockClear();
    }
  });

  it("stays automatic when Apple Intelligence is chosen", () => {
    ai = { connected: ["claude"], readerSummary: "auto", readerProvider: "claude" };
    render(<AiSection />);
    chooseReader("apple");
    expect(saved()).toMatchObject({ readerProvider: "apple", readerSummary: "auto" });
  });
});

describe("AiSection's writing styles", () => {
  it("sit in the Writing group", () => {
    ai = {};
    render(<AiSection />);
    const group = screen.getByTestId("writing-styles").closest("section");
    expect(group?.querySelector("h2")?.textContent).toBe("Writing");
  });
});

describe("AiSection's Keep saved summaries switch", () => {
  const keep = () => screen.getByRole("switch", { name: "Keep saved summaries" });

  it("is on by default and on when saved on", () => {
    for (const settings of [{}, { keepSummaries: true }] as AiSettings[]) {
      ai = settings;
      render(<AiSection />);
      expect(keep().getAttribute("aria-checked")).toBe("true");
      cleanup();
    }
  });

  it("is off when saved off, and flipping it saves the choice", () => {
    ai = { keepSummaries: false };
    render(<AiSection />);
    expect(keep().getAttribute("aria-checked")).toBe("false");
    fireEvent.click(keep());
    expect(saved()).toMatchObject({ keepSummaries: true });
    cleanup();
    save.mockClear();
    ai = {};
    render(<AiSection />);
    fireEvent.click(keep());
    expect(saved()).toMatchObject({ keepSummaries: false });
  });
});

describe("AiSection's Clear button", () => {
  it("stops translations before the cache is cleared, and forgets them after", async () => {
    ai = {};
    let finish!: (r: unknown) => void;
    aiSummariesClear.mockReturnValue(new Promise((done) => (finish = done)));
    translationSteps.length = 0;
    render(<AiSection />);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(translationSteps).toEqual(["stop"]);
    await act(async () => finish({ status: "ok", data: null }));
    expect(translationSteps).toEqual(["stop", "clear"]);
  });
});
