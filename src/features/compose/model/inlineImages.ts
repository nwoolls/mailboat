/**
 * Images placed in the body of a message (dropped or pasted in). The
 * editor holds each one as a `data:` address; Rust sends it as an inline
 * part (`cid:`), as Gmail does. Other files still attach.
 */

/** The image types that go in the body: those every mail app shows (Rust has the same list). */
export const INLINE_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

export function isInlineImage(type: string): boolean {
  return INLINE_IMAGE_TYPES.includes(type.toLowerCase());
}

/** Dropped or pasted files: images for the body, and the rest to attach. */
export function splitFiles<F extends { type: string }>(files: F[]): { images: F[]; others: F[] } {
  return {
    images: files.filter((f) => isInlineImage(f.type)),
    others: files.filter((f) => !isInlineImage(f.type)),
  };
}

/**
 * What the drop overlay says, from the types of the files being dragged
 * (`dataTransfer.items`). When the types aren't known yet, a neutral word.
 */
export function dropLabel(types: string[]): string {
  // An item can show no type until it's dropped: unknown, not "attach".
  if (types.length === 0 || types.some((t) => t === "")) return "Drop to add";
  const images = types.filter(isInlineImage).length;
  if (images === types.length) return "Drop to insert";
  if (images === 0) return "Drop to attach";
  return "Drop to add";
}

const IMG_SRC = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

/**
 * Bytes of the images held in the body, for Gmail's 25 MB limit: the
 * same ones Rust sends (`compose::embedded`), each distinct address once.
 */
export function embeddedImageBytes(html: string): number {
  const seen = new Set<string>();
  let total = 0;
  for (const m of html.matchAll(IMG_SRC)) {
    const src = decodeReferences(m[1] ?? m[2] ?? "").trim();
    if (!isInlineDataImage(src) || seen.has(src)) continue;
    seen.add(src);
    const data = src.slice(src.indexOf(",") + 1).replace(/\s/g, "");
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    total += Math.max(0, Math.floor((data.length * 3) / 4) - padding);
  }
  return total;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  colon: ":",
  tab: "\t",
  newline: "\n",
};

/** An attribute's character references decoded, as Rust reads it (`mail::entities`). */
function decodeReferences(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (whole, ref: string) => {
    const lower = ref.toLowerCase();
    const code = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : lower.startsWith("#")
        ? Number.parseInt(lower.slice(1), 10)
        : NaN;
    if (!Number.isNaN(code)) return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    return NAMED[lower] ?? whole;
  });
}

/** A file as a `data:` address, for the editor. */
export function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)));
    reader.addEventListener("error", () =>
      reject(reader.error ?? new Error("The image couldn't be read.")),
    );
    reader.readAsDataURL(file);
  });
}

/** The sizes an image placed in the message can have (Gmail's three). */
export type ImageSize = "small" | "fit" | "original";

export const IMAGE_SIZES: { size: ImageSize; label: string }[] = [
  { size: "small", label: "Small" },
  { size: "fit", label: "Best fit" },
  { size: "original", label: "Original size" },
];

export function isImageSize(value: unknown): value is ImageSize {
  return value === "small" || value === "fit" || value === "original";
}

/**
 * The width an image is shown and sent at, in pixels: Small is a quarter
 * of the message's width, Best fit the message's width, Original its own
 * pixels; never wider than the image itself. (Sent with `max-width:100%`,
 * so it never overflows a narrow screen.)
 */
export function imageWidth(size: ImageSize, natural: number, messageWidth: number): number {
  const cap = size === "small" ? messageWidth / 4 : size === "fit" ? messageWidth : natural;
  return Math.max(1, Math.round(Math.min(natural, cap)));
}

const INLINE_DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+);base64,/i;

/** Whether a `data:` address is an image of a type that goes inline (as Rust reads it). */
export function isInlineDataImage(src: string): boolean {
  const m = INLINE_DATA_IMAGE.exec(src.trim());
  return m !== null && isInlineImage(m[1] ?? "");
}
