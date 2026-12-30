import type { MessageId } from "../../../platform/tauri/bindings";

/**
 * Find in this conversation (⌘F): the text of an email's document, the
 * matches in it, and the step from one match to the next.
 */

/**
 * An email's text, and where each piece of it is in the document: `nth`
 * counts the document's pieces of text, hidden ones too, so it's the same
 * before the email opens and after.
 */
export type EmailText = { text: string; pieces: { node: Text; at: number; nth: number }[] };

/** Between blocks: not white space, so no match runs from one into the next. */
const EDGE = "\u0000";

const BLOCKS = new Set(
  (
    "address article aside blockquote center dd details dialog div dl dt fieldset figcaption " +
    "figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table " +
    "tbody td tfoot th thead tr ul"
  ).split(" "),
);
const NOT_TEXT = new Set(["script", "style", "template", "title", "head", "noscript"]);

/** Letters with an accent to the plain ones, one for one, so places in the text stay put. */
const plain = (text: string) =>
  text.replace(/[\u00c0-\u024f\u1e00-\u1eff]/g, (c) => {
    const base = c.normalize("NFD")[0]!;
    return base.length === c.length ? base : c;
  });

/**
 * The text a person can read in an email's document. In a document that's
 * shown, what its styles hide is left out. One only parsed (an email that
 * hasn't been opened) has no styles worked out, so there only what's hidden
 * on the element itself is.
 */
export function emailText(doc: Document): EmailText {
  const pieces: EmailText["pieces"] = [];
  let text = "";
  const view = doc.defaultView;
  // Visible, and with a size: each can be set back on an element inside.
  type Seen = { visible: boolean; sized: boolean };
  const walk = (parent: Element, seen: Seen) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) {
        if (!seen.visible || !seen.sized) continue;
        pieces.push({ node: node as Text, at: text.length, nth: 0 });
        text += plain((node as Text).data);
      } else if (node.nodeType === 1) {
        const el = node as HTMLElement;
        const tag = el.localName;
        if (NOT_TEXT.has(tag)) continue;
        const style = view ? view.getComputedStyle(el) : el.style;
        if (style.display === "none" || style.opacity === "0" || el.hidden) continue;
        if (tag === "br") {
          text += "\n";
          continue;
        }
        const block = style.display
          ? !/^(inline|contents|ruby)/.test(style.display)
          : BLOCKS.has(tag);
        if (block) text += EDGE;
        walk(el, {
          visible: style.visibility ? style.visibility === "visible" : seen.visible,
          sized: style.fontSize ? Number.parseFloat(style.fontSize) !== 0 : seen.sized,
        });
        if (block) text += EDGE;
      }
    }
  };
  if (doc.body) {
    walk(doc.body, { visible: true, sized: true });
    const all = doc.createTreeWalker(doc.body, 4 /* text */);
    let nth = 0;
    for (const piece of pieces) {
      while (all.nextNode() && all.currentNode !== piece.node) nth++;
      piece.nth = nth++;
    }
  }
  return { text, pieces };
}

/**
 * Where `query` is in `text`, as [start, end]. Capitals and accents don't
 * count, a space matches any white space (a line that wraps in the source),
 * and a straight quote matches a curly one.
 */
export function findMatches(text: string, query: string): [number, number][] {
  const words = plain(query.normalize("NFC")).trim();
  if (!words) return [];
  const pattern = words
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/['‘’]/g, "['‘’]")
    .replace(/["“”]/g, '["“”]')
    .replace(/\s+/g, "\\s+");
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- what's typed is escaped above; only `\s+` between words repeats, so the time grows with the text's length
  return [...text.matchAll(new RegExp(pattern, "giu"))].map((m) => [
    m.index,
    m.index + m[0].length,
  ]);
}

/** Each match as a range in the document. `matches` is in the text's order. */
export function matchRanges({ pieces }: EmailText, matches: [number, number][]): Range[] {
  let i = 0;
  return matches.map(([start, end]) => {
    while (pieces[i + 1] && pieces[i + 1]!.at <= start) i++;
    let last = i;
    while (pieces[last + 1] && pieces[last + 1]!.at < end) last++;
    const from = pieces[i]!;
    const to = pieces[last]!;
    const range = from.node.ownerDocument.createRange();
    range.setStart(from.node, start - from.at);
    range.setEnd(to.node, end - to.at);
    return range;
  });
}

/** A match: the email it's in, and which of that email's. */
export type Place = { email: MessageId; index: number };
/** How many matches each email has, in the order shown. */
export type Counts = readonly (readonly [MessageId, number])[];

/**
 * The next or previous match, going round at the ends. `at` may be a match
 * that's gone (its email opened and had fewer than its text suggested): the
 * step then goes on from where it was.
 */
export function stepMatch(counts: Counts, at: Place | null, by: 1 | -1): Place | null {
  const from = at ? counts.findIndex(([email]) => email === at.email) : -1;
  if (at && from >= 0) {
    const n = counts[from]![1];
    const index = by === 1 ? at.index + 1 : Math.min(at.index, n) - 1;
    if (index >= 0 && index < n) return { email: at.email, index };
  }
  // The emails after (or before) it, round to its own.
  const size = counts.length;
  const start = from < 0 ? (by === 1 ? -1 : size) : from;
  for (let i = 1; i <= size; i++) {
    const [email, n] = counts[(start + by * i + size * 2) % size]!;
    if (n > 0) return { email, index: by === 1 ? 0 : n - 1 };
  }
  return null;
}

/**
 * Where an email's picked match is once its text has been read again (it
 * opened, or shows other parts at a new width). If it's gone, the match
 * after it, or before it going back: -1 or the number of matches when there's
 * none that way.
 */
export function sameMatch(
  was: { text: EmailText; matches: [number, number][] },
  index: number,
  now: { text: EmailText; matches: [number, number][] },
  by: 1 | -1,
): number {
  const start = was.matches[index]?.[0];
  if (start === undefined) return index < 0 ? -1 : now.matches.length;
  const from = was.text.pieces.findLast((p) => p.at <= start)!;
  const to = now.text.pieces.find((p) => p.nth >= from.nth);
  const place = !to ? Infinity : to.nth === from.nth ? to.at + start - from.at : to.at;
  const next = now.matches.findIndex(([at]) => at >= place);
  const after = next < 0 ? now.matches.length : next;
  const same = to?.nth === from.nth && now.matches[after]?.[0] === place;
  return same || by === 1 ? after : after - 1;
}

/** The first match in an open email: where a search starts. */
export function firstMatch(counts: Counts, open: ReadonlySet<MessageId>): Place | null {
  const found = counts.find(([email, n]) => n > 0 && open.has(email));
  return found ? { email: found[0], index: 0 } : null;
}

/** "3 of 5"; "2 matches" while none is picked (all in closed emails). */
export function matchLabel(counts: Counts, at: Place | null): string {
  let total = 0;
  let before: number | null = null;
  for (const [email, n] of counts) {
    if (at?.email === email && at.index >= 0 && at.index < n) before = total + at.index;
    total += n;
  }
  if (total === 0) return "No matches";
  return before === null ? matchCount(total) : `${before + 1} of ${total}`;
}

export const matchCount = (n: number) => (n === 1 ? "1 match" : `${n} matches`);
