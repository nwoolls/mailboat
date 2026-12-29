import type { PickerEmoji, PickerGroup } from "../../../platform/tauri/bindings";

/** The emojis offered first, before "+" opens them all. */
export const QUICK_EMOJIS = ["👍", "❤️", "🎉", "😂", "😮", "🙏"];

/** Emojis in a row of the full list. */
export const PER_ROW = 8;

/** The emojis you used last, newest first: one row of them. */
export function parseRecent(raw: string | null): string[] {
  try {
    const saved: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter((e): e is string => typeof e === "string").slice(0, PER_ROW);
  } catch {
    return [];
  }
}

export function withRecent(recent: string[], emoji: string): string[] {
  return [emoji, ...recent.filter((e) => e !== emoji)].slice(0, PER_ROW);
}

/**
 * The full list for what's typed: every word must start one in the emoji's
 * name or its other names. With nothing typed, the ones used last come first.
 */
export function pickerGroups(all: PickerGroup[], recent: string[], text: string): PickerGroup[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const found = all.flatMap((g) => g.emojis).filter((e) => matches(e, words));
    return found.length > 0 ? [{ name: "Results", emojis: found }] : [];
  }
  const known = new Map(all.flatMap((g) => g.emojis).map((e) => [e.emoji, e]));
  const used = recent.flatMap((e) => known.get(e) ?? []);
  return used.length > 0 ? [{ name: "Recent", emojis: used }, ...all] : all;
}

function matches(emoji: PickerEmoji, words: string[]): boolean {
  if (words.length === 1 && words[0] === emoji.emoji) return true;
  const own = [emoji.name, ...emoji.words]
    .join(" ")
    .toLowerCase()
    .split(/[\s-]+/);
  return words.every((w) => own.some((o) => o.startsWith(w)));
}

export type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/**
 * Where an arrow key goes in groups of `sizes` emojis, drawn in rows of
 * `PER_ROW` with each group starting its own row; `at` counts through all of
 * them, -1 for none. Up and Down keep the column, or take a shorter row's
 * last one. It stops at the ends.
 */
export function moveInGrid(sizes: number[], at: number, key: ArrowKey): number {
  const total = sizes.reduce((sum, n) => sum + n, 0);
  if (total === 0) return -1;
  if (at < 0) return 0;
  if (key === "ArrowLeft") return Math.max(0, at - 1);
  if (key === "ArrowRight") return Math.min(total - 1, at + 1);
  const rows: { start: number; size: number }[] = [];
  let start = 0;
  for (const size of sizes) {
    for (let i = 0; i < size; i += PER_ROW)
      rows.push({ start: start + i, size: Math.min(PER_ROW, size - i) });
    start += size;
  }
  const row = rows.findIndex((r) => at < r.start + r.size);
  const next = rows[row + (key === "ArrowDown" ? 1 : -1)];
  return next ? next.start + Math.min(at - rows[row]!.start, next.size - 1) : at;
}
