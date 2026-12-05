import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageId } from "../../../platform/tauri/bindings";

const aiTranslate = vi.fn();
const messageText = vi.fn();
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: {
    aiTranslate: (...a: unknown[]) => aiTranslate(...a),
    messageText: (...a: unknown[]) => messageText(...a),
    aiCancel: vi.fn(),
  },
  events: {},
}));

const { TranslationCard } = await import("./TranslationCard");
const { translateInMessage, translateMessage } = await import("./translations");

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
