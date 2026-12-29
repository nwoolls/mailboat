import { useEffect, useRef } from "react";
import type { MenuAnchor } from "../../../shared/ui/Menu";
import { pickerPlace } from "../model/labelPicker";

/**
 * Shows, places and dismisses a picker (the label picker, Move to):
 * a manual popover in the top layer, like `Menu`, but one that keeps focus
 * in its search field. It stays open while the window is resized, so it
 * moves then: with the button it opened from (`follow`), and always back
 * inside the window, as it does when it grows. `trigger`: the button it
 * opened from, when that button's own click closes it, as in `Menu`.
 */
export function usePickerPopover(
  anchor: MenuAnchor,
  follow: (() => MenuAnchor | null) | undefined,
  onClose: () => void,
  trigger?: Element | null,
) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const followNow = useRef(follow);
  useEffect(() => {
    close.current = onClose;
    followNow.current = follow;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showPopover();
    // Opened from an email low in the reader, it moves up until it fits
    // (its height is at most 70% of the window).
    const place = (to: MenuAnchor) => {
      const { left, top } = pickerPlace(
        to,
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      );
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
    };
    place(anchor);
    // Its button can move while it's open: a resize, then the toolbar
    // measuring itself and moving Labels into More or back out, and the
    // layout around it settling, each a frame or more later. A fixed number
    // of frames after a resize wasn't always enough on a busy machine, so
    // while it's open it checks its button every frame and moves only when
    // the button has.
    let last = anchor;
    let frame = 0;
    const track = () => {
      const next = followNow.current?.();
      if (next && (next.x !== last.x || next.y !== last.y || next.align !== last.align)) {
        last = next;
        place(last);
      }
      frame = requestAnimationFrame(track);
    };
    if (followNow.current) frame = requestAnimationFrame(track);
    // The window's own size counts too (it keeps the picker inside), and so
    // does the picker's: it grows when labels arrive or a filter is
    // cleared, with its button standing still.
    const onResize = () => place(last);
    const grown = new ResizeObserver(onResize);
    grown.observe(el);
    const onPointerDown = (e: PointerEvent) => {
      const inside =
        e.target instanceof Node && [el, trigger].some((n) => n?.contains(e.target as Node));
      if (!inside) close.current();
    };
    const onBlur = () => close.current();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      grown.disconnect();
      cancelAnimationFrame(frame);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [anchor, trigger]);
  return ref;
}
