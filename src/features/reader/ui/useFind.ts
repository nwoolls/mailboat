import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { MessageId } from "../../../platform/tauri/bindings";
import { keys, searchDocumentQuery } from "../../../shared/lib/queries";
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

const FIND_STEP_EVENT = "reader:find-step";

/** Goes to the next or previous match, if Find is open (⌘G, `Shell`). */
export function stepFind(by: 1 | -1) {
  window.dispatchEvent(new CustomEvent<1 | -1>(FIND_STEP_EVENT, { detail: by }));
}

/** How long a match is kept in view once its email is in: past the 200ms fold animation. */
const HOLD_MS = 350;
/** How long it's waited for after its email arrives, before giving up. */
const WAIT_MS = 3000;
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

/** The selections made in place of a mark, to take away only those. */
const selected = new WeakMap<Document, Range>();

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
    if (!selection) return;
    const ours = selected.get(view.document);
    const there = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const same =
      ours &&
      there &&
      there.compareBoundaryPoints(Range.START_TO_START, ours) === 0 &&
      there.compareBoundaryPoints(Range.END_TO_END, ours) === 0;
    selected.delete(view.document);
    if (now || same) selection.removeAllRanges();
    if (!now) return;
    selection.addRange(now.cloneRange());
    selected.set(view.document, now);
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
 * script runs there. One that wasn't is searched in its document without
 * showing it (`searchDocumentQuery`), so none of its images are fetched
 * until a step opens it.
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
  const now = useRef({
    emails,
    open,
    onOpen,
    query: "",
    counts: [] as Counts,
    at: null as Place | null,
    /** Which way the last step went. */
    by: 1 as 1 | -1,
    /** The picked match hasn't been brought into view yet. */
    waiting: false,
    reading: 0,
  });
  useEffect(() => {
    Object.assign(now.current, { emails, open, onOpen });
  });
  // Kept between keys pressed: reading a long email's styles takes a while.
  const openText = useRef(new WeakMap<Document, { width: number; text: EmailText }>());
  const closedText = useRef(new Map<MessageId, { document: string; text: EmailText }>());
  const ranges = useRef(new Map<MessageId, Range[]>());
  const showing = useRef<(() => void) | null>(null);

  const openTextOf = (email: MessageId): EmailText | null => {
    const frame = frameOf(readerRef.current, email);
    const doc = frame?.contentDocument;
    if (!doc) return null;
    // An email may show other parts at another width.
    const width = frame.clientWidth;
    const kept = openText.current.get(doc);
    if (kept?.width === width && doc.readyState === "complete") return kept.text;
    const text = emailText(doc);
    openText.current.set(doc, { width, text });
    return text;
  };

  const closedTextOf = (email: MessageId): EmailText | null => {
    const document = qc.getQueryData<string>(keys.searchDocument(email));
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
   * opening. A hand on the scroll ends it. An email that takes longer than
   * `WAIT_MS` starts it again when it arrives (`search`).
   */
  const show = () => {
    showing.current?.();
    now.current.waiting = true;
    let frameId = 0;
    let until = performance.now() + WAIT_MS;
    let held = false;
    const inputs = ["wheel", "touchstart", "pointerdown"] as const;
    const stop = () => {
      cancelAnimationFrame(frameId);
      for (const type of inputs) window.removeEventListener(type, byHand, { capture: true });
      showing.current = null;
    };
    const byHand = () => {
      now.current.waiting = false;
      stop();
    };
    const tick = () => {
      const reader = readerRef.current;
      const { at } = now.current;
      const frame = at && now.current.open.has(at.email) ? frameOf(reader, at.email) : null;
      const range = at && ranges.current.get(at.email)?.[at.index];
      const ready =
        frame &&
        range?.startContainer.ownerDocument === frame.contentDocument &&
        !frame.closest(`[${EMAIL_LOADING_ATTR}]`);
      if (reader && ready) {
        // In a part of the email folded away (`<details>`): unfolded.
        for (
          let el = range.startContainer.parentElement?.closest("details");
          el;
          el = el.parentElement?.closest("details")
        )
          el.open = true;
        bringIntoView(reader, frame, range);
        now.current.waiting = false;
        if (!held) until = performance.now() + HOLD_MS;
        held = true;
      }
      if (performance.now() < until) frameId = requestAnimationFrame(tick);
      else stop();
    };
    for (const type of inputs)
      window.addEventListener(type, byHand, { capture: true, passive: true });
    showing.current = stop;
    frameId = requestAnimationFrame(tick);
  };

  /** Searches every email again; `restart` for new text, from its first match. */
  const search = (restart: boolean) => {
    const s = now.current;
    const typed = s.query.trim() !== "";
    s.counts = s.emails.map((email) => {
      const drawn = typed ? openTextOf(email) : null;
      const text = drawn ?? (typed ? closedTextOf(email) : null);
      const matches = text ? findMatches(text.text, s.query) : [];
      // One not drawn has nothing to mark.
      ranges.current.set(email, drawn ? matchRanges(drawn, matches) : []);
      return [email, matches.length] as const;
    });
    const before = s.at;
    if (restart) s.at = null;
    // The picked match went with its email, or was only in text the email
    // hides once it's drawn: on to the next, the way the last step went.
    const n = s.at ? (s.counts.find(([email]) => email === s.at!.email)?.[1] ?? 0) : 0;
    if (s.at && s.at.index >= n) pick(stepMatch(s.counts, s.at, s.by));
    s.at ??= firstMatch(s.counts, s.open);
    setFound({ query: s.query, counts: s.counts, at: s.at, reading: s.reading > 0 });
    paintAll();
    if (!s.at) {
      s.waiting = false;
      showing.current?.();
    } else if (restart || s.at !== before || s.waiting) show();
  };

  const pick = (at: Place | null) => {
    now.current.at = at;
    if (at && !now.current.open.has(at.email)) now.current.onOpen(at.email);
  };

  const step = (by: 1 | -1) => {
    const at = stepMatch(now.current.counts, now.current.at, by);
    if (!at) return;
    now.current.by = by;
    pick(at);
    setFound((f) => ({ ...f, at }));
    paintAll();
    show();
  };

  // ⌘G and ⇧⌘G, from anywhere in the app.
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  });
  useEffect(() => {
    if (!finding) return;
    const onStep = (e: Event) => stepRef.current((e as CustomEvent<1 | -1>).detail);
    window.addEventListener(FIND_STEP_EVENT, onStep);
    return () => window.removeEventListener(FIND_STEP_EVENT, onStep);
  }, [finding]);

  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });

  // Once there's text to find: every email's text is read (from this
  // computer, or Gmail for one not downloaded yet), and the search runs again
  // as each arrives, or as an email is drawn or drawn anew (its colors
  // changed).
  const listed = emails.join();
  const typed = found.query.trim() !== "";
  useEffect(() => {
    if (!finding || !typed) return;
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
        .fetchQuery(searchDocumentQuery(id))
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
  }, [finding, typed, listed, qc, readerRef]);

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
      // From nothing: the emails are about to be read (the effect above).
      if (query.trim() && !now.current.query.trim()) now.current.reading = emails.length;
      now.current.query = query;
      now.current.by = 1;
      search(true);
    },
    step,
    /** How many matches an email has (the chip on a closed one). */
    countIn: (email: MessageId) =>
      finding ? (found.counts.find(([id]) => id === email)?.[1] ?? 0) : 0,
  };
}

export type Find = ReturnType<typeof useFind>;
