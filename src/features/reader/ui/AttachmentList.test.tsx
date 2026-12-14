import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../../../platform/tauri/bindings";

const attachmentPreview = vi.fn();
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: { attachmentPreview: (id: number) => attachmentPreview(id) },
  events: {},
}));
vi.mock("../../../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<unknown>) => p,
}));
vi.mock("../../../shared/lib/toast", () => ({ showToast: () => {} }));

const { AttachmentList, OPENING_DELAY_MS } = await import("./AttachmentList");

// Timers on a clock the test moves; TanStack Query's notifications run on it too.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  attachmentPreview.mockReset();
});

const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

/** A promise and the function that settles it. */
function held() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = () => r()));
  return { promise, resolve };
}

const file = (id: number, filename: string): Attachment => ({
  id,
  messageId: 1,
  filename,
  mimeType: "application/pdf",
  size: 2048,
});

function show() {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AttachmentList attachments={[file(1, "Itinerary.pdf"), file(2, "Invoice.pdf")]} />
    </QueryClientProvider>,
  );
}

const eye = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name: `Quick Look ${name}` });
/** Clicks, then lets TanStack Query report the request as pending (it does on a 0 ms timer). */
const click = (button: HTMLElement) => {
  fireEvent.click(button);
  advance(0);
};
const opening = (name: string) => eye(name).closest("li")!.textContent!.includes("Opening…");

describe("AttachmentList", () => {
  it("waits half a second before Opening…", () => {
    expect(OPENING_DELAY_MS).toBe(500);
  });

  it("doesn't flash Opening… for a file that opens at once", async () => {
    const answer = held();
    attachmentPreview.mockReturnValue(answer.promise);
    show();
    click(eye("Itinerary.pdf"));
    // On its way: the chip waits without saying so.
    advance(OPENING_DELAY_MS - 100);
    expect(eye("Itinerary.pdf").disabled).toBe(true);
    expect(opening("Itinerary.pdf")).toBe(false);
    // The answer comes before the delay is up.
    answer.resolve();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(eye("Itinerary.pdf").disabled).toBe(false);
    advance(OPENING_DELAY_MS * 2);
    expect(opening("Itinerary.pdf")).toBe(false);
  });

  it("says Opening… once a file has taken the delay, and not before", () => {
    attachmentPreview.mockReturnValue(held().promise);
    show();
    click(eye("Itinerary.pdf"));
    expect(eye("Itinerary.pdf").disabled).toBe(true);
    advance(OPENING_DELAY_MS - 1);
    expect(opening("Itinerary.pdf")).toBe(false);
    advance(1);
    expect(opening("Itinerary.pdf")).toBe(true);
  });

  it("gives a second chip its own wait while the first is still opening", () => {
    const first = held();
    attachmentPreview.mockReturnValueOnce(first.promise).mockReturnValueOnce(held().promise);
    show();
    click(eye("Itinerary.pdf"));
    advance(OPENING_DELAY_MS);
    expect(opening("Itinerary.pdf")).toBe(true);

    click(eye("Invoice.pdf"));
    // The first is still on its way: still waiting, still disabled.
    expect(opening("Itinerary.pdf")).toBe(true);
    expect(eye("Itinerary.pdf").disabled).toBe(true);
    // The second waits the whole delay of its own.
    expect(eye("Invoice.pdf").disabled).toBe(true);
    expect(opening("Invoice.pdf")).toBe(false);
    advance(OPENING_DELAY_MS - 1);
    expect(opening("Invoice.pdf")).toBe(false);
    advance(1);
    expect(opening("Invoice.pdf")).toBe(true);
  });
});
