import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type Listener = (e: { payload: { accountId: number; draftsOnly: boolean } }) => void;
const listeners: Partial<Record<string, Listener>> = {};
const listen = (name: string) => (cb: Listener) => {
  listeners[name] = cb;
  return Promise.resolve(() => {});
};
vi.mock("../../platform/tauri/ipc", () => ({ IS_TAURI: true, unwrap: (x: unknown) => x }));
vi.mock("../../platform/tauri/bindings", () => ({
  commands: {},
  events: {
    syncStatusEvent: { listen: listen("sync") },
    mailChangedEvent: { listen: listen("mail") },
    subscriptionsFillEvent: { listen: listen("subscriptionsFill") },
    accountsChangedEvent: { listen: listen("accounts") },
    identitiesChangedEvent: { listen: listen("identities") },
    importProgressEvent: { listen: listen("import") },
    settingsChangedEvent: { listen: listen("settings") },
  },
}));
vi.mock("../../platform/tauri/thisWindow", () => ({ windowLabel: () => "main" }));

const { keys, useMailEvents } = await import("./queries");

afterEach(cleanup);

function Listen() {
  useMailEvents();
  return null;
}

describe("useMailEvents", () => {
  it("keeps the import's status current, and reads the labels again once it ends", () => {
    const qc = new QueryClient();
    qc.setQueryData(["labels", { kind: "all" }], []);
    render(
      <QueryClientProvider client={qc}>
        <Listen />
      </QueryClientProvider>,
    );
    const send = listeners.import as unknown as (e: { payload: object }) => void;
    send({ payload: { id: 3, state: "running", done: 1 } });
    expect(qc.getQueryData(["importStatus"])).toMatchObject({ id: 3, done: 1 });
    expect(qc.getQueryState(["labels", { kind: "all" }])?.isInvalidated).toBe(false);
    send({ payload: { id: 3, state: "done", done: 2 } });
    expect(qc.getQueryData(["importStatus"])).toMatchObject({ state: "done" });
    expect(qc.getQueryState(["labels", { kind: "all" }])?.isInvalidated).toBe(true);
  });

  it("reads the settings again when another window changed them", () => {
    const qc = new QueryClient();
    qc.setQueryData(["appSettings"], {});
    qc.setQueryData(keys.notifyPeople, {});
    qc.setQueryData(keys.thread(7), {});
    qc.setQueryData(keys.nudgeCounts, {});
    render(
      <QueryClientProvider client={qc}>
        <Listen />
      </QueryClientProvider>,
    );
    const send = listeners.settings as unknown as (e: { payload: { window: string } }) => void;
    // Its own change, which it has shown already.
    send({ payload: { window: "main" } });
    expect(qc.getQueryState(["appSettings"])?.isInvalidated).toBe(false);
    send({ payload: { window: "conversation-4" } });
    expect(qc.getQueryState(["appSettings"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(keys.notifyPeople)?.isInvalidated).toBe(true);
    // Its nudge is worked out from the settings.
    expect(qc.getQueryState(keys.thread(7))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(keys.nudgeCounts)?.isInvalidated).toBe(true);
  });

  // Code review R9-02: when mail changed, the screen kept its own copy of a
  // conversation's AI summary and reply ideas, so it went on showing ones
  // that covered a deleted email, and reply ideas missed new mail.
  it("marks AI results out of date when mail changes", () => {
    const qc = new QueryClient();
    qc.setQueryData(["aiSummary", 7, 14, true], { text: "old" });
    qc.setQueryData(["aiReplyIdeas", 7, 3, false, "apple"], ["old idea"]);
    render(
      <QueryClientProvider client={qc}>
        <Listen />
      </QueryClientProvider>,
    );
    listeners.mail?.({ payload: { accountId: 1, draftsOnly: false } });
    expect(qc.getQueryState(["aiSummary", 7, 14, true])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["aiReplyIdeas", 7, 3, false, "apple"])?.isInvalidated).toBe(true);
  });

  // A reply saving as it's typed: asking the summary again made it blink
  // above the reply, which moved the reply under the person's cursor.
  // Both leave drafts out, so their answers can't have changed.
  it("leaves AI results alone when only drafts changed", () => {
    const qc = new QueryClient();
    qc.setQueryData(["aiSummary", 7, 14, true], { text: "old" });
    qc.setQueryData(["aiReplyIdeas", 7, 3, false, "apple"], ["old idea"]);
    qc.setQueryData(["thread", 7], { messages: [] });
    render(
      <QueryClientProvider client={qc}>
        <Listen />
      </QueryClientProvider>,
    );
    listeners.mail?.({ payload: { accountId: 1, draftsOnly: true } });
    expect(qc.getQueryState(["aiSummary", 7, 14, true])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(["aiReplyIdeas", 7, 3, false, "apple"])?.isInvalidated).toBe(false);
    // The conversation still refreshes: it shows the saved draft.
    expect(qc.getQueryState(["thread", 7])?.isInvalidated).toBe(true);
  });
});
