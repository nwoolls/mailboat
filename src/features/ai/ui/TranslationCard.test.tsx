import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageId } from "../../../platform/tauri/bindings";

const aiTranslate = vi.fn();
const messageText = vi.fn();
// The cache's saved translations, by email: what's saved is read back.
const saved = new Map<number, unknown>();
const aiTranslation = vi.fn((id: number) =>
  Promise.resolve({ status: "ok", data: saved.get(id) ?? null }),
);
const aiTranslationSave = vi.fn((id: number, t: unknown) => {
  saved.set(id, t);
  return Promise.resolve({ status: "ok", data: null });
});
const aiTranslationForget = vi.fn((id: number) => {
  saved.delete(id);
  return Promise.resolve({ status: "ok", data: null });
});
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: {
    aiTranslate: (...a: unknown[]) => aiTranslate(...a),
    messageText: (...a: unknown[]) => messageText(...a),
    aiTranslation: (id: number) => aiTranslation(id),
    aiTranslationSave: (id: number, t: unknown) => aiTranslationSave(id, t),
    aiTranslationForget: (id: number) => aiTranslationForget(id),
    aiCancel: vi.fn(),
  },
  events: {},
}));
vi.mock("../../../platform/tauri/ipc", async (real) => ({
  ...(await real<object>()),
  IS_TAURI: true,
}));

const { TranslationCard } = await import("./TranslationCard");
const {
  clearTranslations,
  closeTranslation,
  stopTranslations,
  translateInMessage,
  translateMessage,
} = await import("./translations");

const render = (ui: ReactElement) =>
  rtlRender(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>,
  );

afterEach(cleanup);

describe("TranslationCard", () => {
  it("shows the translation under the email, into the Mac's language, until closed", async () => {
    aiTranslate.mockResolvedValue({
      status: "ok",
      data: { text: "See you on Friday", html: "", source: "fr", by: "Apple Translation" },
    });
    const id = 5 as MessageId;
    render(<TranslationCard messageId={id} />);
    expect(screen.queryByLabelText("Translation")).toBeNull();

    await act(() => translateInMessage(id, "À vendredi"));
    expect(screen.getByText("See you on Friday")).toBeTruthy();
    expect(screen.getByText(/from French by Apple Translation/)).toBeTruthy();
    const [text, target] = aiTranslate.mock.calls[0]!;
    expect([text, target]).toEqual(["À vendredi", navigator.language]);

    fireEvent.click(screen.getByLabelText("Close translation"));
    expect(screen.queryByLabelText("Translation")).toBeNull();
  });

  it("says why it couldn't", async () => {
    aiTranslate.mockResolvedValue({
      status: "error",
      error: { kind: "ai", message: "Download it in System Settings" },
    });
    const id = 6 as MessageId;
    render(<TranslationCard messageId={id} />);
    await act(() => translateInMessage(id, "Hallo"));
    expect(screen.getByText(/Couldn’t translate: Download it/)).toBeTruthy();
  });

  it("translates a whole email from its text, as a reply would quote it", async () => {
    messageText.mockResolvedValue({ status: "ok", data: "Bis Freitag.\n\nMaya" });
    aiTranslate.mockResolvedValue({
      status: "ok",
      data: { text: "Until Friday.\n\nMaya", html: "", source: "de", by: "Claude" },
    });
    const id = 7 as MessageId;
    render(<TranslationCard messageId={id} />);
    await act(() => translateMessage(id));
    expect(messageText).toHaveBeenCalledWith(id);
    expect(aiTranslate.mock.calls.at(-1)![0]).toBe("Bis Freitag.\n\nMaya");
    expect(screen.getByText(/from German by Claude/)).toBeTruthy();
  });

  it("says so when the email's text can't be read", async () => {
    messageText.mockResolvedValue({
      status: "error",
      error: { kind: "network", message: "Offline" },
    });
    const calls = aiTranslate.mock.calls.length;
    const id = 8 as MessageId;
    render(<TranslationCard messageId={id} />);
    await act(() => translateMessage(id));
    expect(screen.getByText(/Couldn’t translate: Offline/)).toBeTruthy();
    expect(aiTranslate.mock.calls.length).toBe(calls);
  });

  it("says an email with no text has nothing to translate, without asking", async () => {
    messageText.mockResolvedValue({ status: "ok", data: " \n " });
    const calls = aiTranslate.mock.calls.length;
    const id = 9 as MessageId;
    render(<TranslationCard messageId={id} />);
    await act(() => translateMessage(id));
    expect(screen.getByText(/This email has no text to translate/)).toBeTruthy();
    expect(aiTranslate.mock.calls.length).toBe(calls);
  });
});

describe("TranslationCard's saved translation", () => {
  const done = { text: "See you on Friday", source: "fr", by: "Apple Translation" };

  it("saves a finished translation, which shows when the email opens after a restart", async () => {
    aiTranslate.mockResolvedValue({ status: "ok", data: { ...done, html: "" } });
    const id = 20 as MessageId;
    await act(() => translateInMessage(id, "À vendredi"));
    expect(aiTranslationSave).toHaveBeenLastCalledWith(id, done);

    // Another email, saved before this run, never asked for in it.
    const other = 21 as MessageId;
    saved.set(other, done);
    render(<TranslationCard messageId={other} />);
    expect(await screen.findByText("See you on Friday")).toBeTruthy();
    expect(screen.getByText(/from French by Apple Translation/)).toBeTruthy();
  });

  it("saves nothing for a translation that failed", async () => {
    aiTranslate.mockResolvedValue({ status: "error", error: { kind: "ai", message: "No" } });
    const calls = aiTranslationSave.mock.calls.length;
    await act(() => translateInMessage(22 as MessageId, "Hallo"));
    expect(aiTranslationSave.mock.calls.length).toBe(calls);
  });

  it("saves nothing that finishes after it was stopped (Settings → AI → Clear)", async () => {
    let finish!: (answer: unknown) => void;
    aiTranslate.mockReturnValue(new Promise((answer) => (finish = answer)));
    const calls = aiTranslationSave.mock.calls.length;
    const asked = translateInMessage(26 as MessageId, "À vendredi");
    await act(() => Promise.resolve());
    stopTranslations();
    finish({ status: "ok", data: { ...done, html: "" } });
    await act(() => asked);
    expect(aiTranslationSave.mock.calls.length).toBe(calls);
  });

  it("forgets the saved one when its card is closed", async () => {
    const id = 23 as MessageId;
    saved.set(id, done);
    render(<TranslationCard messageId={id} />);
    await screen.findByText("See you on Friday");
    fireEvent.click(screen.getByLabelText("Close translation"));
    expect(screen.queryByLabelText("Translation")).toBeNull();
    expect(aiTranslationForget).toHaveBeenLastCalledWith(id);
    expect(saved.has(id)).toBe(false);
  });

  it("stays closed in this run even if the saved one is read later", async () => {
    const id = 24 as MessageId;
    saved.set(id, done);
    act(() => closeTranslation(id));
    saved.set(id, done);
    render(<TranslationCard messageId={id} />);
    await act(() => Promise.resolve());
    expect(screen.queryByLabelText("Translation")).toBeNull();
    expect(aiTranslation).not.toHaveBeenCalledWith(id);
  });

  it("goes when the saved ones are cleared in Settings", async () => {
    const id = 25 as MessageId;
    saved.set(id, done);
    render(<TranslationCard messageId={id} />);
    await screen.findByText("See you on Friday");
    // Settings → AI → Clear deleted them in the cache.
    saved.clear();
    act(() => clearTranslations());
    await act(() => Promise.resolve());
    expect(screen.queryByLabelText("Translation")).toBeNull();
  });
});
