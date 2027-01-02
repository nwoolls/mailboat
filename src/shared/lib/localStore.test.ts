import { describe, expect, it, vi } from "vitest";

const sent: [string, string][] = [];
/** Runs as the page asks for the settings changed before it opened. */
let whileAsking = () => {};
let fromOutside: (e: { payload: { window: string; key: string; value: string } }) => void;
vi.mock("../../platform/tauri/ipc", () => ({ IS_TAURI: true }));
vi.mock("../../platform/tauri/thisWindow", () => ({ windowLabel: () => "main" }));
vi.mock("../../platform/tauri/bindings", () => ({
  commands: {
    pageSettingShare: (key: string, value: string) => void sent.push([key, value]),
    pageSettingsShared: () => {
      whileAsking();
      return Promise.resolve({ "test.shared": "9", "test.unknown": "1" });
    },
  },
  events: {
    pageSettingEvent: {
      listen: (take: typeof fromOutside) => {
        fromOutside = take;
        return Promise.resolve(() => {});
      },
    },
  },
}));
const { localStore } = await import("./localStore");
const { followPageSettings } = await import("./pageSettings");

describe("localStore", () => {
  it("saves, and resets to what an empty store reads as", () => {
    const store = localStore("test.key", (raw) => (raw ? (JSON.parse(raw) as number) : 7));
    store.set(3);
    expect(store.get()).toBe(3);
    expect(localStorage.getItem("test.key")).toBe("3");
    store.reset();
    expect(store.get()).toBe(7);
  });

  it("tells the other windows about a shared setting only", () => {
    const parse = (raw: string | null) => (raw ? (JSON.parse(raw) as number) : 7);
    localStore("test.own", parse).set(1);
    expect(sent).toEqual([]);
    localStore("test.shared", parse, { shared: true }).set(2);
    expect(sent).toEqual([["test.shared", "2"]]);
  });

  it("takes on a shared setting from another window, and from before this one opened", async () => {
    const parse = (raw: string | null) => (raw ? (JSON.parse(raw) as number) : 7);
    const store = localStore("test.shared", parse, { shared: true });
    await followPageSettings(false);
    sent.length = 0;
    const event = (window: string, value: string) =>
      fromOutside({ payload: { window, key: "test.shared", value } });
    event("conversation-4", "5");
    expect(store.get()).toBe(5);
    expect(localStorage.getItem("test.shared")).toBe("5");
    // Its own change, come back: an older one mustn't undo a newer.
    event("main", "3");
    expect(store.get()).toBe(5);
    await followPageSettings(true);
    expect(store.get()).toBe(9);
    // Taken on, not sent round again.
    expect(sent).toEqual([]);
  });

  it("keeps a change made while this window was still asking", async () => {
    const parse = (raw: string | null) => (raw ? (JSON.parse(raw) as number) : 7);
    const store = localStore("test.shared", parse, { shared: true });
    whileAsking = () =>
      fromOutside({ payload: { window: "conversation-4", key: "test.shared", value: "4" } });
    await followPageSettings(true);
    expect(store.get()).toBe(4);
  });
});
