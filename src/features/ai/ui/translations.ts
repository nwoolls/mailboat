import { useSyncExternalStore } from "react";
import { commands, type MessageId } from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { useSavedTranslation } from "../../../shared/lib/queries";
import { languageLabel } from "../model/translate";
import { newRequestId } from "./stream";

/**
 * Translations of emails, or of text selected in them, shown above each
 * email (`TranslationCard`) without changing it, one per email. A finished
 * one is saved in the cache too (`mail_core::ai::translations`), so it
 * shows again after a restart, until its card is closed; it's forgotten
 * with the saved summaries (Settings → AI). The text translated isn't
 * kept: a whole email's can be long, and nothing shows it.
 */
export type Translation =
  | { state: "working" }
  | { state: "done"; text: string; by: string; source: string | null }
  | { state: "failed"; message: string };

/** What this run of the app asked for; `null`: closed, so a saved one isn't shown. */
const entries = new Map<MessageId, Translation | null>();
const running = new Map<MessageId, number>();
const subscribers = new Set<() => void>();
let version = 0;
/** Bumped when the saved ones are cleared, so they're read again (as none). */
let cleared = 0;

function set(message: MessageId, entry: Translation | null) {
  entries.set(message, entry);
  version++;
  for (const s of subscribers) s();
}

/** Translates text selected in an email into the Mac's language. */
export function translateInMessage(message: MessageId, text: string) {
  return translate(message, () => Promise.resolve(text));
}

/**
 * Translates a whole email into the Mac's language (its ⋯ menu): its text
 * as a reply would quote it, read from the cache (or fetched, if its body
 * isn't kept), then translated as a selection is.
 */
export function translateMessage(message: MessageId) {
  return translate(message, async () => {
    const text = await unwrap(commands.messageText(message));
    // Said here: the translation's own message asks for a selection.
    if (!text.trim()) throw new Error("This email has no text to translate.");
    return text;
  });
}

async function translate(message: MessageId, read: () => Promise<string>) {
  const previous = running.get(message);
  if (previous !== undefined) void commands.aiCancel(previous);
  const id = newRequestId();
  running.set(message, id);
  set(message, { state: "working" });
  const target = navigator.language;
  try {
    const text = await read();
    if (running.get(message) !== id) return;
    const answer = await unwrap(commands.aiTranslate(text, target, languageLabel(target), id));
    if (running.get(message) !== id) return;
    const saved = { text: answer.text, by: answer.by, source: answer.source };
    set(message, { state: "done", ...saved });
    // Extra: if it can't be saved, it's still shown until the app quits.
    void commands.aiTranslationSave(message, saved).catch(() => {});
  } catch (e) {
    if (running.get(message) !== id) return;
    set(message, { state: "failed", message: (e as Error).message });
  } finally {
    if (running.get(message) === id) running.delete(message);
  }
}

export function closeTranslation(message: MessageId) {
  const id = running.get(message);
  if (id !== undefined) void commands.aiCancel(id);
  running.delete(message);
  set(message, null);
  void commands.aiTranslationForget(message).catch(() => {});
}

/**
 * Stops the translations still being written, so none is saved after this:
 * Settings → AI → Clear calls it before it deletes the saved ones.
 */
export function stopTranslations() {
  for (const id of running.values()) void commands.aiCancel(id);
  running.clear();
}

/**
 * Forgets the translations shown, once Clear has deleted the saved ones (or
 * failed to), so they're read again from the cache.
 */
export function clearTranslations() {
  stopTranslations();
  entries.clear();
  cleared++;
  version++;
  for (const s of subscribers) s();
}

/** The email's translation: the one asked for in this run, else the saved one. */
export function useTranslation(message: MessageId): Translation | undefined {
  useSyncExternalStore(
    (notify) => {
      subscribers.add(notify);
      return () => subscribers.delete(notify);
    },
    () => version,
  );
  const asked = entries.has(message);
  const saved = useSavedTranslation(message, cleared, !asked).data;
  if (asked) return entries.get(message) ?? undefined;
  return saved ? { state: "done", ...saved } : undefined;
}
