import { useState, type FocusEvent, type KeyboardEvent } from "react";

/**
 * Which choice of a radio group an arrow key moves to: → and ↓ go to the
 * next choice, ← and ↑ to the previous, wrapping around. From no choice
 * (`at` is -1), forward goes to the first and back to the last.
 * `undefined` for any other key, or no choices.
 */
export function radioStep(key: string, at: number, count: number): number | undefined {
  const step =
    key === "ArrowRight" || key === "ArrowDown"
      ? 1
      : key === "ArrowLeft" || key === "ArrowUp"
        ? -1
        : 0;
  if (step === 0 || count === 0) return undefined;
  if (at < 0) return step === 1 ? 0 : count - 1;
  return (at + step + count) % count;
}

/**
 * The one Tab stop of a group of `count` choices: the one with the focus
 * while the group has it (`focused`), else the chosen one (`chosen`, -1
 * for none), else the first.
 */
export function radioTabStop(focused: number | null, chosen: number, count: number): number {
  if (focused !== null && focused < count) return focused;
  return chosen < 0 ? 0 : chosen;
}

/** The radios of a group, in order. */
const radiosOf = (group: HTMLElement) => [...group.querySelectorAll<HTMLElement>('[role="radio"]')];

/**
 * The keys and Tab stops of a group of `role="radio"` buttons. The group is
 * one Tab stop, on the chosen choice, and the arrow keys move the focus
 * between choices; Space or Enter chooses the focused one, as a click does.
 *
 * Moving doesn't choose, unlike WAI-ARIA's radio group pattern: a setting
 * applies as soon as it's chosen, and some choices act at once (a cloud
 * summary of the open conversation, a smaller image cache trimmed), so the
 * choices passed on the way must not apply.
 *
 * Put `onKeyDown`, `onFocus` and `onBlur` on the element with
 * `role="radiogroup"` and `tabIndex(i)` on the i-th radio.
 */
export function useRadioGroup<T>(
  values: readonly T[],
  value: T,
): {
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: (e: FocusEvent<HTMLElement>) => void;
  tabIndex: (i: number) => 0 | -1;
} {
  const [focused, setFocused] = useState<number | null>(null);
  const stop = radioTabStop(focused, values.indexOf(value), values.length);
  return {
    onKeyDown: (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const radios = radiosOf(e.currentTarget);
      const to = radioStep(e.key, radios.indexOf(e.target as HTMLElement), radios.length);
      if (to === undefined) return;
      // The group's own keys, not the page's (Settings, the list).
      e.preventDefault();
      e.stopPropagation();
      radios[to]?.focus();
    },
    // The Tab stop goes with the focus, however it came (an arrow, a
    // click, a script), so only one choice ever takes Tab.
    onFocus: (e) => {
      const at = radiosOf(e.currentTarget).indexOf(e.target as HTMLElement);
      setFocused(at < 0 ? null : at);
    },
    // Leaving the group puts its Tab stop back on the chosen choice.
    onBlur: (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
    },
    tabIndex: (i) => (i === stop ? 0 : -1),
  };
}
