import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Attachment } from "../../../platform/tauri/bindings";

const attachmentPreview = vi.fn();
const attachmentSave = vi.fn();
const attachmentReveal = vi.fn();
const showToast = vi.fn();
vi.mock("../../../platform/tauri/bindings", () => ({
  commands: {
    attachmentPreview: (id: number) => attachmentPreview(id),
    attachmentSave: (id: number) => attachmentSave(id),
    attachmentReveal: (id: number) => attachmentReveal(id),
  },
  events: {},
}));
vi.mock("../../../platform/tauri/ipc", () => ({
  IS_TAURI: true,
  unwrap: async (p: Promise<unknown>) => p,
}));
vi.mock("../../../shared/lib/toast", () => ({ showToast: (toast: unknown) => showToast(toast) }));

const { AttachmentList, OPENING_DELAY_MS } = await import("./AttachmentList");

// Timers on a clock the test moves; TanStack Query's notifications run on it too.
beforeEach(() => {
  client = new QueryClient();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const mock of [attachmentPreview, attachmentSave, attachmentReveal, showToast])
    mock.mockReset();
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

let client: QueryClient;
function show(files = [file(1, "Itinerary.pdf"), file(2, "Invoice.pdf")]) {
  return render(
    <QueryClientProvider client={client}>
      <AttachmentList attachments={files} />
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

describe("Save all", () => {
  const saveAll = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save all" });
  const settle = () => act(() => vi.advanceTimersByTimeAsync(10));

  it("shows only with two files or more", () => {
    show([file(1, "Itinerary.pdf")]);
    expect(screen.queryByRole("button", { name: "Save all" })).toBeNull();
    cleanup();
    show();
    expect(saveAll()).toBeTruthy();
  });

  it("saves one file after another, then says so once", async () => {
    let finishFirst!: (name: string) => void;
    attachmentSave
      .mockReturnValueOnce(new Promise<string>((r) => (finishFirst = r)))
      .mockResolvedValueOnce("Invoice.pdf");
    attachmentReveal.mockResolvedValue(null);
    show();
    click(saveAll());
    await settle();
    expect(attachmentSave.mock.calls).toEqual([[1]]);
    expect(saveAll().disabled).toBe(true);
    // Slow enough to say so, on the same delay as a chip.
    advance(OPENING_DELAY_MS);
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();

    finishFirst("Itinerary.pdf");
    await settle();
    expect(attachmentSave.mock.calls).toEqual([[1], [2]]);
    expect(showToast).toHaveBeenCalledTimes(1);
    const toast = showToast.mock.calls[0]![0];
    expect(toast).toMatchObject({ message: "Saved 2 files to Downloads", tone: undefined });
    toast.action.run();
    expect(attachmentReveal).toHaveBeenCalledWith(2);
    expect(saveAll().disabled).toBe(false);
  });

  it("still waits when the conversation is left and opened again", async () => {
    let finishFirst!: (name: string) => void;
    attachmentSave
      .mockReturnValueOnce(new Promise<string>((r) => (finishFirst = r)))
      .mockResolvedValueOnce("Invoice.pdf");
    const left = show();
    click(saveAll());
    await settle();
    left.unmount();
    show();
    expect(saveAll().disabled).toBe(true);

    finishFirst("Itinerary.pdf");
    await settle();
    expect(attachmentSave.mock.calls).toEqual([[1], [2]]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(saveAll().disabled).toBe(false);
  });

  it("goes on after a file that fails, and names it", async () => {
    attachmentSave
      .mockRejectedValueOnce(new Error("no connection"))
      .mockResolvedValueOnce("Invoice.pdf");
    show();
    click(saveAll());
    await settle();
    expect(attachmentSave.mock.calls).toEqual([[1], [2]]);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0]![0]).toMatchObject({
      tone: "error",
      message: "Saved 1 of 2 files. Couldn’t save “Itinerary.pdf”: no connection",
    });
  });

  it("offers nothing to show when every file failed", async () => {
    attachmentSave.mockRejectedValue(new Error("no connection"));
    show();
    click(saveAll());
    await settle();
    expect(showToast.mock.calls[0]![0]).toMatchObject({
      message: "Saved 0 of 2 files. Couldn’t save “Itinerary.pdf”, “Invoice.pdf”: no connection",
      action: undefined,
    });
  });
});
