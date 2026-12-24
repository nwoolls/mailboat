import { describe, expect, it } from "vitest";
import { EMPTY, openCard, openCardEntry, restoreKept } from "./composeState";
import { type Draft, newDraft } from "./draft";
import { readKept, writeKept } from "./keptDraft";

const draft = (change: Partial<Draft> = {}): Draft => ({
  ...newDraft([], 1, "me@x.example"),
  subject: "Cabin weekend",
  edited: true,
  ...change,
});

describe("a message kept on this computer", () => {
  it("comes back as it was, under an ID of its own", () => {
    const was = draft({ kind: "reply", threadId: 7, html: "<p>Friday works</p>" });
    const read = readKept(writeKept({ draft: was, minimized: true }));
    expect(read).toEqual({ draft: { ...was, id: read?.draft.id }, minimized: true });
    expect(read?.draft.id).not.toBe(was.id);
  });

  it("fills in what the version that wrote it didn't have", () => {
    const { attachments: _a, cc: _c, ...older } = draft();
    const read = readKept(JSON.stringify({ draft: older }));
    expect(read?.draft).toMatchObject({ subject: "Cabin weekend", attachments: [], cc: [] });
    expect(read?.minimized).toBe(false);
  });

  it("is left alone when it can't be read", () => {
    for (const json of ["", "null", "{}", '{"draft":{"kind":"poem","accountId":1}}'])
      expect(readKept(json)).toBeNull();
  });

  it("opens as a card, a reply too, with one card open", () => {
    const kept = [
      { draft: draft(), minimized: false },
      { draft: draft({ kind: "reply", threadId: 7 }), minimized: false },
      { draft: draft(), minimized: true },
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
