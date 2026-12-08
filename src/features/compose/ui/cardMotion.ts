import { useLayoutEffect, type RefObject } from "react";
import {
  type Box,
  CARD_MOTION_EASE as EASE,
  cornerTab,
  motionMs,
  shrinkOnto,
} from "../model/cardMotion";

/** The tab each card was restored from, until the card is drawn. */
const restoredFrom = new Map<number, Box>();

/** Stops a card's shrink still playing, removing its copy. */
const shrinking = new Map<number, () => void>();

function stopShrinking(id: number) {
  shrinking.get(id)?.();
}

function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function box(r: DOMRect): Box {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/** Called as a tab is clicked, so the card can grow out of it. */
export function restoringFrom(id: number, tab: Element) {
  // Restored before it landed: the copy goes, so only the card shows.
  stopShrinking(id);
  restoredFrom.set(id, box(tab.getBoundingClientRect()));
}

/** On the card's first draw: grows it out of the tab it was restored from. */
export function useGrowFromTab(ref: RefObject<HTMLElement | null>, id: number) {
  useLayoutEffect(() => {
    const tab = restoredFrom.get(id);
    restoredFrom.delete(id);
    const el = ref.current;
    if (!tab || !el || reducedMotion()) return;
    // Its layout box: the opening fade's offset isn't part of where it rests.
    const card = {
      left: el.offsetLeft,
      top: el.offsetTop,
      width: el.offsetWidth,
      height: el.offsetHeight,
    };
    const duration = motionMs(card, tab);
    el.animate(
      [
        { transformOrigin: "0 0", transform: shrinkOnto(card, tab) },
        { transformOrigin: "0 0", transform: "none" },
      ],
      { duration, easing: EASE },
    );
    // Solid early, so it reads as the tab growing, not a new card fading in.
    el.animate([{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 1 }], duration);
  }, [ref, id]);
}

/**
 * Shrinks the card into its tab as it's minimized. The card itself goes at
 * once (the tab takes over, and nothing in it keeps running), so a still
 * copy of it plays the shrink, then is removed.
 */
export function shrinkToTab(id: number) {
  const el = document.querySelector<HTMLElement>(`[data-compose-card="${id}"]`);
  if (!el || reducedMotion()) return;
  stopShrinking(id);
  const card = box(el.getBoundingClientRect());
  const ghost = el.cloneNode(true) as HTMLElement;
  for (const withId of ghost.querySelectorAll("[id]")) withId.removeAttribute("id");
  // A copied frame (a signature or a quoted email) would load its document
  // again, remote images and all: a blank box of the same size stands in.
  const frames = el.querySelectorAll("iframe");
  ghost.querySelectorAll("iframe").forEach((copy, i) => {
    const r = frames[i]?.getBoundingClientRect();
    const blank = document.createElement("div");
    blank.className = copy.className;
    blank.style.height = `${r?.height ?? 0}px`;
    copy.replaceWith(blank);
  });
  ghost.removeAttribute("data-compose-card");
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    left: `${card.left}px`,
    top: `${card.top}px`,
    width: `${card.width}px`,
    height: `${card.height}px`,
    animation: "none",
    transition: "none",
    pointerEvents: "none",
  });
  ghost.dataset.composeGhost = "";
  document.body.append(ghost);
  let shrink: Animation | undefined;
  const done = () => {
    cancelAnimationFrame(frame);
    ghost.remove();
    if (shrinking.get(id) === stop) shrinking.delete(id);
  };
  const stop = () => {
    if (shrink) shrink.cancel();
    else done();
  };
  shrinking.set(id, stop);
  // The tab is drawn with the next frame; land on it, wherever it is.
  const frame = requestAnimationFrame(() => {
    const tabEl = document.querySelector<HTMLElement>(`[data-compose-tab="${id}"]`);
    // The tab's own opening (rising in) would move the spot to land on.
    for (const a of tabEl?.getAnimations() ?? []) a.cancel();
    const tab = tabEl
      ? box(tabEl.getBoundingClientRect())
      : cornerTab({ width: window.innerWidth, height: window.innerHeight });
    const duration = motionMs(card, tab);
    shrink = ghost.animate(
      [
        { transformOrigin: "0 0", transform: "none" },
        { transformOrigin: "0 0", transform: shrinkOnto(card, tab) },
      ],
      { duration, easing: EASE, fill: "forwards" },
    );
    // Solid most of the way, then the copy fades out as the tab fades in.
    ghost.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], {
      duration,
      fill: "forwards",
    });
    tabEl?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], duration);
    shrink.addEventListener("finish", done);
    shrink.addEventListener("cancel", done);
  });
}
