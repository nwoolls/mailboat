import { describe, expect, it } from "vitest";
import { EMPTY, openCard, openCardEntry, restoreKept } from "./composeState";
import type { DraftRefs } from "../../../platform/tauri/bindings";
import { type Draft, newDraft, toOutgoing } from "./draft";
import { lostFiles, readKept, writeKept } from "./keptDraft";

const draft = (change: Partial<Draft> = {}): Draft => ({
  ...newDraft([], 1, "me@x.example"),
  subject: "Cabin weekend",
  edited: true,
  ...change,
});

const NOTHING: DraftRefs = {
  saved: null,
  resumedFrom: null,
  replyingTo: null,
  parts: [],
};

describe("a message kept on this computer", () => {
  it("comes back as it was, under an ID of its own", () => {
    const was = draft({ kind: "reply", threadId: 7, html: "<p>Friday works</p>" });
    const kept = { draft: was, minimized: true, maybeSent: "It may have gone." };
    const read = readKept(writeKept(kept), NOTHING);
    expect(read).toEqual({ ...kept, draft: { ...was, id: read?.draft.id } });
    expect(read?.draft.id).not.toBe(was.id);
  });

  it("fills in what the version that wrote it didn't have", () => {
    const { attachments: _a, cc: _c, ...older } = draft();
    const read = readKept(JSON.stringify({ draft: older }), NOTHING);
    expect(read?.draft).toMatchObject({ subject: "Cabin weekend", attachments: [], cc: [] });
    expect(read?.minimized).toBe(false);
  });

  it("starts a field empty that isn't what this version has there", () => {
    const read = readKept(JSON.stringify({ draft: { ...draft(), html: { doc: [] } } }), NOTHING);
    expect(read?.draft).toMatchObject({ subject: "Cabin weekend", html: "" });
    expect(() => toOutgoing(read!.draft)).not.toThrow();
  });

  it("keeps who sent an email you were Bcc'd on, unless it can't be read", () => {
    const read = (bccdBy: unknown) =>
      readKept(JSON.stringify({ draft: { ...draft({ kind: "replyAll" }), bccdBy } }), NOTHING)!
        .draft.bccdBy;
    const maya = [{ name: "Maya Chen", email: "maya@x.example" }];
    expect(read(maya)).toEqual(maya);
    const badName = [{ name: 5, email: "maya@x.example" }];
    const badEmail = [{ name: null, email: "" }];
    for (const bad of ["maya@x.example", [], [null], [{ name: "Maya" }], badName, badEmail, null])
      expect(read(bad)).toBeUndefined();
  });

  it("keeps what's still there, and leaves out what's gone", () => {
    const file = (id: number) => ({
      id,
      messageId: 3,
      filename: `${id}.pdf`,
      mimeType: "application/pdf",
      size: 1,
    });
    const json = writeKept({
      draft: draft({
        kind: "forward",
        savedId: 5,
        replyingTo: 3,
        threadId: 7,
        forwarded: [file(1), file(2)],
        inlineImages: [8, 9],
      }),
      minimized: false,
      maybeSent: null,
    });
    const read = readKept(json, { ...NOTHING, saved: 5, parts: [2, 9] })!;
    expect(read.draft).toMatchObject({ savedId: 5, replyingTo: null, inlineImages: [9] });
    expect(read.draft.forwarded.map((f) => f.id)).toEqual([2]);
    expect(lostFiles(json, read)).toBe("A file from the original is gone, so it isn’t attached.");
  });

  it("is left alone when it can't be read", () => {
    for (const json of ["", "null", "{}", '{"draft":{"kind":"poem","accountId":1}}'])
      expect(readKept(json, NOTHING)).toBeNull();
  });

  it("opens as a card, a reply too, with one card open", () => {
    const kept = [
      { draft: draft(), minimized: false, maybeSent: null },
      { draft: draft({ kind: "reply", threadId: 7 }), minimized: false, maybeSent: null },
      { draft: draft(), minimized: true, maybeSent: null },
    ];
    const s = restoreKept(EMPTY, kept);
    expect(s.cards.map((c) => c.minimized)).toEqual([true, false, true]);
    expect(openCardEntry(s)?.popped).toBe(true);
    // Something being written already stays open.
    const writing = openCard(EMPTY, draft());
    const both = restoreKept(writing, kept);
    expect(openCardEntry(both)?.draft.id).toBe(writing.cards[0]!.draft.id);
    expect(both.cards).toHaveLength(4);
  });
});
