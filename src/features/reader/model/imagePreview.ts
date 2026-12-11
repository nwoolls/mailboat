import type { Platform } from "../../../shared/lib/platform";
import { SAVABLE } from "./emailMenu";

/**
 * Clicking a large image in an email shows it in Quick Look.
 *
 * Nothing runs inside an email's frame, not even the app's own listeners,
 * so the app never hears the click. A link is heard: its address is asked
 * of the app (`mail::links`). So each image that may be previewed is
 * wrapped in a link to the app's image address, carrying a number the
 * page keeps for that image; the app passes the number back
 * (`EmailImageClickEvent`) and the page previews the image. The link takes
 * no room (`display: contents`), so the email's layout stays as it was.
 */

/** Smaller than this, either way, is an icon, a logo or a spacer. */
export const MIN_PREVIEW_SIDE = 64;

/** Images that already open something, or that a link would break. */
function excluded(img: HTMLImageElement): boolean {
  return (
    img.closest("a[href]") !== null ||
    img.hasAttribute("usemap") ||
    img.parentElement?.localName === "picture"
  );
}

/**
 * Whether a click on `img` should preview it: an image the app can load
 * again (`SAVABLE`; a blocked one has no address), shown at least
 * `MIN_PREVIEW_SIDE` pixels each way, and not inside a link, which a click
 * still follows.
 */
export function previewable(img: HTMLImageElement, width: number, height: number): boolean {
  return (
    SAVABLE.test(img.getAttribute("src") ?? "") &&
    width >= MIN_PREVIEW_SIDE &&
    height >= MIN_PREVIEW_SIDE &&
    !excluded(img)
  );
}

/** The app's image address for image number `id`; see `mail::links::IMAGE_PATH`. */
export function emailImageHref(id: number, platform: Platform): string {
  const base = platform === "windows" ? "http://email-link.localhost" : "email-link://localhost";
  return `${base}/image?i=${id}`;
}

const images = new Map<number, WeakRef<HTMLImageElement>>();
let lastId = 0;

/** The image numbered `id`, while it's still on screen. */
export function imageById(id: number): HTMLImageElement | null {
  const img = images.get(id)?.deref();
  return img?.isConnected ? img : null;
}

/**
 * What a style sheet in the email could change about how an image looks.
 * Wrapping it in a link can stop a rule from matching (`td > img`), so
 * these are compared before and after.
 */
const SIDES = ["top", "right", "bottom", "left"];
const LOOKS = [
  "display",
  "width",
  "height",
  "max-width",
  "float",
  "vertical-align",
  "position",
  "opacity",
  "object-fit",
  "visibility",
  // Each side, since a shorthand reads as "" when the sides differ.
  ...SIDES.flatMap((side) => [
    `margin-${side}`,
    `padding-${side}`,
    `border-${side}-width`,
    `border-${side}-style`,
    `border-${side}-color`,
  ]),
];

function looks(img: HTMLImageElement): string {
  const style = img.ownerDocument.defaultView?.getComputedStyle(img);
  return style ? LOOKS.map((name) => style.getPropertyValue(name)).join("|") : "";
}

/** Images a link would change the look of, never wrapped again. */
const unwrappable = new WeakSet<HTMLImageElement>();

/**
 * Wraps each image in `doc` that may be previewed (`previewable`, measured
 * as it's shown now) in a link to the app's image address. Run again as
 * images load and the email resizes: an image is wrapped once, and one
 * hidden now (in a folded quote) is wrapped once it shows. An image the
 * link would change the look of (`LOOKS`) is put back as it was and stays
 * unclickable.
 */
export function linkPreviewableImages(doc: Document, platform: Platform): void {
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    if (unwrappable.has(img) || !previewable(img, img.offsetWidth, img.offsetHeight)) continue;
    const before = looks(img);
    const link = doc.createElement("a");
    link.style.display = "contents";
    img.replaceWith(link);
    link.append(img);
    if (looks(img) !== before) {
      link.replaceWith(img);
      unwrappable.add(img);
      continue;
    }
    if (images.size > 1000)
      for (const [id, ref] of images) if (!ref.deref()?.isConnected) images.delete(id);
    const id = ++lastId;
    images.set(id, new WeakRef(img));
    link.setAttribute("href", emailImageHref(id, platform));
    img.style.cursor = "zoom-in";
  }
}
