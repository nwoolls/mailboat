import { describe, expect, it } from "vitest";
import type { Identity, MessageId } from "../../../platform/tauri/bindings";
import {
  close,
  EMPTY,
  expand,
  minimize,
  openCard,
  openCardEntry,
  openReply,
  popOut,
  poppedReplyIn,
  reopen,
  sendFailure,
  replyIn,
  setSaved,
  setSending,
  updateDraft,
  waitingDrafts,
} from "./composeState";
import { type Draft, newDraft } from "./draft";
import { IpcError } from "../../../platform/tauri/ipc";

const identities: Identity[] = [
  {
    accountId: 1,
    email: "me@x.example",
    name: null,
    isPrimary: true,
    isDefault: true,
    signature: null,
    smtp: false,
  },
];

function reply(threadId: number, kind: Draft["kind"] = "reply"): Draft {
  return {
    ...newDraft(identities, 1, "me@x.example"),
    kind,
    threadId,
    replyingTo: 100 + threadId,
    html: "<p></p><blockquote><p>quote</p></blockquote>",
  };
}

describe("compose state", () => {
  it("keeps one reply per conversation; an untouched one is replaced", () => {
    let s = openReply(EMPTY, reply(1));
    s = openReply(s, reply(2));
    s = openReply(s, reply(1, "replyAll"));
    expect(s.replies).toHaveLength(2);
    expect(replyIn(s, 1)?.draft.kind).toBe("replyAll");
  });

  it("never throws away a reply with writing in it", () => {
    let s = openReply(EMPTY, reply(1));
    const id = s.replies[0]!.draft.id;
    s = updateDraft(s, id, (d) => ({ ...d, edited: true }));
    s = openReply(s, reply(1, "forward"));
    expect(replyIn(s, 1)?.draft.kind).toBe("reply");
    expect(replyIn(s, 1)?.focusKey).toBe(1);
  });

  it("keeps a reopened saved reply, even unchanged, unless another saved one opens", () => {
    let s = openReply(EMPTY, { ...reply(1), resumedFrom: 7 as MessageId });
    s = openReply(s, reply(1));
    expect(replyIn(s, 1)?.draft.resumedFrom).toBe(7);
    expect(replyIn(s, 1)?.focusKey).toBe(1);
    s = openReply(s, { ...reply(1), resumedFrom: 8 as MessageId });
    expect(replyIn(s, 1)?.draft.resumedFrom).toBe(8);
  });

  it("a new message minimises the card with writing in it, and drops an untouched one", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    s = openCard(s, newDraft(identities, 1, "me@x.example"));
    expect(s.cards).toHaveLength(1);
    const first = s.cards[0]!.draft.id;
    s = updateDraft(s, first, (d) => ({ ...d, subject: "Hello" }));
    s = openCard(s, newDraft(identities, 1, "me@x.example"));
    expect(s.cards.map((c) => c.minimized)).toEqual([true, false]);
    expect(openCardEntry(s)?.draft.id).not.toBe(first);
  });

  it("expanding a tab swaps it with the open card, keeping tab order", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const a = s.cards[0]!.draft.id;
    s = updateDraft(s, a, (d) => ({ ...d, subject: "A" }));
    s = openCard(s, newDraft(identities, 1, "me@x.example"));
    const b = s.cards[1]!.draft.id;
    s = updateDraft(s, b, (d) => ({ ...d, subject: "B" }));
    s = expand(s, a);
    expect(s.cards.map((c) => [c.draft.id, c.minimized])).toEqual([
      [a, false],
      [b, true],
    ]);
    expect(openCardEntry(s)?.focusKey).toBe(1);
    s = minimize(s, a);
    expect(openCardEntry(s)).toBeUndefined();
  });

  it("editing clears a send error; closing removes the draft", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const id = s.cards[0]!.draft.id;
    s = setSending(s, id, false, "Network error");
    expect(s.cards[0]?.error).toBe("Network error");
    s = updateDraft(s, id, (d) => ({ ...d, subject: "x" }));
    expect(s.cards[0]?.error).toBeNull();
    expect(close(s, id).cards).toEqual([]);
  });

  it("undo send puts the draft back as it was, focused", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const sent = s.cards[0]!;
    s = close(s, sent.draft.id);
    s = reopen(s, sent);
    expect(openCardEntry(s)?.draft).toBe(sent.draft);
    expect(openCardEntry(s)?.focusKey).toBe(1);
    let r = openReply(EMPTY, reply(3));
    const answer = r.replies[0]!;
    r = reopen(close(r, answer.draft.id), answer, "Network error");
    expect(replyIn(r, 3)?.error).toBe("Network error");
  });

  it("puts a reply back beside another started there meanwhile", () => {
    let s = openReply(EMPTY, reply(3));
    const first = s.replies[0]!;
    s = openReply(close(s, first.draft.id), reply(3));
    const second = s.replies[0]!.draft.id;
    // Untouched, the second makes way.
    expect(replyIn(reopen(s, first), 3)?.draft.id).toBe(first.draft.id);
    s = updateDraft(s, second, (d) => ({ ...d, text: "Second", html: "Second", edited: true }));
    s = reopen(s, first, "Network error");
    expect(replyIn(s, 3)?.draft.text).toBe("Second");
    expect(openCardEntry(s)?.draft.id).toBe(first.draft.id);
    expect(openCardEntry(s)?.popped).toBe(true);
    expect(openCardEntry(s)?.error).toBe("Network error");
  });

  it("keeps the note that an email may have gone until it is sent", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const sent = s.cards[0]!;
    expect(sent.maybeSent).toBeNull();
    s = reopen(close(s, sent.draft.id), sent, null, "It may have gone.");
    const id = s.cards[0]!.draft.id;
    expect(s.cards[0]?.maybeSent).toBe("It may have gone.");
    expect(s.cards[0]?.error).toBeNull();
    // Editing clears an error, not this note.
    s = updateDraft(s, id, (d) => ({ ...d, subject: "x" }));
    expect(s.cards[0]?.maybeSent).toBe("It may have gone.");
    // A later failure of another kind keeps it too.
    const again = s.cards[0]!;
    s = reopen(close(s, id), again, "Network error");
    expect(s.cards[0]?.maybeSent).toBe("It may have gone.");
    expect(s.cards[0]?.error).toBe("Network error");
  });

  it("tells a send that may have gone from one that failed", () => {
    const maybe = sendFailure(new IpcError({ kind: "maybe_sent", message: "It may have gone." }));
    expect(maybe).toEqual({
      error: null,
      maybeSent: "It may have gone.",
      toast: "It may have been sent",
    });
    const failed = sendFailure(new IpcError({ kind: "network", message: "offline" }));
    expect(failed).toEqual({
      error: "offline",
      maybeSent: undefined,
      toast: "Couldn’t send: offline",
    });
    // A plain failure after one that may have gone keeps the note.
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const e = s.cards[0]!;
    s = reopen(close(s, e.draft.id), e, maybe.error, maybe.maybeSent);
    const again = s.cards[0]!;
    s = reopen(close(s, again.draft.id), again, failed.error, failed.maybeSent);
    expect(s.cards[0]).toMatchObject({ error: "offline", maybeSent: "It may have gone." });
  });

  it("records a save without counting it as an edit", () => {
    let s = openCard(EMPTY, newDraft(identities, 1, "me@x.example"));
    const id = s.cards[0]!.draft.id;
    s = setSending(s, id, false, "Network error");
    s = setSaved(s, id, "saved", 42);
    expect(s.cards[0]?.draft.savedId).toBe(42);
    expect(s.cards[0]?.save).toBe("saved");
    expect(s.cards[0]?.error).toBe("Network error");
    expect(s.cards[0]?.draft.edited).toBe(false);
  });

  it("pops a reply out into the card, and keeps it there", () => {
    let s = openReply(EMPTY, reply(1));
    const id = s.replies[0]!.draft.id;
    s = updateDraft(s, id, (d) => ({ ...d, edited: true }));
    s = popOut(s, id);
    expect(replyIn(s, 1)).toBeUndefined();
    expect(openCardEntry(s)?.draft.id).toBe(id);
    expect(poppedReplyIn(s, 1)?.focusKey).toBe(1);
    // Replying again brings the popped one back rather than starting over.
    s = minimize(s, id);
    s = openReply(s, reply(1, "forward"));
    expect(s.replies).toHaveLength(0);
    expect(openCardEntry(s)?.draft.kind).toBe("reply");
    // Undo send puts it back in the card, not the conversation.
    const entry = openCardEntry(s)!;
    s = reopen(close(s, id), entry);
    expect(openCardEntry(s)?.draft.id).toBe(id);
    expect(s.replies).toHaveLength(0);
  });
});

describe("waiting drafts", () => {
  const email = { id: 1, draft: false };
  const none = () => false;

  it("offers every draft in the conversation that isn't open or finished", () => {
    const messages = [email, { id: 2, draft: true }, { id: 3, draft: true }];
    expect(waitingDrafts(EMPTY, messages, none).map((m) => m.id)).toEqual([2, 3]);
  });

  it("leaves out the draft that's open, inline or popped out", () => {
    const messages = [email, { id: 2, draft: true }, { id: 3, draft: true }];
    const open = openReply(EMPTY, { ...reply(7), resumedFrom: 3 });
    expect(waitingDrafts(open, messages, none).map((m) => m.id)).toEqual([2]);
    const popped = popOut(open, open.replies[0]!.draft.id);
    expect(waitingDrafts(popped, messages, none).map((m) => m.id)).toEqual([2]);
  });

  it("leaves out a draft finished this session, whose copy can linger", () => {
    const messages = [email, { id: 2, draft: true }, { id: 3, draft: true }];
    expect(waitingDrafts(EMPTY, messages, (id) => id === 3).map((m) => m.id)).toEqual([2]);
  });

  it("offers nothing in a conversation that's only a draft", () => {
    expect(waitingDrafts(EMPTY, [{ id: 2, draft: true }], none)).toEqual([]);
  });
});
