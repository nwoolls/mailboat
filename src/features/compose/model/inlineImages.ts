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
  if (types.length === 0) return "Drop to add";
  const images = types.filter(isInlineImage).length;
  if (images === types.length) return "Drop to insert";
  if (images === 0) return "Drop to attach";
  return "Drop to add";
}

const DATA_IMAGE = /src="data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/]*)(=*)"/gi;

/** Bytes of the images held in the body, for Gmail's 25 MB limit. */
export function embeddedImageBytes(html: string): number {
  const seen = new Set<string>();
  let total = 0;
  for (const m of html.matchAll(DATA_IMAGE)) {
    const [, body = "", padding = ""] = m;
    const data = body + padding;
    // The same image twice goes once (Rust sends one part).
    if (seen.has(data)) continue;
    seen.add(data);
    total += Math.floor((data.length * 3) / 4) - padding.length;
  }
  return total;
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
