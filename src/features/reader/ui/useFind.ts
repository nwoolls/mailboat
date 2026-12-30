import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { MessageId, OpenedMessage } from "../../../platform/tauri/bindings";
import { keys, openedMessageQuery } from "../../../shared/lib/queries";
import { READER_TAKEN_EVENT } from "../../../shared/lib/replyFollow";
import { EMAIL_LOADING_ATTR } from "../model/emailLoading";
import {
  type Counts,
  type EmailText,
  emailText,
  findMatches,
  firstMatch,
  matchRanges,
  type Place,
  stepMatch,
} from "../model/find";
import { endHold } from "./readerKeys";

/** How long a match is kept in view once its email is in: past the 200ms fold animation. */
const HOLD_MS = 350;
/** Room above a match, where the bar is, and below it. */
const ROOM = { top: 64, bottom: 12 };

/**
 * The marks, painted with the CSS Custom Highlight API: the email's own
 * elements are never touched, so nothing in it moves and a copy or a reply's
 * quote never has them.
 */
const MARKS = "found";
const CURRENT = "found-current";
const STYLE = `::highlight(${MARKS}){background-color:#ffe27a;color:#1d1d20;-webkit-text-fill-color:#1d1d20}
::highlight(${CURRENT}){background-color:#ff9f2e;color:#1d1d20;-webkit-text-fill-color:#1d1d20}`;

/** The documents given the marks' colors. */
const styled = new WeakSet<Document>();

type FrameWindow = Window & typeof globalThis;

/** An open email's frame, once its own document is in it. */
function frameOf(reader: HTMLElement | null, email: MessageId): HTMLIFrameElement | null {
  const frame = reader?.querySelector<HTMLIFrameElement>(`iframe[data-message-id="${email}"]`);
  const doc = frame?.contentDocument;
  return frame && doc?.URL === "about:srcdoc" && doc.readyState !== "loading" ? frame : null;
}

function paint(frame: HTMLIFrameElement, ranges: Range[], current: number | null) {
  const view = frame.contentWindow as FrameWindow | null;
  if (!view) return;
  const now = current === null ? undefined : ranges[current];
  const marks = view.CSS?.highlights;
  if (!marks) {
    // macOS before 14.2 can't paint marks: the match is selected instead.
    const selection = view.getSelection();
    selection?.removeAllRanges();
    if (now) selection?.addRange(now.cloneRange());
    return;
  }
  marks.delete(MARKS);
  marks.delete(CURRENT);
  if (ranges.length === 0) return;
  const doc = view.document;
  if (!styled.has(doc)) {
    styled.add(doc);
    const style = doc.createElement("style");
    style.textContent = STYLE;
    doc.head.append(style);
  }
  marks.set(MARKS, new view.Highlight(...ranges.filter((r) => r !== now)));
  if (now) marks.set(CURRENT, new view.Highlight(now));
}

/** Brings a match into view, if it isn't: a third of the way down the reader. */
function bringIntoView(reader: HTMLElement, frame: HTMLIFrameElement, range: Range) {
  // An email wider than the reader, or a part of it, scrolls sideways.
  for (let el = range.startContainer.parentElement; el; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue;
    const at = range.getBoundingClientRect();
    const page = el === frame.contentDocument?.scrollingElement;
    const left = page ? 0 : el.getBoundingClientRect().left;
    if (at.left < left || at.right > left + el.clientWidth)
      el.scrollLeft += at.left - left - el.clientWidth / 3;
  }
  const box = range.getBoundingClientRect();
  // Settings → Text size zooms the email's root. Web views from before
  // `currentCSSZoom` give places in it as if it weren't zoomed.
  const root = frame.contentDocument!.documentElement;
  const known = (root as { currentCSSZoom?: number }).currentCSSZoom !== undefined;
  const zoom = known ? 1 : Number(root.style.zoom) || 1;
  const view = reader.getBoundingClientRect();
  const back = reader.querySelector(".reader-back")?.getBoundingClientRect().height ?? 0;
  // The Reply buttons, or a reply's Send, stay over the reader's bottom.
  const foot = reader.querySelector(".reader-foot")?.getBoundingClientRect().top ?? view.bottom;
  const bottom = Math.min(view.bottom, foot) - ROOM.bottom;
  const top = frame.getBoundingClientRect().top + box.top * zoom;
  if (top >= view.top + back + ROOM.top && top + box.height * zoom <= bottom) return;
  const by = top - view.top - Math.max(back + ROOM.top, view.height / 3);
  // A reply sticking to the end, or an arrow's scroll, lets go first.
  reader.dispatchEvent(new Event(READER_TAKEN_EVENT));
  endHold();
  reader.scrollTo({ top: reader.scrollTop + by, behavior: "instant" });
}

/**
 * Finds text in the conversation's emails and marks it (⌘F, `FindBar`).
 * An email that was opened is searched in its frame, from outside: no
 * script runs there. One that wasn't is searched in the same document
 * without showing it, so none of its images load until a step opens it.
 */
export function useFind({
  readerRef,
  finding,
  emails,
  open,
  onOpen,
}: {
  readerRef: RefObject<HTMLElement | null>;
  finding: boolean;
  /** The emails shown, in order. */
  emails: MessageId[];
  open: ReadonlySet<MessageId>;
  onOpen: (email: MessageId) => void;
}) {
  const qc = useQueryClient();
  const [found, setFound] = useState<{
    query: string;
    counts: Counts;
    at: Place | null;
    /** Emails are still on their way, so there may be more matches. */
    reading: boolean;
  }>({ query: "", counts: [], at: null, reading: false });
  // What the listeners and loads below work from.
  const now = useRef({ emails, open, onOpen, query: "", at: null as Place | null, reading: 0 });
  useEffect(() => {
    Object.assign(now.current, { emails, open, onOpen });
  });
  const closedText = useRef(new Map<MessageId, { document: string; text: EmailText }>());
  const ranges = useRef(new Map<MessageId, Range[]>());
  const showing = useRef<(() => void) | null>(null);

  const textOf = (email: MessageId): EmailText | null => {
    const doc = frameOf(readerRef.current, email)?.contentDocument;
    if (doc) return emailText(doc);
    const document = qc.getQueryData<OpenedMessage>(keys.message(email))?.document;
    if (document === undefined) return null;
    const kept = closedText.current.get(email);
    if (kept?.document === document) return kept.text;
    const text = emailText(new DOMParser().parseFromString(document, "text/html"));
    closedText.current.set(email, { document, text });
    return text;
  };

  const paintAll = () => {
    const { at } = now.current;
    for (const email of now.current.emails) {
      const frame = frameOf(readerRef.current, email);
      if (frame)
        paint(frame, ranges.current.get(email) ?? [], at?.email === email ? at.index : null);
    }
  };

  /**
   * Keeps the picked match in view until its email has loaded and finished
   * opening. A hand on the scroll ends it.
   */
  const show = () => {
    showing.current?.();
    let frameId = 0;
    let until = Number.POSITIVE_INFINITY;
    const inputs = ["wheel", "touchstart", "pointerdown"] as const;
    const stop = () => {
      cancelAnimationFrame(frameId);
      for (const type of inputs) window.removeEventListener(type, stop, { capture: true });
      showing.current = null;
    };
    const tick = () => {
      const reader = readerRef.current;
      const { at } = now.current;
      const frame = at && frameOf(reader, at.email);
      const range = at && ranges.current.get(at.email)?.[at.index];
      const ready =
        frame && range?.startContainer.isConnected && !frame.closest(`[${EMAIL_LOADING_ATTR}]`);
      if (reader && ready) {
        // In a part of the email folded away (`<details>`): unfolded.
        for (
          let el = range.startContainer.parentElement?.closest("details");
          el;
          el = el.parentElement?.closest("details")
        )
          el.open = true;
        bringIntoView(reader, frame, range);
        until = Math.min(until, performance.now() + HOLD_MS);
      }
      if (performance.now() < until) frameId = requestAnimationFrame(tick);
      else stop();
    };
    for (const type of inputs)
      window.addEventListener(type, stop, { capture: true, passive: true });
    showing.current = stop;
    frameId = requestAnimationFrame(tick);
  };

  /** Searches every email again; `restart` for new text, from its first match. */
  const search = (restart: boolean) => {
    const s = now.current;
    const counts = s.emails.map((email) => {
      const text = s.query.trim() ? textOf(email) : null;
      const matches = text ? findMatches(text.text, s.query) : [];
      // Ranges only for what's on screen: a closed email has nothing to mark.
      const live = text !== null && text !== closedText.current.get(email)?.text;
      ranges.current.set(email, live ? matchRanges(text, matches) : []);
      return [email, matches.length] as const;
    });
    const before = s.at;
    if (restart) s.at = null;
    // The picked match went with its email, or was only in text the email
    // hides once it's drawn: on to the next.
    const n = s.at ? (counts.find(([email]) => email === s.at!.email)?.[1] ?? 0) : 0;
    if (s.at && s.at.index >= n) pick(stepMatch(counts, s.at, 1));
    s.at ??= firstMatch(counts, s.open);
    setFound({ query: s.query, counts, at: s.at, reading: s.reading > 0 });
    paintAll();
    if (s.at && (restart || s.at !== before)) show();
    if (!s.at) showing.current?.();
  };

  const pick = (at: Place | null) => {
    now.current.at = at;
    if (at && !now.current.open.has(at.email)) now.current.onOpen(at.email);
  };

  const step = (by: 1 | -1) => {
    const at = stepMatch(found.counts, now.current.at, by);
    if (!at) return;
    pick(at);
    setFound((f) => ({ ...f, at }));
    paintAll();
    show();
  };

  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });

  // While the bar is open: every email's text is read (from this computer,
  // or Gmail for one not downloaded yet), and the search runs again as each
  // arrives, or as an email is drawn or drawn anew (its colors changed).
  const listed = emails.join();
  useEffect(() => {
    if (!finding) return;
    const reader = readerRef.current;
    const s = now.current;
    let frameId = 0;
    let over = false;
    const again = () => {
      cancelAnimationFrame(frameId);
      if (!over) frameId = requestAnimationFrame(() => searchRef.current(false));
    };
    const onLoad = (e: Event) => {
      if (e.target instanceof HTMLIFrameElement) again();
    };
    reader?.addEventListener("load", onLoad, { capture: true });
    const ids = listed ? listed.split(",").map((id) => Number(id) as MessageId) : [];
    s.reading = ids.length;
    for (const id of ids)
      void qc
        .fetchQuery({ ...openedMessageQuery(qc, id), staleTime: Infinity })
        // One that can't be had (offline) is left out of the search.
        .catch(() => undefined)
        .finally(() => {
          if (over) return;
          s.reading--;
          again();
        });
    again();
    return () => {
      over = true;
      cancelAnimationFrame(frameId);
      reader?.removeEventListener("load", onLoad, { capture: true });
    };
  }, [finding, listed, qc, readerRef]);

  // Closed: the marks go. The text stays, for the next ⌘F.
  useEffect(() => {
    if (!finding) return;
    const reader = readerRef.current;
    const marked = ranges.current;
    return () => {
      showing.current?.();
      for (const email of marked.keys()) {
        const frame = frameOf(reader, email);
        if (frame) paint(frame, [], null);
      }
      marked.clear();
    };
  }, [finding, readerRef]);

  return {
    ...found,
    setQuery: (query: string) => {
      now.current.query = query;
      search(true);
    },
    step,
    /** How many matches an email has (the chip on a closed one). */
    countIn: (email: MessageId) =>
      finding ? (found.counts.find(([id]) => id === email)?.[1] ?? 0) : 0,
  };
}

export type Find = ReturnType<typeof useFind>;
