import type { EditorImage, ImagePolicy } from "../../../platform/tauri/bindings";

/**
 * What an image in a reopened draft shows (the editor's image node view):
 * - `show`: the image, from `src`. Only an image carried in the email
 *   (`data:`, `cid:`), or a remote one the rule allows, from the address
 *   Rust gave for it (HTTPS, as the reader loads it).
 * - `placeholder`: a box with `label` (its alt text, or the site it comes
 *   from) in the image's place. Nothing is fetched; the image stays in the
 *   email and is sent with it.
 * - `none`: a known tracker; nothing at all.
 *
 * Until Rust has sorted the address (`kind` undefined) or the rule is known
 * (`allows` undefined), a remote image is a placeholder: nothing loads on
 * a guess.
 */
export type ImageView =
  | { kind: "show"; src: string }
  | { kind: "placeholder"; label: string }
  | { kind: "none" };

export function allowsImages(policy: ImagePolicy): boolean {
  return policy === "loadedByDefault" || policy === "loadedForSender";
}

/** A `data:` address: carried in the email, and never fetched. */
export function isDataAddress(src: string): boolean {
  return /^\s*data:/i.test(src);
}

function placeholderLabel(src: string, alt: string | null): string {
  const text = alt?.trim();
  if (text) return text;
  try {
    const host = new URL(src.trim(), "https://placeholder.invalid").host;
    if (host && host !== "placeholder.invalid") return host;
  } catch {
    // Not an address: just "Image".
  }
  return "Image";
}

export function imageView(
  src: string,
  alt: string | null,
  kind: EditorImage | undefined,
  allows: boolean | undefined,
): ImageView {
  if (isDataAddress(src)) return { kind: "show", src };
  if (kind?.kind === "tracker") return { kind: "none" };
  if (kind?.kind === "embedded") return { kind: "show", src };
  if (kind?.kind === "remote" && allows === true) return { kind: "show", src: kind.url };
  return { kind: "placeholder", label: placeholderLabel(src, alt) };
}

/** What the images in a draft add up to, for its notice. */
export type ImageCounts = { hidden: number; shown: number; trackers: number };

/**
 * Counts the draft's images for its notice: remote images shown, remote
 * images the rule hides, and trackers. Local or unknown addresses never
 * load, whatever the rule (the reader removes them without a word), so
 * they aren't counted: the notice's Load images or Show here couldn't
 * bring them back. Embedded images are the person's own and aren't
 * counted; one still being sorted isn't counted yet.
 */
export function countImages(
  images: Iterable<{ kind: EditorImage | undefined; view: ImageView }>,
): ImageCounts {
  const counts = { hidden: 0, shown: 0, trackers: 0 };
  for (const { kind, view } of images) {
    if (kind?.kind === "tracker") counts.trackers++;
    else if (kind?.kind !== "remote") continue;
    else if (view.kind === "show") counts.shown++;
    else counts.hidden++;
  }
  return counts;
}

/** A reopened draft that forwards rather than answers (its subject says). */
export function isForwardSubject(subject: string): boolean {
  return /^\s*(fwd?|fw)\s*:/i.test(subject);
}
