import type { Address } from "../../../platform/tauri/bindings";
import { waitingFields } from "../../templates/model/fields";
import { sameEmail } from "./addresses";
import type { Draft } from "./draft";
import { hasWrittenImage, mentionsAttachment } from "./mentionsAttachment";

/**
 * What the line above Send asks about before a message goes, in the order
 * it says them (its button fixes the first). Each is worked out from the
 * message as it is, so one that's been fixed drops out.
 */
export type SendWarning =
  /** A template's fields still waiting. */
  | { kind: "fields"; names: string[] }
  /** Reply all to an email you were Bcc'd on; `sender` is who sent it. */
  | { kind: "bccd"; sender: Address[] }
  | { kind: "subject" }
  /** The text speaks of a file, and there's none. */
  | { kind: "attachment" };

export function sendWarnings(draft: Draft): SendWarning[] {
  const warnings: SendWarning[] = [];
  const names = waitingFields(draft);
  if (names.length > 0) warnings.push({ kind: "fields", names });
  const sender = draft.kind === "replyAll" ? draft.bccdBy : undefined;
  // Only the sender left (and a copy to yourself): they know.
  const know = [...(sender ?? []), draft.from];
  const others = [...draft.to, ...draft.cc, ...draft.bcc].some(
    (a) => !know.some((k) => sameEmail(k.email, a.email)),
  );
  if (sender && others) warnings.push({ kind: "bccd", sender });
  if (draft.kind === "new" && draft.subject.trim() === "") warnings.push({ kind: "subject" });
  if (
    draft.attachments.length + draft.forwarded.length === 0 &&
    !hasWrittenImage(draft.html) &&
    mentionsAttachment(draft.html)
  )
    warnings.push({ kind: "attachment" });
  return warnings;
}

/**
 * What "Send anyway" holds for: another value asks again. A plain subject
 * and the files are left out, since the line offers to add them itself.
 */
export function shownFor(d: Draft): string {
  return JSON.stringify([d.accountId, d.from, d.to, d.cc, d.bcc, d.html, d.subjectHtml]);
}

function sentence(w: SendWarning): string {
  switch (w.kind) {
    case "fields":
      return w.names.length === 1
        ? `“${w.names[0]}” hasn’t been filled in.`
        : `${w.names.length} fields haven’t been filled in: ${w.names.map((n) => `“${n}”`).join(", ")}.`;
    case "bccd":
      return "You were Bcc’d. Everyone here will see that you got this email.";
    case "subject":
      return "This message has no subject.";
    case "attachment":
      return "You mention an attachment, but there isn’t one.";
  }
}

/** The line's text: one sentence each, or one for no subject and no file. */
export function warningText(warnings: SendWarning[]): string {
  const both = ["subject", "attachment"].every((k) => warnings.some((w) => w.kind === k));
  if (!both) return warnings.map(sentence).join(" ");
  const rest = warnings.filter((w) => w.kind !== "subject" && w.kind !== "attachment");
  return [...rest.map(sentence), "No subject, and the attachment you mention isn’t here."].join(
    " ",
  );
}

/** The button that fixes a warning. */
export function fixLabel(w: SendWarning): string {
  switch (w.kind) {
    case "fields":
      return "Go to it";
    case "bccd": {
      const [one] = w.sender;
      const name = w.sender.length === 1 && one?.name?.trim().split(/\s+/)[0];
      // "Doe, Jane": the first word isn't what they're called.
      return name && !name.includes(",") ? `Reply to ${name} only` : "Reply to sender only";
    }
    case "subject":
      return "Add a subject";
    case "attachment":
      return "Attach a file";
  }
}

/** Reply all turned into a reply to the sender only, so no Bcc either; what was written stays. */
export function toSenderOnly(draft: Draft): Draft {
  if (!draft.bccdBy) return draft;
  return {
    ...draft,
    kind: "reply",
    to: draft.bccdBy,
    cc: [],
    bcc: [],
    showCc: false,
    showBcc: false,
    bccdBy: undefined,
  };
}
