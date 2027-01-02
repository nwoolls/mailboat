import { useState } from "react";
import { sharePageSetting, takePageSetting } from "../../../shared/lib/pageSettings";
import {
  type Appearance,
  APPEARANCE_STORAGE_KEY,
  appearanceVars,
  parseAppearance,
} from "../model/appearance";

/** Puts the appearance on the page (CSS variables on the root element). */
export function applyAppearance(a: Appearance) {
  for (const [name, value] of Object.entries(appearanceVars(a)))
    document.documentElement.style.setProperty(name, value);
}

export function savedAppearance(): Appearance {
  return parseAppearance(localStorage.getItem(APPEARANCE_STORAGE_KEY));
}

/** Puts an appearance on every window and remembers it. */
export function saveAppearance(a: Appearance) {
  const raw = JSON.stringify(a);
  applyAppearance(a);
  localStorage.setItem(APPEARANCE_STORAGE_KEY, raw);
  sharePageSetting(APPEARANCE_STORAGE_KEY, raw);
}

takePageSetting(APPEARANCE_STORAGE_KEY, (raw) => {
  localStorage.setItem(APPEARANCE_STORAGE_KEY, raw);
  applyAppearance(parseAppearance(raw));
});

/** The appearance settings; changes show at once and are remembered. */
export function useAppearance(): [Appearance, (next: Appearance) => void] {
  const [appearance, setAppearance] = useState(savedAppearance);
  const change = (next: Appearance) => {
    setAppearance(next);
    saveAppearance(next);
  };
  return [appearance, change];
}
