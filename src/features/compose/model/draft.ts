import type {
  AccountFilter,
  AccountId,
  Attachment,
  AttachmentId,
  Address,
  DraftId,
  Identity,
  MessageId,
  OpenedDraft,
  OutgoingAttachment,
  OutgoingMessage,
  ReplySource,
  SendAgainSource,
  TemplateId,
  ThreadId,
} from "../../../platform/tauri/bindings";
import { PLAIN_STYLE, styleCss, type TextStyle } from "./fonts";
import { formatAddress, isValidEmail, sameEmail, uniqueAddresses } from "./addresses";
import { embeddedImageBytes } from "./inlineImages";
import { keepClosingBreaks, withoutClosingBreaks } from "./lineBreaks";
import { splitSignature } from "./signature";
import { withoutFieldMarks } from "../../templates/model/fields";

export type ComposeKind = "new" | "reply" | "replyAll" | "forward";

/** A message being written. Lives in the UI until it's sent. */
export type Draft = {
  /** Local only, for keys. */
  id: number;
  kind: ComposeKind;
  accountId: AccountId;
  from: Address;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  /** The editor's content (what's sent as the formatted version). */
  html: string;
  /** The same as plain text, sent alongside for text-only readers. */
  text: string;
  /** The user has typed in the editor (the opening quote doesn't count). */
  edited: boolean;
  /**
   * The original, quoted (replies) or forwarded, as HTML with its own
   * formatting. Kept out of the editor (its tables and styles wouldn't
   * survive it), shown folded behind "…", and added when sending.
   */
  quote: string;
  /** The same as plain text, for the text copy. */
  quoteText: string;
  /**
   * The From address's Gmail signature, exactly as Gmail has it. Kept out
   * of the editor (which dropped its fonts and colours and split its
   * lines), shown read-only under the text, and added when sending.
   */
  signature: string;
  /** The Gmail draft it's saved as (local ID), once saved. */
  savedId: DraftId | null;
  /** The draft message it was reopened from (shown in a conversation). */
  resumedFrom: MessageId | null;
  /**
   * A reopened draft's people, subject and files as it was opened
   * (`fieldsKey`), so opening and closing it doesn't count as a change.
   */
  opened?: string;
  /**
   * The text selected in the original when the reply started, which is
   * all it quotes (kept so switching to Forward or Reply all still
   * quotes just that).
   */
  quotedSelection?: string;
  /**
   * A template to put in once the message opens (a new message started
   * from one in ⌘K), dropped once it's in.
   */
  pendingTemplate?: TemplateId;
  /**
   * The subject line as HTML, while it holds a template's field left empty
   * (a highlighted field there, as in the text); `subject` is its plain
   * text, which is what's sent. Absent for an ordinary subject.
   */
  subjectHtml?: string;
  /** Files to send with it. */
  attachments: OutgoingAttachment[];
  /** The original's files a forward carries along (removable). */
  forwarded: Attachment[];
  /** Images embedded in the quoted original, sent so the quote shows them. */
  inlineImages: AttachmentId[];
  /** The message replied to or forwarded. */
  replyingTo: MessageId | null;
  /** The conversation a reply or forward was started from. */
  threadId: ThreadId | null;
  showCc: boolean;
  showBcc: boolean;
  /**
   * Send again: the note above the message about what came from the
   * original. Gone once dismissed.
   */
  sendAgainNote?: SendAgainNote;
  /**
   * A signature may be in the text (Send again's copy or a reopened draft
   * whose signature Gmail didn't mark, so it couldn't be taken apart), so
   * changing From doesn't add one under it.
   */
  signatureInBody?: boolean;
  /**
   * A reopened draft's `In-Reply-To`: the email whose image rule its
   * images follow (looked for in every account), null when it has none.
   */
  inReplyTo?: string | null;
  /**
   * A Reply all to an email you were Bcc'd on: who a plain reply goes to.
   * Send asks first, since everyone else would learn you got it.
   */
  bccdBy?: Address[];
};

/**
 * The note's sentences, given how many of the original's files are still
 * attached (their × or Remove them can take them off).
 */
export function sendAgainLines(note: SendAgainNote, files: number): string[] {
  const images = note.imagesLeftOut;
  return [
    files > 0 && `Includes the ${files === 1 ? "file" : `${files} files`} from the original.`,
    images > 0 &&
      `${images === 1 ? "An image" : `${images} images`} from the original couldn’t be copied.`,
    note.bccUnknown && "The original’s Bcc couldn’t be read from Gmail.",
    note.fromNoLongerYours &&
      `It was sent from ${note.fromNoLongerYours}, which is no longer one of your addresses.`,
  ].filter((l): l is string => !!l);
}

/** What Send again says about the copy (`SendAgainNote` in the composer). */
export type SendAgainNote = {
  /** The original's files, included. */
  files: number;
  /** Gmail couldn't be asked for the original's Bcc. */
  bccUnknown: boolean;
  /** Images in the original that were left out. */
  imagesLeftOut: number;
  /** It was sent from this address, no longer one of yours. */
  fromNoLongerYours: string | null;
};

let nextId = 1;

/** The same message under an ID no other one on screen has. */
export function withNewId(draft: Draft): Draft {
  return { ...draft, id: nextId++ };
}

function identityAddress(i: Identity): Address {
  return { name: i.name, email: i.email };
}

/**
 * The From a draft starts with. For a reply, the account's address the
 * mail was sent to (an alias, say); otherwise the account's default: Gmail's,
 * or an address with its own mail server chosen as default in Settings.
 */
export function defaultIdentity(
  identities: Identity[],
  accountId: AccountId,
  source?: Pick<ReplySource, "from" | "to" | "cc">,
): Identity | undefined {
  const mine = identities.filter((i) => i.accountId === accountId);
  if (source) {
    const addressed = [...source.to, ...source.cc, source.from];
    const hit = addressed
      .map((a) => mine.find((i) => sameEmail(i.email, a.email)))
      .find((i) => i !== undefined);
    if (hit) return hit;
  }
  return mine.find((i) => i.isDefault) ?? mine[0];
}

function fromFor(
  identities: Identity[],
  accountId: AccountId,
  fallback: string,
  source?: ReplySource,
): Address {
  const identity = defaultIdentity(identities, accountId, source);
  return identity ? identityAddress(identity) : { name: null, email: fallback };
}

/**
 * Which account a new message starts from: the one being viewed, or the
 * first account in unified views (From can be changed in the card).
 */
export function accountForNew(
  filter: AccountFilter,
  accountIds: AccountId[],
): AccountId | undefined {
  if (filter.kind === "only" && filter.ids.length === 1) return filter.ids[0];
  return accountIds[0];
}

/**
 * Drops empty lines from the end of a signature: Gmail signatures often
 * end with several.
 */
export function trimSignature(html: string): string {
  const emptyTail = /(\s|<br\s*\/?>|<(p|div)[^>]*>(\s|<br\s*\/?>|&nbsp;)*<\/\2>)+$/i;
  // Shift+Enter's empty line, inside the last paragraph (see `lineBreaks.ts`).
  const closingBreaks = /(?:<br\s*\/?>)+((?:<\/[a-z][a-z0-9]*>)*<\/(?:p|h[1-6])>)$/i;
  return html.trim().replace(emptyTail, "").replace(closingBreaks, "$1");
}

/**
 * Rough plain text of an HTML fragment, for the text/plain copy: one line
 * per block or break. Not a sanitizer: `&lt;` is decoded on purpose, so
 * the result may contain the characters `<script`. Send it as text/plain
 * or render it as text. Do not pass it to an HTML parser, innerHTML,
 * srcdoc, or the editor's HTML content.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** HTML as parsed (quotes, `<br/>` and the white space between tags aside). */
function parsedHtml(html: string): string {
  return new DOMParser()
    .parseFromString(`<body>${html}</body>`, "text/html")
    .body.innerHTML.replace(/>\s+</g, "><")
    .trim();
}

/** The same HTML once parsed. */
function sameHtml(a: string, b: string): boolean {
  return parsedHtml(a) === parsedHtml(b);
}

function signatureOf(identities: Identity[], accountId: AccountId, from: Address): string {
  const found = identities.find((i) => i.accountId === accountId && sameEmail(i.email, from.email));
  return trimSignature(found?.signature ?? "");
}

export function newDraft(
  identities: Identity[],
  accountId: AccountId,
  accountEmail: string,
): Draft {
  const from = fromFor(identities, accountId, accountEmail);
  return {
    id: nextId++,
    kind: "new",
    accountId,
    from,
    to: [],
    cc: [],
    bcc: [],
    subject: "",
    html: "",
    text: "",
    edited: false,
    quote: "",
    quoteText: "",
    signature: signatureOf(identities, accountId, from),
    attachments: [],
    forwarded: [],
    inlineImages: [],
    savedId: null,
    resumedFrom: null,
    replyingTo: null,
    threadId: null,
    showCc: false,
    showBcc: false,
  };
}

/**
 * Send again (Apple Mail's Message → Send Again): a new message from the
 * same address as an email you sent, to the same people, with its subject,
 * body and files. The body is as it was sent; its signature, when Gmail's
 * mark shows where it is, goes under the text as a new message's does (and
 * changes with From). Not tied to the original's conversation: it's a new
 * message, and the original is untouched.
 */
export function sendAgainDraft(
  source: SendAgainSource,
  identities: Identity[],
  accountEmail: string,
): Draft {
  const sentFrom = identities.find(
    (i) => i.accountId === source.accountId && sameEmail(i.email, source.from.email),
  );
  // Sent from an address that's no longer yours (an alias since removed):
  // the account's default instead, and the note says so.
  const draft = newDraft(identities, source.accountId, accountEmail);
  // Its signature apart, as a new message's (none found: it stays in the text).
  const sent = source.html?.trim() ? source.html : null;
  const { html: written, signature } = splitSignature(sent ?? textToHtml(source.text));
  // Only an email's breaks: text's own are lines already.
  const html = sent ? withoutClosingBreaks(written) : written;
  const note: SendAgainNote = {
    files: source.attachments.length,
    bccUnknown: source.bccUnknown,
    imagesLeftOut: source.imagesLeftOut,
    fromNoLongerYours: source.fromStillYours ? null : source.from.email,
  };
  const worthSaying =
    note.files > 0 || note.bccUnknown || note.imagesLeftOut > 0 || note.fromNoLongerYours;
  return {
    ...draft,
    from: sentFrom ? identityAddress(sentFrom) : draft.from,
    to: source.to,
    cc: source.cc,
    bcc: source.bcc,
    subject: source.subject,
    html,
    text: htmlToText(html),
    signature,
    // A signature without Gmail's mark may still be in the text: then From
    // changing adds none under it.
    signatureInBody: signature === "",
    forwarded: source.attachments,
    showCc: source.cc.length > 0,
    showBcc: source.bcc.length > 0,
    sendAgainNote: worthSaying ? note : undefined,
  };
}

export function replySubject(subject: string): string {
  const s = subject.trim();
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

export function forwardSubject(subject: string): string {
  const s = subject.trim();
  return /^(fwd?|fw):/i.test(s) ? s : `Fwd: ${s}`;
}

/**
 * Who a reply goes to, as Gmail does it. Replying to someone else's mail
 * goes to its Reply-To (or From); reply-all puts everyone else (the
 * original's To and Cc) in Cc, so only the sender is in To. Replying to
 * your own sent mail goes to the same people again, To as To and Cc as
 * Cc. Your own addresses are left out of reply-all.
 */
export function replyRecipients(
  source: Pick<ReplySource, "from" | "to" | "cc" | "replyTo">,
  all: boolean,
  myEmails: string[],
): { to: Address[]; cc: Address[] } {
  const fromMe = myEmails.some((e) => sameEmail(e, source.from.email));
  const sender = source.replyTo.length > 0 ? source.replyTo : [source.from];
  if (!all) return { to: fromMe ? source.to : sender, cc: [] };
  let to = uniqueAddresses(fromMe ? source.to : sender, myEmails);
  const others = fromMe ? source.cc : [...source.to, ...source.cc];
  let cc = uniqueAddresses(others, [...myEmails, ...to.map((a) => a.email)]);
  // Only Cc'd people left: they become the To.
  if (to.length === 0) [to, cc] = [cc, []];
  return { to, cc };
}

function defaultFormatDate(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Plain text as paragraphs: blank lines split them, single breaks stay. */
export function textToHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean)
    .map((p) => `<p>${p.split("\n").map(escapeHtml).join("<br>")}</p>`)
    .join("");
}

/** Gmail's quote style, so the quote looks the same as Gmail's own. */
const QUOTE_STYLE = "margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex";

type Original = Pick<ReplySource, "from" | "to" | "cc" | "date" | "subject" | "text" | "html">;

function originalHtml(source: Original): string {
  return source.html?.trim() ? source.html : textToHtml(source.text);
}

function attribution(source: Original, formatDate: (ms: number) => string): string {
  return `On ${formatDate(source.date)}, ${formatAddress(source.from)} wrote:`;
}

/** "On <date>, <sender> wrote:" and the original, with its formatting, in a quote block. */
export function quoteHtml(source: Original, formatDate = defaultFormatDate): string {
  return (
    `<div class="gmail_quote"><p>${escapeHtml(attribution(source, formatDate))}</p>` +
    `<blockquote style="${QUOTE_STYLE}">${originalHtml(source)}</blockquote></div>`
  );
}

/** The plain-text copy of the quote: each line behind "> ". */
export function quoteText(source: Original, formatDate = defaultFormatDate): string {
  const quoted = source.text
    .replace(/\r\n/g, "\n")
    .trimEnd()
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return `${attribution(source, formatDate)}\n${quoted}`;
}

function forwardHeader(source: Original, formatDate: (ms: number) => string): string[] {
  const lines = [
    "---------- Forwarded message ---------",
    `From: ${formatAddress(source.from)}`,
    `Date: ${formatDate(source.date)}`,
    `Subject: ${source.subject}`,
    `To: ${source.to.map(formatAddress).join(", ")}`,
  ];
  if (source.cc.length > 0) lines.push(`Cc: ${source.cc.map(formatAddress).join(", ")}`);
  return lines;
}

/** Gmail's "Forwarded message" block: the original's headers, then the original. */
export function forwardHtml(source: Original, formatDate = defaultFormatDate): string {
  const header = forwardHeader(source, formatDate).map(escapeHtml).join("<br>");
  return `<div class="gmail_quote"><p>${header}</p>${originalHtml(source)}</div>`;
}

export function forwardText(source: Original, formatDate = defaultFormatDate): string {
  const header = forwardHeader(source, formatDate).join("\n");
  return `${header}\n\n${source.text.replace(/\r\n/g, "\n").trimEnd()}`;
}

/** A reply, reply-all or forward of `source`, from the account it's in. */
/**
 * The original cut down to the text selected in it, so a reply or forward
 * quotes just that (as Mail and Gmail do). Plain text: the HTML on screen
 * carries the app's own link addresses, which mustn't go out in mail. No
 * embedded images either, since the text has none.
 */
export function withSelection(source: ReplySource, selected: string): ReplySource {
  const text = selected
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .trim();
  return text ? { ...source, text, html: null, inlineImages: [] } : source;
}

export function replyDraft(
  kind: Exclude<ComposeKind, "new">,
  source: ReplySource,
  identities: Identity[],
  accountEmail: string,
  formatDate = defaultFormatDate,
): Draft {
  const myEmails = [
    accountEmail,
    ...identities.filter((i) => i.accountId === source.accountId).map((i) => i.email),
  ];
  const { to, cc } =
    kind === "forward"
      ? { to: [], cc: [] }
      : replyRecipients(source, kind === "replyAll", myEmails);
  const forward = kind === "forward";
  const quote = forward ? forwardHtml(source, formatDate) : quoteHtml(source, formatDate);
  const quoteCopy = forward ? forwardText(source, formatDate) : quoteText(source, formatDate);
  const from = fromFor(identities, source.accountId, accountEmail, source);
  return {
    id: nextId++,
    kind,
    accountId: source.accountId,
    from,
    to,
    cc,
    bcc: [],
    subject: kind === "forward" ? forwardSubject(source.subject) : replySubject(source.subject),
    // Starts empty; one blank line separates it from the signature and
    // quote, as in Gmail and other mail apps.
    html: "",
    signature: signatureOf(identities, source.accountId, from),
    attachments: [],
    forwarded: kind === "forward" ? source.attachments : [],
    inlineImages: source.inlineImages,
    savedId: null,
    resumedFrom: null,
    quote,
    quoteText: quoteCopy,
    // Filled in by the editor as soon as it loads the HTML.
    text: "",
    edited: false,
    replyingTo: source.messageId,
    threadId: source.threadId,
    showCc: cc.length > 0,
    showBcc: false,
    bccdBy:
      kind === "replyAll" && source.bccd ? replyRecipients(source, false, myEmails).to : undefined,
  };
}

/**
 * A saved draft (made here or in Gmail elsewhere) back on screen: a reply
 * goes inline in its conversation, anything else in the card. Its saved
 * body goes into the editor (a quote included, as saved), except a
 * signature that ends it, which goes under the text as it was when written
 * (`splitSignature`); nothing is added again when it's sent.
 *
 * Only the From address's own signature (in `identities`) is taken apart:
 * shown apart, its images load as the person's own do. Anything else that
 * ends with Gmail's mark (a forwarded email's own signature, say) stays in
 * the text, where the draft's image rule covers it.
 */
export function resumedDraft(
  opened: OpenedDraft,
  from: MessageId,
  identities: Identity[] = [],
): Draft {
  const reply = opened.replyingTo !== null;
  const saved = opened.html || textToHtml(opened.text);
  // Its signature apart, as when it was written, when it ends the text and is its own.
  const split = splitSignature(saved);
  const own = signatureOf(identities, opened.accountId, opened.from);
  const mine = own !== "" && sameHtml(trimSignature(split.signature), own);
  const parts = mine ? split : { html: saved, signature: "" };
  const signature = parts.signature;
  // Only an email's breaks: text's own are lines already.
  const body = opened.html ? withoutClosingBreaks(parts.html) : parts.html;
  return {
    id: nextId++,
    kind: reply ? "reply" : "new",
    accountId: opened.accountId,
    from: opened.from,
    to: opened.to,
    cc: opened.cc,
    bcc: opened.bcc,
    subject: opened.subject,
    html: body,
    text: signature ? htmlToText(body) : opened.text,
    edited: false,
    quote: "",
    quoteText: "",
    signature,
    // A signature left in the text (no mark, or something after it): then
    // changing From doesn't add another under it (review).
    signatureInBody: signature === "",
    savedId: opened.draft,
    resumedFrom: from,
    inReplyTo: opened.inReplyTo,
    opened: fieldsKey({ ...opened, attachments: opened.files }),
    // Its saved files, as plain attachments (sent and saved again as is).
    attachments: opened.files,
    forwarded: [],
    inlineImages: [],
    replyingTo: opened.replyingTo,
    threadId: reply ? opened.threadId : null,
    showCc: opened.cc.length > 0,
    showBcc: opened.bcc.length > 0,
  };
}

/**
 * Changing From can change account; the new account owns the message,
 * and the new address's signature replaces the old one (it's not part of
 * the text, so this works after typing too).
 */
/**
 * The address new mail starts from when one is chosen (Settings →
 * Composing), if it still exists; otherwise none, and new mail starts
 * from the account being viewed.
 */
export function preferredIdentity(
  identities: Identity[],
  chosen: { accountId: AccountId; email: string } | null,
): Identity | undefined {
  if (!chosen) return undefined;
  return identities.find(
    (i) => i.accountId === chosen.accountId && sameEmail(i.email, chosen.email),
  );
}

export function withIdentity(draft: Draft, identity: Identity): Draft {
  const from = identityAddress(identity);
  return {
    ...draft,
    accountId: identity.accountId,
    from,
    // A signature left in the text (no Gmail mark): none added under it.
    signature: draft.signatureInBody ? "" : trimSignature(identity.signature ?? ""),
  };
}

/**
 * Turns a reply into reply all or a forward (or back), as Gmail's menu
 * does: recipients, subject, quote and forwarded files come from `fresh`
 * (the new kind, started from the same message); what was written, From,
 * its signature, Bcc, attached files and the saved draft stay.
 */
export function switchedKind(draft: Draft, fresh: Draft): Draft {
  return {
    ...draft,
    kind: fresh.kind,
    to: fresh.to,
    cc: fresh.cc,
    subject: fresh.subject,
    quote: fresh.quote,
    quoteText: fresh.quoteText,
    forwarded: fresh.forwarded,
    inlineImages: fresh.inlineImages,
    showCc: draft.showCc || fresh.cc.length > 0,
    bccdBy: fresh.bccdBy,
  };
}

/**
 * Whether the kind can change. Not for a reopened draft: its quote is part
 * of its saved text, so there's nothing separate to swap.
 */
export function canSwitchKind(draft: Draft): boolean {
  return draft.kind !== "new" && draft.replyingTo !== null && draft.resumedFrom === null;
}

/** The editor reloads only for a different draft. */
export function editorKey(draft: Draft): string {
  return `${draft.id}`;
}

/** Gmail's limit for attachments on one message (Rust checks it too). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** A file's size from its base64 data. */
export function attachmentSize(a: Pick<OutgoingAttachment, "data">): number {
  const padding = a.data.endsWith("==") ? 2 : a.data.endsWith("=") ? 1 : 0;
  return Math.floor((a.data.length * 3) / 4) - padding;
}

/** Why it can't be sent yet, or null. */
export function sendProblem(draft: Draft): string | null {
  const total =
    draft.attachments.reduce((sum, a) => sum + attachmentSize(a), 0) +
    draft.forwarded.reduce((sum, a) => sum + a.size, 0) +
    embeddedImageBytes(draft.html);
  if (total > MAX_ATTACHMENT_BYTES) return "Attachments are over Gmail’s 25 MB limit.";
  const everyone = [...draft.to, ...draft.cc, ...draft.bcc];
  if (everyone.length === 0) return "Add at least one recipient.";
  const bad = everyone.find((a) => !isValidEmail(a.email));
  if (bad) return `“${bad.email}” isn’t a valid email address.`;
  return null;
}

/** Something was written that closing would lose. */
const emails = (list: Address[]) => list.map((a) => a.email.toLowerCase());

/** What a draft holds besides its text, for telling whether it changed. */
export function fieldsKey(
  d: Pick<Draft, "from" | "to" | "cc" | "bcc" | "subject" | "attachments">,
): string {
  return JSON.stringify([
    d.from.email.toLowerCase(),
    emails(d.to),
    emails(d.cc),
    emails(d.bcc),
    d.subject,
    d.attachments.map((a) => [a.filename, a.data.length]),
  ]);
}

/**
 * Whether there's something to save. A reopened draft only once it's
 * edited or its people, subject or files change: it used to be saved
 * again just for being opened, and Gmail replaces a draft's message on
 * every save (owner report, 2026-10-25).
 */
export function hasChanges(draft: Draft): boolean {
  if (draft.edited) return true;
  if (draft.opened !== undefined) return fieldsKey(draft) !== draft.opened;
  if (draft.attachments.length > 0) return true;
  if (draft.kind !== "new") return false;
  return draft.to.length + draft.cc.length + draft.bcc.length > 0 || draft.subject.trim() !== "";
}

const LIST_STYLE = "margin:0;padding-left:1.5em";
const TABLE_STYLE = "border-collapse:collapse";
const IMAGE_STYLE = "max-width:100%;height:auto";
const CELL_STYLE = "border:1px solid #d0d0d0;padding:2px 8px;text-align:left;vertical-align:top";

/**
 * The editor's HTML as mail apps should show it: paragraphs without the
 * gaps browsers add between them (the editor shows none), and empty
 * lines kept as lines (an empty paragraph would collapse to nothing, and
 * so would a break that ends one).
 */
export function emailHtml(html: string, style: TextStyle = PLAIN_STYLE): string {
  const body = keepClosingBreaks(html)
    .replace(/<(p|h[1-6])( [^>]*)?><\/\1>/g, (_m, tag: string, attrs = "") => {
      return `<${tag}${attrs}><br></${tag}>`;
    })
    .replace(/<p style="/g, '<p style="margin:0;')
    .replace(/<p>/g, '<p style="margin:0">')
    // Lists without the gaps mail apps put above and below them.
    .replace(
      /<(ul|ol)( [^>]*)?>/g,
      (_m, tag: string, attrs = "") => `<${tag}${attrs} style="${LIST_STYLE}">`,
    )
    // Tables as the editor shows them: thin grey lines, no column widths
    // (the editor's own sizing hints mean nothing in an email).
    .replace(/<colgroup>.*?<\/colgroup>/g, "")
    .replace(/<table[^>]*>/g, `<table style="${TABLE_STYLE}">`)
    .replace(/<(th|td)[^>]*>/g, (_m, tag: string) => `<${tag} style="${CELL_STYLE}">`)
    // An image placed in the message keeps its size, but never overflows
    // a narrow screen.
    .replace(/<img ([^>]*?\bdata-size="[^"]*"[^>]*?)\s*\/?>/g, `<img $1 style="${IMAGE_STYLE}">`);
  // The starting font (Settings → Composing) around what was written, so
  // it reaches the reader; text formatted in the editor keeps its own.
  const css = styleCss(style);
  return css && body ? `<div style="${css.replace(/"/g, "'")}">${body}</div>` : body;
}

/**
 * The message as sent: what was written, a blank line, the signature (in
 * Gmail's wrapper), then the quote, in both copies. A template's field
 * still waiting goes as its name, as plain text.
 */
export function toOutgoing(draft: Draft, style: TextStyle = PLAIN_STYLE): OutgoingMessage {
  const signature = draft.signature ? `<div class="gmail_signature">${draft.signature}</div>` : "";
  const after = [signature, draft.quote].filter(Boolean);
  const html =
    draft.html.trim() || after.length > 0
      ? emailHtml(withoutFieldMarks(draft.html), style) +
        after.map((part) => `<div><br></div>${part}`).join("")
      : null;
  const text = [draft.text.trimEnd(), htmlToText(draft.signature), draft.quoteText]
    .filter(Boolean)
    .join("\n\n");
  return {
    accountId: draft.accountId,
    from: draft.from,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text,
    html,
    attachments: draft.attachments,
    forwarded: draft.forwarded.map((a) => a.id),
    inlineImages: draft.inlineImages,
    draft: draft.savedId,
    replyingTo: draft.replyingTo,
  };
}
