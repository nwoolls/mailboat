import { useEffect, useId, useRef, useState } from "react";
import type { Address } from "../../../platform/tauri/bindings";
import { useContacts, useHideContact } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { ClearIcon, OutsideIcon } from "../../../shared/ui/icons";
import { matchContacts } from "../model/contacts";
import {
  type AddressLine,
  formatAddress,
  isValidEmail,
  parseAddresses,
  sameEmail,
  uniqueAddresses,
} from "../model/addresses";
import { imeKey } from "../../../shared/lib/platform";

type Anchor = { left: number; top: number; width: number };

/**
 * The matches under an address line. It sits in the browser's top layer
 * (a manual popover, like `Menu`), so no panel can clip it and no
 * transformed ancestor (the card's entrance animation) can move it: a
 * plain `position: fixed` list ended up off to the side, out of sight.
 */
/** A suggestion's element ID, for the box's `aria-activedescendant`. */
export const suggestionId = (listId: string, i: number) => `${listId}-${i}`;

export function SuggestionList({
  id,
  anchor,
  suggestions,
  current,
  onHover,
  onPick,
  onRemove,
}: {
  id: string;
  anchor: Anchor;
  suggestions: Address[];
  current: number;
  onHover: (index: number) => void;
  onPick: (a: Address) => void;
  /** Take this address out of the suggestions (the × on its row). */
  onRemove: (a: Address) => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const el = ref.current;
    el?.showPopover();
    return () => {
      if (el?.matches(":popover-open")) el.hidePopover();
    };
  }, []);
  return (
    <ul
      ref={ref}
      id={id}
      popover="manual"
      role="listbox"
      className="menu fixed m-0 max-h-72 overflow-y-auto rounded-lg p-1 text-[13px] text-content"
      style={{ left: anchor.left, top: anchor.top, width: Math.min(anchor.width, 420) }}
      // Keep focus in the box while clicking a suggestion.
      onMouseDown={(e) => e.preventDefault()}
    >
      {suggestions.map((s, i) => (
        <li
          key={s.email}
          id={suggestionId(id, i)}
          role="option"
          aria-selected={i === current}
          onMouseEnter={() => onHover(i)}
          onClick={() => onPick(s)}
          className={`flex cursor-default items-center gap-1 rounded-md py-1.5 pr-1 pl-2.5 ${
            i === current ? "bg-selection-strong" : ""
          }`}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{s.name ?? s.email}</span>
            {s.name && <span className="truncate text-xs text-content/50">{s.email}</span>}
          </span>
          {/* On the highlighted row only (hovered, or reached with ↑/↓). */}
          {i === current && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Remove ${s.email} from suggestions`}
              title="Remove from suggestions (Shift+Delete)"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-content/50 hover:bg-selection hover:text-content"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(s);
              }}
            >
              <ClearIcon size={14} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Takes a person out of the address suggestions for good (Settings →
 * Composing brings them back), with Undo for a slip. The rest of the list
 * moves up.
 */
export function useRemoveSuggestion() {
  const hideContact = useHideContact();
  return (a: Address) => {
    const email = a.email;
    // Said once it's saved (a failure says so instead: `useHideContact`).
    hideContact.mutate(
      { email, hidden: true },
      {
        onSuccess: () =>
          showToast({
            message: `${email} won't be suggested`,
            action: {
              label: "Undo",
              undo: true,
              run: () => hideContact.mutate({ email, hidden: false }),
            },
          }),
      },
    );
  };
}

/**
 * A To/Cc/Bcc line: chosen people as chips, then a text box. Typing
 * suggests people from cached mail; ↑/↓ and Return or Tab pick one, and
 * the × on the highlighted one or Shift+Delete takes it out of the
 * suggestions. A
 * comma, semicolon, Return or leaving the field turns typed text into
 * chips; Backspace in an empty box takes the last chip back for editing.
 * A chip can be dragged to another line (To, Cc, Bcc), as in Mail.
 */
export function AddressField({
  label,
  line,
  value,
  onChange,
  dropTarget,
  onDragOver,
  onMove,
  autoFocus,
  focusKey,
  trailing,
  isOutside,
}: {
  label: string;
  /** Which line this is, for dragging chips between lines. */
  line: AddressLine;
  value: Address[];
  onChange: (next: Address[]) => void;
  /** A chip is being dragged over this line: highlight it. */
  dropTarget: boolean;
  /** A dragged chip is over this line (or another), or over none. */
  onDragOver: (line: AddressLine | null) => void;
  /** A chip from this line was dropped on another. */
  onMove: (address: Address, to: AddressLine) => void;
  autoFocus?: boolean;
  /** Moves the focus to the text box each time it changes (from 0): Cc
   * and Bcc's shortcuts, which open the line or go back to it. */
  focusKey?: number;
  /** Shown at the end of the line (the Cc/Bcc toggles). */
  trailing?: React.ReactNode;
  /** Marks an address outside the organization (`model/outside.ts`). */
  isOutside?: (email: string) => boolean;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  // Where the suggestion list sits (fixed, so scrolling panels can't clip
  // it). Measured in event handlers, not during render.
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set when Escape cancels typing, so the blur that follows (the app
  // blurs text boxes on Escape) doesn't turn the half-typed text into a chip.
  const cancelled = useRef(false);
  const listId = useId();

  useEffect(() => {
    if (focusKey) inputRef.current?.focus();
  }, [focusKey]);

  const contacts = useContacts().data ?? [];
  // Filtered here, as you type: instant, no trip to Rust per key.
  const suggestions = anchor
    ? matchContacts(
        contacts.filter((c) => !value.some((v) => sameEmail(v.email, c.email))),
        text,
      )
    : [];
  const open = anchor !== null && text.trim() !== "" && suggestions.length > 0;
  const current = Math.min(active, suggestions.length - 1);

  const measure = () => {
    const r = lineRef.current?.getBoundingClientRect();
    if (r) setAnchor({ left: r.left, top: r.bottom + 2, width: r.width });
  };
  const add = (list: Address[]) => {
    onChange(uniqueAddresses([...value, ...list]));
    setText("");
    setActive(0);
  };
  const commitText = () => {
    if (text.trim()) add(parseAddresses(text));
  };
  const remove = useRemoveSuggestion();
  const pick = (a: Address) => {
    // Just the address (suggestions carry ranking fields too).
    add([{ name: a.name, email: a.email }]);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // The input method's keys: Return confirms its text, not the address,
    // and Esc cancels it without clearing the field (#381).
    if (imeKey(e)) return;
    if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((current + step + suggestions.length) % suggestions.length);
      return;
    }
    if (e.key === "Delete" && e.shiftKey && open) {
      e.preventDefault();
      remove(suggestions[current]!);
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && open) {
      e.preventDefault();
      pick(suggestions[current]!);
      return;
    }
    if (e.key === "Enter" && text.trim()) {
      e.preventDefault();
      commitText();
      return;
    }
    if ((e.key === "," || e.key === ";") && text.trim()) {
      e.preventDefault();
      commitText();
      return;
    }
    if (e.key === "Backspace" && text === "" && value.length > 0) {
      e.preventDefault();
      const last = value.at(-1)!;
      onChange(value.slice(0, -1));
      setText(formatAddress(last));
      return;
    }
    if (e.key === "Escape" && open) {
      // Close the list only; the composer keeps focus.
      e.preventDefault();
      e.stopPropagation();
      setAnchor(null);
      return;
    }
    if (e.key === "Escape") {
      // Escape again: drop what was being typed (chips stay), then leave.
      cancelled.current = true;
      setText("");
    }
  };

  return (
    <div
      ref={lineRef}
      data-address-line={line}
      className={`flex min-h-9 cursor-text flex-wrap items-center gap-1 border-b border-stroke py-1 ${
        dropTarget ? "bg-selection-subtle" : ""
      }`}
      onClick={() => inputRef.current?.focus()}
    >
      <span className="w-12 shrink-0 text-content/45">{label}</span>
      {value.map((a) => (
        <Chip
          key={a.email.toLowerCase()}
          address={a}
          outside={isOutside?.(a.email) ?? false}
          onDragOver={onDragOver}
          onDrop={(to) => {
            onDragOver(null);
            if (to && to !== line) onMove(a, to);
          }}
          onRemove={() => onChange(value.filter((v) => v !== a))}
          onEdit={() => {
            onChange(value.filter((v) => v !== a));
            setText(formatAddress(a));
            inputRef.current?.focus();
          }}
        />
      ))}
      <input
        ref={inputRef}
        aria-label={label}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? suggestionId(listId, current) : undefined}
        aria-autocomplete="list"
        autoFocus={autoFocus}
        // Addresses aren't words: macOS autocorrect and capitalisation
        // rewrote what was typed ("sam" became "Sam").
        autoCorrect="off"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        // Says the line takes more people (it looked fixed in replies).
        placeholder={value.length > 0 ? "Add people" : undefined}
        value={text}
        onChange={(e) => {
          cancelled.current = false;
          setText(e.target.value);
          setActive(0);
          measure();
        }}
        onFocus={measure}
        onKeyDown={onKeyDown}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData("text");
          if (/[,;\n]/.test(pasted)) {
            e.preventDefault();
            add(parseAddresses(text + pasted));
          }
        }}
        onBlur={() => {
          if (!cancelled.current) commitText();
          cancelled.current = false;
          setAnchor(null);
        }}
        className="h-7 min-w-[8rem] flex-1 bg-transparent outline-none placeholder:text-content/30 focus-visible:outline-none"
      />
      {trailing}
      {open && (
        <SuggestionList
          id={listId}
          anchor={anchor}
          suggestions={suggestions}
          current={current}
          onHover={setActive}
          onPick={pick}
          onRemove={remove}
        />
      )}
    </div>
  );
}

/** How far the pointer moves before a press on a chip becomes a drag. */
const DRAG_THRESHOLD = 4;

/** The address line under the pointer, looking past the dragged chip. */
function lineAt(x: number, y: number, chip: Element): AddressLine | null {
  const under = document.elementsFromPoint(x, y).find((el) => !chip.contains(el));
  const found = under?.closest<HTMLElement>("[data-address-line]")?.dataset.addressLine;
  return found === "to" || found === "cc" || found === "bcc" ? found : null;
}

function Chip({
  address,
  outside,
  onDragOver,
  onDrop,
  onRemove,
  onEdit,
}: {
  address: Address;
  /** Outside the organization: tinted, with a globe, as Gmail marks it. */
  outside: boolean;
  onDragOver: (line: AddressLine | null) => void;
  onDrop: (line: AddressLine | null) => void;
  onRemove: () => void;
  onEdit: () => void;
}) {
  const valid = isValidEmail(address.email);
  // Where the press started, and once it's a drag, how far it has moved.
  // Pointer events rather than HTML drag and drop, which Tauri's window
  // file-drop handling can swallow.
  const press = useRef<{ x: number; y: number } | null>(null);
  const [shift, setShift] = useState<{ x: number; y: number } | null>(null);
  const end = () => {
    press.current = null;
    setShift(null);
  };
  return (
    <span
      title={
        !valid
          ? `“${address.email}” isn’t a valid email address`
          : outside
            ? `${formatAddress(address)}, outside your organization`
            : formatAddress(address)
      }
      data-outside={outside || undefined}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as Element).closest("[data-chip-remove]")) return;
        press.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        const start = press.current;
        if (!start) return;
        const x = e.clientX - start.x;
        const y = e.clientY - start.y;
        if (!shift) {
          if (Math.hypot(x, y) < DRAG_THRESHOLD) return;
          // Captured only once it's a drag: captured from the press, the
          // double-click that edits a chip would miss its button.
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        setShift({ x, y });
        onDragOver(lineAt(e.clientX, e.clientY, e.currentTarget));
      }}
      onPointerLeave={() => {
        if (!shift) press.current = null;
      }}
      onPointerUp={(e) => {
        if (shift) onDrop(lineAt(e.clientX, e.clientY, e.currentTarget));
        end();
      }}
      onPointerCancel={() => {
        if (shift) onDrop(null);
        end();
      }}
      className={`flex h-6 max-w-[16rem] items-center gap-0.5 rounded-md pr-0.5 select-none ${
        !valid
          ? "bg-danger/15 pl-2 text-danger"
          : outside
            ? "bg-warn/15 pl-1.5 ring-1 ring-warn/55 ring-inset"
            : "bg-selection pl-2"
      } ${shift ? "relative z-50 cursor-grabbing shadow-md" : ""}`}
      style={shift ? { transform: `translate(${shift.x}px, ${shift.y}px)` } : undefined}
    >
      {outside && <OutsideIcon aria-hidden size={13} className="mr-0.5 shrink-0 text-warn-ink" />}
      <button
        type="button"
        className="truncate"
        // Said, not only shown in amber.
        aria-label={
          outside ? `${address.name ?? address.email}, outside your organization` : undefined
        }
        // Double-click edits, as in Mail.
        onDoubleClick={(e) => {
          e.stopPropagation();
          onEdit();
        }}
      >
        {address.name ?? address.email}
      </button>
      <button
        type="button"
        data-chip-remove
        aria-label={`Remove ${address.email}`}
        className="rounded px-1 text-content/45 hover:bg-selection-strong hover:text-content"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        ✕
      </button>
    </span>
  );
}
