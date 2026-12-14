/** Phrases offered under each account's writing style, added with a click. */
export const STYLE_PHRASES = [
  "Friendly",
  "Professional",
  "Casual",
  "Brief",
  "No exclamation marks",
] as const;

/**
 * Whitespace as Rust's `split_whitespace` reads it (Unicode `White_Space`),
 * which differs from `\s` (U+FEFF is not whitespace, U+0085 is), so the
 * counter and Rust's limit agree.
 */
const WHITESPACE = /\p{White_Space}+/u;

/** The style as it's saved: runs of whitespace (line breaks too) as one space. */
export function tidyStyle(style: string): string {
  return style.split(WHITESPACE).filter(Boolean).join(" ");
}

/** Whether the style already says the phrase (as a sentence of its own). */
export function hasPhrase(style: string, phrase: string): boolean {
  const want = phrase.toLowerCase();
  return tidyStyle(style)
    .split(/(?<=[.!?])\s+/)
    .some((s) => s.replace(/[.!?]+$/, "").toLowerCase() === want);
}

/**
 * The style with a phrase added as its own sentence. Unchanged when it's
 * already there, or when it wouldn't fit in `max` characters.
 */
export function addPhrase(style: string, phrase: string, max: number): string {
  const current = tidyStyle(style);
  if (hasPhrase(current, phrase)) return current;
  const lead = current === "" ? "" : /[.!?]$/.test(current) ? `${current} ` : `${current}. `;
  const next = `${lead}${phrase}.`;
  return [...next].length > max ? current : next;
}

/** Characters as the limit counts them (Rust counts characters, not UTF-16 units). */
export function styleLength(style: string): number {
  return [...tidyStyle(style)].length;
}
