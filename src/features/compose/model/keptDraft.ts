import type { DraftRefs, FoundRefs } from "../../../platform/tauri/bindings";
import { type Draft, withNewId } from "./draft";

/**
 * A message kept on this computer while it can't be saved to Gmail, until
 * the app is updated (`mail_core::compose::kept`). It's written by one
 * version and read by the next, so what's read is checked and what's
 * missing filled in.
 */
export type KeptDraft = {
  draft: Draft;
  minimized: boolean;
  /** It may already have been sent (`ComposeEntry.maybeSent`). */
  maybeSent: string | null;
};

/**
 * What the message refers to in the cache. Those rows can go before it's
 * read back and their IDs be given to others, so Rust notes what they are
 * in Gmail and finds them again (`withRefs`).
 */
export function draftRefs(draft: Draft): DraftRefs {
  return {
    saved: draft.savedId,
    resumedFrom: draft.resumedFrom,
    replyingTo: draft.replyingTo,
    parts: [...draft.forwarded.map((a) => a.id), ...draft.inlineImages],
  };
}

/**
 * The message with what it refers to as it is now. What's gone is left
 * out: a draft is saved anew, and a reply goes as a message of its own.
 */
export function withRefs(draft: Draft, refs: FoundRefs): Draft {
  const now = new Map(refs.parts.map((p) => [p.was, p.now]));
  return {
    ...draft,
    savedId: refs.saved,
    resumedFrom: refs.resumedFrom,
    replyingTo: refs.replyingTo,
    threadId: refs.thread,
    forwarded: draft.forwarded.flatMap((a) => {
      const id = now.get(a.id);
      return id === undefined ? [] : [{ ...a, id }];
    }),
    inlineImages: draft.inlineImages.flatMap((id) => now.get(id) ?? []),
  };
}

export function writeKept(kept: KeptDraft): string {
  return JSON.stringify(kept);
}

const EMPTY: Omit<Draft, "id" | "kind" | "accountId" | "from"> = {
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  html: "",
  text: "",
  edited: true,
  quote: "",
  quoteText: "",
  signature: "",
  savedId: null,
  resumedFrom: null,
  attachments: [],
  forwarded: [],
  inlineImages: [],
  replyingTo: null,
  threadId: null,
  showCc: false,
  showBcc: false,
};

const KINDS: ReadonlySet<unknown> = new Set(["new", "reply", "replyAll", "forward"]);

/** Whether a value can stand where `like` does (null there: an ID or none). */
function fits(value: unknown, like: unknown): boolean {
  if (Array.isArray(like)) return Array.isArray(value);
  if (like === null) return value === null || typeof value === "number";
  return typeof value === typeof like;
}

/**
 * The message, with an ID of this run's own; null if it can't be read. A
 * field that's missing or of another kind than this version's starts empty.
 */
export function readKept(json: string, refs: FoundRefs): KeptDraft | null {
  try {
    const { draft, minimized, maybeSent } = JSON.parse(json) as Partial<KeptDraft>;
    if (
      !draft ||
      !KINDS.has(draft.kind) ||
      typeof draft.accountId !== "number" ||
      typeof draft.from?.email !== "string"
    )
      return null;
    const usable = Object.fromEntries(
      Object.entries(EMPTY).map(([key, empty]) => {
        const value = draft[key as keyof typeof EMPTY];
        return [key, fits(value, empty) ? value : empty];
      }),
    );
    return {
      draft: withRefs(withNewId({ ...draft, ...EMPTY, ...usable }), refs),
      minimized: minimized === true,
      maybeSent: typeof maybeSent === "string" ? maybeSent : null,
    };
  } catch {
    return null;
  }
}

/** Said on a message whose forwarded files are no longer in the cache. */
export function lostFiles(json: string, read: KeptDraft): string | null {
  const { draft } = JSON.parse(json) as { draft: Partial<Draft> };
  const lost = (draft.forwarded?.length ?? 0) - read.draft.forwarded.length;
  if (lost <= 0) return null;
  return lost === 1
    ? "A file from the original is gone, so it isn’t attached."
    : `${lost} files from the original are gone, so they aren’t attached.`;
}
