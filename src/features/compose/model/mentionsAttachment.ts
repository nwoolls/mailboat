/**
 * Whether what the person wrote says a file comes with the message, for the
 * warning when none does. English only. A missed one costs nothing new, and
 * a wrong one teaches people to press "Send anyway", so it looks for the
 * ways people say "here is a file" and leaves the rest alone.
 */

/** The parts of a reopened draft's text that aren't being written now. */
const NOT_WRITTEN = "blockquote, .gmail_quote, .gmail_signature, style, script";
/** Where a quoted or forwarded email, or a signature, starts in plain lines. */
const ENDS = /^(?:--\s*$|-{5,}\s*(?:forwarded|original) message|on .{4,200} wrote:\s*$)/i;

/** Stands for a picture in the text. */
const PICTURE = "\uFFFC";

/** The words written, a line for each block, with a mark for each picture. */
function writtenText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of doc.querySelectorAll(NOT_WRITTEN)) el.remove();
  for (const img of doc.querySelectorAll("img")) img.replaceWith(PICTURE);
  for (const br of doc.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of doc.querySelectorAll("p, div, li, h1, h2, h3, h4, h5, h6, td, th"))
    block.append("\n");
  const lines = (doc.body.textContent ?? "").split("\n").map((l) => l.trim());
  const end = lines.findIndex((l) => ENDS.test(l));
  return (end === -1 ? lines : lines.slice(0, end)).join("\n");
}

const SAYS = [
  // "I've attached the plan", "I'm attaching two photos", "we have also attached".
  /\b(?:i|we)(?:'ve| have| had)?(?: just| also| now)? attached\b/,
  /\b(?:i'm|i am|we're|we are)(?: just| also| now)? attaching\b/,
  // "Please find attached", "have a look at the attached", "see attachment".
  /\b(?:find|see|review|check|check out|read|open|use|sign|complete|fill in|fill out|look at|per)(?: \w+){0,4} (?:attached|attachments?)\b/,
  // "The report is attached", "both files are attached to this email".
  /\b(?:is|are) (?:also |now )?attached\b(?! to\b(?! (?:this|the) (?:e-?mail|message|note)))/,
  // "Attached is the invoice", "Attached: two photos", "attached you'll find".
  /^(?:also |and |so |hi,? )?attached\b(?! to\b)/,
  // "Slides attached.", "Invoice and receipt attached".
  /^(?:[\w'-]+ ){1,5}attached$/,
  // "Please find enclosed", "enclosed is".
  /\bfind enclosed\b|^enclosed (?:is|are|please|you)\b/,
  // "Sorry, I forgot the attachment".
  /\b(?:i|we)(?: \w+)? (?:forgot|missed)(?: to include| to add)? (?:the|my|an?) attachments?\b/,
  /\b(?:i|we)(?: \w+)? forgot to attach\b/,
];

/** Someone else's file, no file at all, or another sense of "attached". */
const DOESNT_SAY = [
  /\byou(?:'ve| have| had)?(?: \w+)? (?:attached|forgot)\b/,
  // "See the attached photo you sent", but not "I've attached the photo you sent".
  /^(?!.*\b(?:i|we)(?:'ve| have| had|'m|'re| am| are)?(?: just| also| now)? attach(?:ed|ing)\b).*\byou(?:'ve| have| had)?(?: \w+)? (?:sent|shared)\b/,
  // One sent before, or none.
  /\b(?:previous|prior|last|earlier|original) (?:\w+ )?attachments?\b/,
  /\b(?:nothing|none|neither)(?: \w+){0,3} attached\b/,
  /\byour (?:\w+ )?attach/,
  // Not past a comma or a dash: "thanks for waiting, please see the attached".
  /\b(?:thanks|thank you) for\b[^,:–—]{0,200}\battach/,
  /\b(?:did|have|do) you\b[^,:–—]{0,200}\battach/,
  /(?:n't|\bnot|\bcannot|\bunable to|\bnever)(?: \w+){0,2} (?:find|see|open|read|view|get|attached|attach|look)\b/,
  /\b(?:no|strings|emotionally|very|so|too|really|quite|pretty|getting|get|got|grown|become|became|was|were) (?:\w+ )?attached\b/,
  /\battached to (?:you|him|her|them|it|that idea|this idea|the idea)\b/,
  // "I attached it to the wall", but not "to this email".
  /\battached (?:it|them|this|that) to (?!(?:the|this|my|your|an?) (?:\w+ )?(?:e-?mail|message|note|reply)\b)(?:the|a|an|my|your|his|her|our|their)\b/,
  /\bif (?:i|we)\b.{0,200}\battach/,
];

export function mentionsAttachment(html: string): boolean {
  return writtenText(html)
    .replaceAll(PICTURE, " ")
    .replace(/[’‘]/g, "'")
    .toLowerCase()
    .split(/[.!?;\n]+| and (?=please\b)/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .some((s) => SAYS.some((r) => r.test(s)) && !DOESNT_SAY.some((r) => r.test(s)));
}

/** A picture in what was written: it may be the file the text speaks of. */
export function hasWrittenImage(html: string): boolean {
  return writtenText(html).includes(PICTURE);
}
