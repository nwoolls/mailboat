import { type Draft, withNewId } from "./draft";

/**
 * A message kept on this computer while it can't be saved to Gmail, until
 * the app is updated (`mail_core::compose::kept`). It's written by one
 * version and read by the next, so what's read is checked and what's
 * missing filled in.
 */
export type KeptDraft = { draft: Draft; minimized: boolean };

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

/** The message, with an ID of this run's own; null if it can't be read. */
export function readKept(json: string): KeptDraft | null {
  try {
    const { draft, minimized } = JSON.parse(json) as Partial<KeptDraft>;
    if (
      !draft ||
      !KINDS.has(draft.kind) ||
      typeof draft.accountId !== "number" ||
      typeof draft.from?.email !== "string"
    )
      return null;
    return { draft: withNewId({ ...EMPTY, ...draft }), minimized: minimized === true };
  } catch {
    return null;
  }
}
