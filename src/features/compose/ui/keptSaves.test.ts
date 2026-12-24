import { beforeEach, expect, it, vi } from "vitest";
import { type Draft, newDraft } from "../model/draft";

const calls = vi.hoisted(() => ({
  draftSave: vi.fn(),
  keptDraftSave: vi.fn(),
  keptDraftDelete: vi.fn(),
  keptDraftsList: vi.fn(),
}));
vi.mock("../../../platform/tauri/bindings", async (original) => ({
  ...(await original<object>()),
  commands: calls,
}));

const ok = <T>(data: T) => Promise.resolve({ status: "ok", data });
const refused = {
  status: "error",
  error: { kind: "client_retired", message: "An update is required." },
};
const NOTHING = { saved: null, resumedFrom: null, replyingTo: null, thread: null, parts: [] };

const row = (id: number, account: number) => {
  const draft: Draft = {
    ...newDraft([], account, `me${account}@x.example`),
    subject: `From account ${account}`,
    edited: true,
  };
  return { id, draft: JSON.stringify({ draft, minimized: true }), refs: NOTHING };
};

beforeEach(() => {
  vi.resetModules();
  for (const call of Object.values(calls)) call.mockReset();
  calls.keptDraftDelete.mockImplementation(() => ok(null));
});

it("one account's save doesn't undo what another's refusal needs", async () => {
  const { restoreKeptDrafts, saveOpenDrafts } = await import("./useCompose");
  calls.keptDraftsList.mockImplementation(() => ok([row(1, 1), row(2, 2)]));
  // Account 1 is refused, and while its message is being kept, account 2,
  // whose access hasn't run out yet, saves to Gmail.
  // So it goes at every save.
  const waiting: (() => void)[] = [];
  calls.draftSave.mockImplementation((_id: unknown, message: { accountId: number }) =>
    message.accountId === 1
      ? Promise.resolve(refused)
      : new Promise((done) => waiting.push(() => done({ status: "ok", data: 20 }))),
  );
  calls.keptDraftSave.mockImplementation(async (id: number) => {
    for (const save of waiting.splice(0)) save();
    // Everything that follows from it runs first.
    await new Promise((done) => setTimeout(done));
    return ok(id);
  });
  await restoreKeptDrafts();
  // Both are safe, so the update can be installed.
  await expect(saveOpenDrafts()).resolves.toBe(true);
  expect(calls.keptDraftDelete).not.toHaveBeenCalledWith(1);
});

it("a kept copy that couldn't be deleted goes with the next save", async () => {
  const { restoreKeptDrafts, saveOpenDrafts } = await import("./useCompose");
  calls.keptDraftsList.mockImplementation(() => ok([row(1, 1)]));
  calls.draftSave.mockImplementation(() => ok(10));
  calls.keptDraftDelete.mockImplementationOnce(() =>
    Promise.resolve({ status: "error", error: { kind: "db", message: "busy" } }),
  );
  await restoreKeptDrafts();
  await expect(saveOpenDrafts()).resolves.toBe(true);
  expect(calls.keptDraftDelete.mock.calls).toEqual([[1], [1]]);
});
