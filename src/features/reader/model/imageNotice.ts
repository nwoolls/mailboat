import type { ImagePolicy, ImageSender } from "../../../platform/tauri/bindings";

/**
 * The line about an email's remote images: above it in the reader, inside
 * a reply's or forward's quote, and above a reopened draft. `quiet` notices
 * (images loaded) are plain small text; the rest are the tinted bar.
 */
export type ImageNotice = {
  text: string;
  /**
   * `sender`: saves a per-sender choice (`allow` true loads, false blocks),
   * with the sender's address in `hint` (a tooltip) to keep the line short.
   * `here`: there's no sender to remember (a draft whose email isn't on
   * this computer), so it shows the images in this draft only; offered
   * only where that can be done (`showHere`).
   */
  action:
    | { kind: "sender"; label: string; hint: string; allow: boolean }
    | { kind: "here"; label: string; hint: string }
    | null;
  quiet: boolean;
};

/**
 * Which email the notice is about, as the reader of the line sees it: the
 * one it sits on (the reader, a quote), or the one a draft answers or
 * forwards, which isn't on screen beside it.
 */
export type NoticeSubject = "this" | "answering" | "forwarding";

export type ImageCounts = {
  imagePolicy: ImagePolicy;
  blockedImages: number;
  loadedImages: number;
  trackersRemoved: number;
  /** Whom the rule is about; null when the default in Settings decided. */
  sender: ImageSender | null;
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ");

const SUBJECT: Record<NoticeSubject, string> = {
  this: "this email",
  answering: "the email you're answering",
  forwarding: "the email you're forwarding",
};

/** Why images are hidden, after "2 images hidden". */
function why(m: ImageCounts, subject: NoticeSubject): string {
  const who = m.sender ? m.sender.name || m.sender.email : null;
  switch (m.imagePolicy) {
    case "blockedInSpam":
      return `: ${SUBJECT[subject]} is in Spam`;
    case "blockedInTrash":
      return `: ${SUBJECT[subject]} is in Trash`;
    case "blockedForSender":
      return who ? `: you blocked images from ${who}` : "";
    case "blockedNotWrittenTo":
      return who ? `: you haven't written to ${who}` : " by your Viewing setting";
    case "blockedUntilShown":
      // A quote's email gone from this computer; a draft's never found
      // (Show here, in its bar).
      return subject === "this"
        ? ": this email is no longer on this computer"
        : ` until you show ${m.blockedImages === 1 ? "it" : "them"}`;
    case "blockedByDefault":
    case "loadedByDefault":
    case "loadedForSender":
      return " by your Viewing setting";
  }
}

export function imageNotice(
  m: ImageCounts,
  subject: NoticeSubject = "this",
  { showHere = false } = {},
): ImageNotice | null {
  const trackers = m.trackersRemoved > 0 ? `${plural(m.trackersRemoved, "tracker")} removed` : null;

  switch (m.imagePolicy) {
    case "loadedByDefault":
    case "loadedForSender":
      if (m.loadedImages === 0 && !trackers) return null;
      return {
        text: join(m.loadedImages > 0 ? "Images shown" : null, trackers),
        action:
          m.loadedImages > 0 && m.sender
            ? {
                kind: "sender",
                label: "Block images",
                hint: `Block images from ${m.sender.email}`,
                allow: false,
              }
            : null,
        quiet: true,
      };
    case "blockedForSender":
    case "blockedByDefault":
    case "blockedNotWrittenTo":
    case "blockedUntilShown":
    case "blockedInTrash":
    case "blockedInSpam": {
      if (m.blockedImages === 0 && !trackers) return null;
      const hidden =
        m.blockedImages > 0 ? `${plural(m.blockedImages, "image")} hidden${why(m, subject)}` : null;
      // Spam never loads images, even for a sender you trust: addresses
      // there are often forged.
      const offer = m.imagePolicy !== "blockedInSpam" && m.blockedImages > 0;
      return {
        text: join(hidden, trackers),
        action: !offer
          ? null
          : m.sender
            ? {
                kind: "sender",
                label: "Load images",
                hint: `Load images from ${m.sender.email}`,
                allow: true,
              }
            : showHere
              ? { kind: "here", label: "Show here", hint: "Show the images in this draft" }
              : null,
        quiet: false,
      };
    }
  }
}
