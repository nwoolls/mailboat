import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { nextMenuIndex } from "../lib/menuNavigation";
import { MENU_MARGIN, menuTop } from "../lib/menuPlace";
import { ChevronIcon, type IconProps } from "./icons";
import { imeKey } from "../lib/platform";

/** A menu's items, plain or checkable, that can be highlighted. */
const ITEM = ":is([role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]):not(:disabled)";

/**
 * A menu's own items: those whose nearest menu is `menu`, so a submenu's
 * items (inside it in the page) aren't counted as the parent's.
 */
function ownItems(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return [...menu.querySelectorAll<HTMLElement>(ITEM)].filter(
    (item) => item.closest("[role=menu]") === menu,
  );
}

/**
 * What the arrow keys do in a menu: highlight the next or previous item and,
 * in a menu too tall for the window, scroll it into view. The first and last
 * items scroll all the way, so a heading above the first shows again.
 */
function stepItem(menu: HTMLElement | null, key: "ArrowDown" | "ArrowUp") {
  const list = ownItems(menu);
  const at = list.indexOf(document.activeElement as HTMLElement);
  const next = nextMenuIndex(at, list.length, key);
  const item = list[next];
  if (!menu || !item) return;
  item.focus({ preventScroll: true });
  // Every scroller around it: a menu can hold a scrolling list of its own.
  item.scrollIntoView({ block: "nearest" });
  if (next === 0) menu.scrollTop = 0;
  else if (next === list.length - 1) menu.scrollTop = menu.scrollHeight;
}

/** After a resize: the menu's highlighted item, back in view if it was cut off. */
function revealItem(menu: HTMLElement) {
  ownItems(menu)
    .find((item) => item === document.activeElement)
    ?.scrollIntoView({ block: "nearest" });
}

/** Never taller than the window: a longer menu scrolls. */
const FITS_WINDOW = "max-h-[calc(100vh-16px)] overflow-x-hidden overflow-y-auto overscroll-contain";

/**
 * Where a menu opens: below a point (the pointer, or a button's corner).
 * "end" lines the menu's right edge up with the point instead of its left.
 * `above`: where it ends instead, without room below (`menuTop`).
 */
export type MenuAnchor = { x: number; y: number; align?: "start" | "end"; above?: number };

/** An anchor just below a button, right edges aligned. */
export function anchorBelow(el: Element): MenuAnchor {
  const r = el.getBoundingClientRect();
  return { x: r.right, y: r.bottom + 4, align: "end" };
}

/**
 * A small pop-up menu. It sits in the browser's top layer (a manual
 * popover), so it floats above panels that clip their content. It closes
 * on Escape, on a press that starts outside it, or when the window loses
 * focus. As in macOS menus, nothing is highlighted until the pointer or
 * an arrow key picks an item.
 *
 * The browser's own "auto" popover closing wasn't used: it judges the
 * whole click, so a right-click that opened the menu closed it again
 * when the button came up.
 */
export function Menu({
  anchor,
  onClose,
  label,
  children,
  takeFocus = true,
  onPointerEnter,
  onPointerLeave,
  kind,
  trigger,
}: {
  anchor: MenuAnchor;
  onClose: () => void;
  label: string;
  children: React.ReactNode;
  /**
   * Whether the menu takes focus as it opens. A menu opened by hovering
   * (a person's card) leaves focus where it was until the pointer or the
   * keyboard goes into it.
   */
  takeFocus?: boolean;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  /** Marks this kind of menu in the page (`data-menu`), to find it there. */
  kind?: string;
  /**
   * The button that opened it, whose own click closes it again: a press
   * there isn't a press outside, or the menu would close on the press
   * and the click would open it again.
   */
  trigger?: Element | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The latest onClose, so the listeners below don't re-subscribe each render.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showPopover();
    const place = () => {
      // Sizes from offsetWidth/Height, which the pop-in scale doesn't affect.
      const width = el.offsetWidth;
      let left = anchor.align === "end" ? anchor.x - width : anchor.x;
      // Keep it inside the window when opened near an edge.
      if (left + width > window.innerWidth - MENU_MARGIN) left = anchor.x - width;
      // The window can have shrunk past the point it opened at.
      left = Math.min(left, window.innerWidth - MENU_MARGIN - width);
      el.style.left = `${Math.max(MENU_MARGIN, left)}px`;
      el.style.top = `${menuTop(anchor.y, el.offsetHeight, window.innerHeight, anchor.above)}px`;
    };
    place();
    const onResize = () => {
      place();
      revealItem(el);
    };
    // The menu itself takes focus, so keys reach it without highlighting
    // an item.
    if (takeFocus) el.focus();

    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return close.current();
      if (!el.contains(e.target) && !trigger?.contains(e.target)) close.current();
    };
    const onBlur = () => close.current();
    // Listeners start after this press, so the press that opened the menu
    // can't close it.
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [anchor, takeFocus, trigger]);

  // Where the pointer last was. WebKit also sends moves without movement when
  // the menu opens or scrolls under a still pointer; those mustn't take the
  // highlight from the arrow keys. A right-click's menu opens at the pointer.
  const pointer = useRef({ x: anchor.x, y: anchor.y });
  const onPointerMoveCapture = (e: React.PointerEvent) => {
    const { x, y } = pointer.current;
    if (e.clientX === x && e.clientY === y) e.stopPropagation();
    else keyed.current = false;
    pointer.current = { x: e.clientX, y: e.clientY };
  };
  // Whether the keyboard was used last, so a scroll is the arrow keys' own.
  const keyed = useRef(false);
  const onWheel = (e: React.WheelEvent) => {
    keyed.current = false;
    pointer.current = { x: e.clientX, y: e.clientY };
  };
  // Any other scroll (this menu's, a submenu's) highlights what it brings
  // under the pointer, or nothing over a line or a heading, so Return never
  // acts on an item scrolled out of view.
  const onScrollCapture = () => {
    if (keyed.current) return;
    const hit = document.elementFromPoint(pointer.current.x, pointer.current.y);
    if (!hit || !ref.current?.contains(hit)) return;
    const item = hit.closest<HTMLElement>(ITEM);
    if (item) item.focus({ preventScroll: true });
    else if (ref.current.contains(document.activeElement))
      hit.closest<HTMLElement>("[role=menu]")?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (imeKey(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    stepItem(ref.current, e.key);
  };

  return (
    <div
      ref={ref}
      popover="manual"
      role="menu"
      data-menu={kind}
      tabIndex={-1}
      aria-label={label}
      onKeyDown={onKeyDown}
      onPointerMoveCapture={onPointerMoveCapture}
      onWheel={onWheel}
      onScrollCapture={onScrollCapture}
      onKeyDownCapture={() => {
        keyed.current = true;
      }}
      // The pointer moves the highlight, so it and the keyboard never
      // highlight two different items. An item cut off at the edge doesn't
      // scroll into view, or the menu would move under the pointer.
      onPointerMove={(e) => {
        const item = (e.target as Element).closest<HTMLElement>(ITEM);
        if (item && item !== document.activeElement) item.focus({ preventScroll: true });
      }}
      onPointerEnter={onPointerEnter}
      // Back to the menu itself, so no item stays highlighted; only when
      // focus is in it, so a hover card never takes focus on its own.
      onPointerLeave={() => {
        if (ref.current?.contains(document.activeElement))
          ref.current.focus({ preventScroll: true });
        onPointerLeave?.();
      }}
      // Its width is capped, so a long item ("Block <a very long address>")
      // is cut off with "…" rather than stretching it across the window.
      className={`menu fixed m-0 max-w-80 min-w-52 rounded-lg p-1 text-[13px] font-normal text-content outline-none ${FITS_WINDOW}`}
      style={{ inset: "auto", left: anchor.x, top: anchor.y }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon: Icon,
  children,
  onSelect,
  danger,
  disabled,
  hint,
  checkable,
  checked,
}: {
  icon: (props: IconProps) => React.ReactNode;
  children: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** The key that does the same, shown faintly at the right. */
  hint?: string;
  /**
   * One of several choices ("radio") or an on/off switch ("checkbox"), so
   * assistive technology hears whether it's `checked`, not only a ✓ icon.
   */
  checkable?: "radio" | "checkbox";
  checked?: boolean;
}) {
  return (
    <button
      type="button"
      role={checkable ? `menuitem${checkable}` : "menuitem"}
      aria-checked={checkable ? (checked ?? false) : undefined}
      disabled={disabled}
      onClick={onSelect}
      className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left outline-none focus:bg-selection-strong disabled:opacity-40 ${
        danger ? "text-danger" : ""
      }`}
    >
      <Icon size={15} className={`shrink-0 ${danger ? "" : "text-content/60"}`} />
      {/* Cut off with "…" when too long; the whole text shows on hover. */}
      <span
        className="min-w-0 truncate"
        title={typeof children === "string" ? children : undefined}
      >
        {children}
      </span>
      {hint && (
        <kbd className="ml-auto shrink-0 pl-4 font-sans text-xs text-content/40">{hint}</kbd>
      )}
    </button>
  );
}

/** Non-interactive text at the top of a menu (e.g. whose menu it is). */
export function MenuHeader({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="truncate px-2 pt-1 pb-1.5 text-xs text-content/55"
      title={typeof children === "string" ? children : undefined}
    >
      {children}
    </div>
  );
}

export function MenuSeparator() {
  return <div role="separator" className="mx-1 my-1 h-px bg-stroke" />;
}

/**
 * An item that opens a submenu beside it, as in macOS menus: on hover (after
 * a moment), a click, or →. ← or Escape closes just the submenu and returns
 * to the item; picking something in it closes every menu (the caller's
 * `onSelect` does). Another item of the parent menu highlighted closes it,
 * after a moment, so the pointer can cross other items on its way to a
 * far corner of the submenu. The submenu sits inside the parent menu in
 * the page, so the parent's closing on an outside press, and its keys,
 * leave it alone.
 */
export function MenuSubmenu({
  icon: Icon,
  title,
  label,
  children,
}: {
  icon: (props: IconProps) => React.ReactNode;
  /** The item's text. */
  title: string;
  /** The submenu's accessible name. */
  label: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const item = useRef<HTMLButtonElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const hover = useRef(0);
  const leaving = useRef(0);
  // Focus goes into the submenu on opening by keyboard (or click).
  const focusFirst = useRef(false);
  useEffect(
    () => () => {
      window.clearTimeout(hover.current);
      window.clearTimeout(leaving.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const el = sub.current;
    const at = item.current;
    if (!open || !el || !at) return;
    el.showPopover();
    const place = () => {
      const r = at.getBoundingClientRect();
      // Beside the item, overlapping the parent's edge a little so the
      // pointer never crosses a gap; on the left if there's no room.
      let left = r.right - 4;
      if (left + el.offsetWidth > window.innerWidth - MENU_MARGIN)
        left = r.left - el.offsetWidth + 4;
      const top = Math.min(r.top - 5, window.innerHeight - MENU_MARGIN - el.offsetHeight);
      el.style.left = `${Math.max(MENU_MARGIN, left)}px`;
      el.style.top = `${Math.max(MENU_MARGIN, top)}px`;
    };
    place();
    // Its item moves when the parent menu scrolls, or is placed again after a
    // resize (the parent listens first, so it has moved by then).
    const parent = at.closest("[role=menu]");
    parent?.addEventListener("scroll", place);
    const onResize = () => {
      place();
      revealItem(el);
    };
    window.addEventListener("resize", onResize);
    // Opened by hover, focus stays on the item.
    if (focusFirst.current) ownItems(el)[0]?.focus();
    focusFirst.current = false;
    return () => {
      parent?.removeEventListener("scroll", place);
      window.removeEventListener("resize", onResize);
      if (el.matches(":popover-open")) el.hidePopover();
    };
  }, [open]);

  // While open: another item of the parent highlighted (by the pointer or
  // the keys, wherever focus was) closes it after a moment; coming back to
  // this item or into the submenu meanwhile keeps it.
  useEffect(() => {
    const parent = item.current?.closest<HTMLElement>("[role=menu]");
    if (!open || !parent) return;
    const onFocusIn = (e: FocusEvent) => {
      const to = e.target as HTMLElement;
      // Back on this item or into this submenu: it stays.
      if (to === item.current || sub.current?.contains(to)) {
        window.clearTimeout(leaving.current);
        leaving.current = 0;
        return;
      }
      // Any other item of the parent, or of a sibling's submenu (focus
      // can go straight into one): it goes, once, after a moment.
      if (!to.matches(ITEM) || !parent.contains(to) || leaving.current) return;
      leaving.current = window.setTimeout(() => {
        leaving.current = 0;
        setOpen(false);
      }, 250);
    };
    parent.addEventListener("focusin", onFocusIn);
    return () => {
      parent.removeEventListener("focusin", onFocusIn);
      window.clearTimeout(leaving.current);
    };
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) item.current?.focus();
  };
  // Into the submenu by keyboard: its first item, opening it if need be.
  const enter = () => {
    if (open) ownItems(sub.current)[0]?.focus();
    else {
      focusFirst.current = true;
      setOpen(true);
    }
  };

  return (
    <>
      <button
        ref={item}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={enter}
        onPointerEnter={() => {
          window.clearTimeout(hover.current);
          hover.current = window.setTimeout(() => setOpen(true), 150);
        }}
        onPointerLeave={() => window.clearTimeout(hover.current)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            enter();
          } else if (e.key === "Escape" && open) {
            // Only the submenu, as from inside it.
            e.preventDefault();
            e.stopPropagation();
            close(true);
          }
        }}
        className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left outline-none focus:bg-selection-strong aria-expanded:bg-selection-strong"
      >
        <Icon size={15} className="shrink-0 text-content/60" />
        <span className="min-w-0 truncate">{title}</span>
        <ChevronIcon size={13} className="ml-auto shrink-0 text-content/45" />
      </button>
      {open && (
        <div
          ref={sub}
          popover="manual"
          role="menu"
          tabIndex={-1}
          aria-label={label}
          onKeyDown={(e) => {
            // Its own keys: never also the parent's.
            e.stopPropagation();
            if (e.key === "Escape" || e.key === "ArrowLeft") {
              e.preventDefault();
              close(true);
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            stepItem(sub.current, e.key);
          }}
          onPointerMove={(e) => {
            e.stopPropagation();
            const hit = (e.target as Element).closest<HTMLElement>(ITEM);
            if (hit && hit !== document.activeElement) hit.focus({ preventScroll: true });
          }}
          className={`menu fixed m-0 max-w-80 min-w-44 rounded-lg p-1 text-[13px] font-normal text-content outline-none ${FITS_WINDOW}`}
          style={{ inset: "auto" }}
        >
          {children}
        </div>
      )}
    </>
  );
}
