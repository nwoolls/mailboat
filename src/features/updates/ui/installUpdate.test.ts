import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { newDraft, type Draft } from "../../compose/model/draft";
import { restoreKeptDrafts, updateDraft } from "../../compose/ui/useCompose";
import { checkForUpdates, installUpdate, useUpdateState } from "./updateStore";

const calls = vi.hoisted(() => ({
  updateCheck: vi.fn(),
  updateDownload: vi.fn(),
  updateInstall: vi.fn(),
  draftSave: vi.fn(),
  keptDraftsList: vi.fn(),
  keptDraftDelete: vi.fn(),
}));
vi.mock("../../../platform/tauri/bindings", async (original) => ({
  ...(await original<object>()),
  commands: calls,
}));

const ok = <T>(data: T) => Promise.resolve({ status: "ok", data });
const offline = { status: "error", error: { kind: "network", message: "offline" } };

/** What happened, in order: each save by its subject, the download and the install. */
const order: string[] = [];
let saves = () => ok(10) as Promise<unknown>;
let downloaded = () => {};
let message = 0;

beforeEach(async () => {
  order.length = 0;
  saves = () => ok(10);
  calls.updateCheck.mockImplementation(() => ok({ version: "0.9.0" }));
  calls.draftSave.mockImplementation((_id: unknown, m: { subject: string }) => {
    order.push(`save ${m.subject}`);
    return saves();
  });
  calls.updateDownload.mockImplementation(() => {
    order.push("download");
    return new Promise((done) => (downloaded = () => done({ status: "ok", data: null })));
  });
  calls.updateInstall.mockImplementation(() => {
    order.push("install");
    // The app restarts, so it never answers.
    return new Promise(() => {});
  });
  calls.keptDraftDelete.mockImplementation(() => ok(null));
  if (message === 0) {
    // One message being written, for the whole file.
    const draft: Draft = { ...newDraft([], 1, "me@x.example"), subject: "First", edited: true };
    calls.keptDraftsList.mockImplementation(() =>
      ok([
        {
          id: 1,
          draft: JSON.stringify({ draft, minimized: true }),
          refs: { saved: null, resumedFrom: null, replyingTo: null, parts: [] },
        },
      ]),
    );
    await restoreKeptDrafts();
    message = newDraft([], 1, "me@x.example").id - 1;
    order.length = 0;
  }
  await checkForUpdates();
});

const write = (subject: string) => updateDraft(message, (d) => ({ ...d, subject }));

it("a message that can't be saved after the download stops the install", async () => {
  write("Before");
  const installing = installUpdate();
  await vi.waitFor(() => expect(order).toContain("download"));
  write("While downloading");
  saves = () => Promise.resolve(offline);
  downloaded();
  await installing;
  expect(order).toEqual(["save Before", "download", "save While downloading"]);
  const { result } = renderHook(() => useUpdateState());
  expect(result.current).toMatchObject({
    kind: "available",
    version: "0.9.0",
    error: expect.stringContaining("Couldn’t save a message") as string,
  });
});

it("what's written during the download is saved before the install", async () => {
  write("Before");
  void installUpdate();
  await vi.waitFor(() => expect(order).toContain("download"));
  write("While downloading");
  downloaded();
  await vi.waitFor(() => expect(order).toContain("install"));
  expect(order).toEqual(["save Before", "download", "save While downloading", "install"]);
});
