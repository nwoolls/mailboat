import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpenedDraft } from "../../../platform/tauri/bindings";

const calls = vi.hoisted(() => ({
  draftOpen: vi.fn(),
  draftSave: vi.fn(),
  draftDelete: vi.fn(),
  draftDiscard: vi.fn(),
  identitiesList: vi.fn(),
  messageSend: vi.fn(),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/bindings", async (original) => ({
  ...(await original<object>()),
  commands: calls,
}));
vi.mock("../../../shared/lib/toast", async (original) => ({
  ...(await original<object>()),
  showToast: toast,
}));

const ok = <T>(data: T) => Promise.resolve({ status: "ok", data });
const opened: OpenedDraft = {
  draft: 7,
  message: 70,
  accountId: 1,
  threadId: 700,
  from: { name: null, email: "me@x.example" },
  to: [],
  cc: [],
  bcc: [],
  subject: "Plan",
  html: "<p>Hi</p>",
  text: "Hi",
  replyingTo: null,
  inReplyTo: null,
  files: [],
  maybeSent: null,
};

beforeEach(() => {
  vi.resetModules();
  toast.mockReset();
  for (const call of Object.values(calls)) call.mockReset();
  calls.draftOpen.mockImplementation(() => ok(opened));
  calls.draftDiscard.mockImplementation(() => ok(null));
  calls.identitiesList.mockImplementation(() => ok([]));
});

/** The last draft made. IDs are given in order, so the next has one more. */
async function lastId() {
  const { newDraft } = await import("../model/draft");
  return newDraft([], 1, "me@x.example").id - 1;
}

it("a draft opened twice at once opens one message", async () => {
  const { resumeDraft, updateDraft, saveOpenDrafts } = await import("./useCompose");
  calls.draftSave.mockImplementation(() => ok(7));
  // The second is still opening while the first is written in.
  let answer = () => {};
  calls.identitiesList.mockImplementationOnce(() => ok([]));
  calls.identitiesList.mockImplementationOnce(
    () => new Promise((done) => (answer = () => done({ status: "ok", data: [] }))),
  );
  const first = resumeDraft(70);
  const second = resumeDraft(70);
  await first;
  updateDraft(await lastId(), (d) => ({ ...d, subject: "Written" }));
  answer();
  await second;
  const last = await lastId();
  for (let id = 0; id <= last; id++) updateDraft(id, (d) => ({ ...d, subject: "Changed" }));
  await expect(saveOpenDrafts()).resolves.toBe(true);
  expect(calls.draftSave).toHaveBeenCalledOnce();
});

it("a draft discarded during a save says so if the saved copy can't be deleted", async () => {
  const { resumeDraft, updateDraft, closeDraft, saveOpenDrafts } = await import("./useCompose");
  let answer = () => {};
  calls.draftSave.mockImplementation(
    () => new Promise((done) => (answer = () => done({ status: "ok", data: 8 }))),
  );
  calls.draftDelete.mockImplementation((draft: number) =>
    draft === 7
      ? ok(null)
      : Promise.resolve({ status: "error", error: { kind: "network", message: "No connection" } }),
  );
  await resumeDraft(70);
  const id = await lastId();
  updateDraft(id, (d) => ({ ...d, subject: "Changed" }));
  const saving = saveOpenDrafts();
  await vi.waitFor(() => expect(calls.draftSave).toHaveBeenCalled());
  closeDraft(id);
  answer();
  await saving;
  expect(calls.draftDelete.mock.calls).toEqual([[7], [8]]);
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    tone: "error",
    message: "Couldn’t delete the draft from Gmail: No connection",
  });
});

/** A message written, saved as draft 7 and being sent, in Undo's wait. */
async function sending() {
  const { renderHook } = await import("@testing-library/react");
  const { createElement } = await import("react");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const compose = await import("./useCompose");
  const { result } = renderHook(() => compose.useComposeActions([]), {
    wrapper: ({ children }) =>
      createElement(QueryClientProvider, { client: new QueryClient() }, children),
  });
  const state = renderHook(() => compose.useComposeState()).result;
  calls.draftSave.mockImplementation(() => ok(7));
  const { act } = await import("@testing-library/react");
  await act(() => result.current.startNew(1));
  const id = await lastId();
  act(() => compose.updateDraft(id, (d) => ({ ...d, subject: "Written" })));
  await act(() => compose.saveOpenDrafts());
  vi.useFakeTimers();
  act(() => result.current.send(state.current.cards[0]!.draft));
  return {
    ...compose,
    act,
    open: () => state.current.cards.length,
    card: () => state.current.cards[0],
  };
}

afterEach(() => {
  vi.useRealTimers();
});

// Independent review: opened from its conversation during Undo's wait, the
// same message could be sent twice.
it("a message being sent can't be opened from its saved draft", async () => {
  const { resumeDraft, act, open } = await sending();
  await act(async () => expect(await resumeDraft(70)).toBe("gone"));
  expect(open()).toBe(0);
  // Undone, it's open again, and its saved draft opens that one.
  const undo = toast.mock.lastCall![0].action.run as () => void;
  act(undo);
  await act(async () => expect(await resumeDraft(70)).toBe("opened"));
  expect(open()).toBe(1);
});

it("a saved draft that finishes opening after it was sent stays closed", async () => {
  const { resumeDraft, act, open } = await sending();
  calls.messageSend.mockImplementation(() => ok(null));
  let answer = () => {};
  calls.draftOpen.mockImplementationOnce(
    () => new Promise((done) => (answer = () => done({ status: "ok", data: opened }))),
  );
  const opening = resumeDraft(70);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(calls.messageSend).toHaveBeenCalledOnce();
  answer();
  await act(async () => expect(await opening).toBe("gone"));
  expect(open()).toBe(0);
  // A later draft can get the same ID, and opens.
  await act(async () => expect(await resumeDraft(71)).toBe("opened"));
  expect(open()).toBe(1);
});

it("a message that may have been sent still says so, closed and opened again", async () => {
  const { resumeDraft, closeKeepingDraft, updateDraft, saveOpenDrafts, act, open, card } =
    await sending();
  const note = "It may have gone.";
  calls.messageSend.mockImplementation(() =>
    Promise.resolve({ status: "error", error: { kind: "maybe_sent", message: note } }),
  );
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(card()?.maybeSent).toBe(note);
  // Closed, it's saved with the note, and Rust gives that back.
  await act(async () => {
    closeKeepingDraft(card()!.draft.id);
    await saveOpenDrafts();
  });
  expect(open()).toBe(0);
  expect(calls.draftSave.mock.lastCall![2]).toBe(note);
  calls.draftOpen.mockImplementation(() => ok({ ...opened, message: 72, maybeSent: note }));
  await act(async () => expect(await resumeDraft(72)).toBe("opened"));
  expect(card()?.maybeSent).toBe(note);
  act(() => updateDraft(card()!.draft.id, (d) => ({ ...d, subject: "Changed" })));
  await act(() => saveOpenDrafts());
  expect(calls.draftSave.mock.lastCall![2]).toBe(note);
});
