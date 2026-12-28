import { useEffect, useState } from "react";
import { type AiProvider, commands, type MessageId } from "../../../platform/tauri/bindings";
import { newRequestId } from "../../ai/ui/stream";
import { fillIn } from "../model/emailForm";

/**
 * A form's fields, filled in from the email by a `provider` (Settings → AI).
 * They stay empty while it reads (`waits`) and then show what it found, or
 * their defaults, so no text is replaced under the reader's eyes; what's
 * typed meanwhile stays (owner, 2026-12-27).
 */
export function useFormFields<D extends object>({
  start,
  provider,
  messageId,
  ask,
}: {
  start: () => D;
  /** Who fills in the fields; null for no one. */
  provider: AiProvider | null;
  messageId: MessageId;
  /** What the provider finds, without the fields the email says nothing of.
   *  The same function each time. */
  ask: (messageId: MessageId, request: number) => Promise<Partial<D>>;
}) {
  // Read when the form opens; it opens again (a new one) for another email.
  const [asked] = useState(provider);
  const [{ draft, changed, fill }, setState] = useState<State<D>>(() => ({
    draft: start(),
    changed: new Set(),
    found: new Set(),
    fill: asked ? "reading" : "none",
  }));
  const reading = fill === "reading";

  useEffect(() => {
    if (!asked || !reading) return;
    let open = true;
    const request = newRequestId();
    ask(messageId, request).then(
      (fields) => {
        if (!open) return;
        setState((s) => {
          const filled = fillIn(s.draft, fields, s.changed);
          return {
            ...s,
            draft: filled,
            found: new Set(Object.keys(fields) as (keyof D)[]),
            fill: filled === s.draft ? "none" : "filled",
          };
        });
      },
      // The defaults stand; the form works without it.
      () => {
        if (open) setState((s) => ({ ...s, fill: "none" }));
      },
    );
    return () => {
      open = false;
      void commands.aiCancel(request);
    };
  }, [asked, reading, messageId, ask]);

  return {
    draft,
    /** Who was asked, for the line that says so. */
    asked,
    fill,
    reading,
    /** The person changed a field. */
    set: <K extends keyof D>(key: K, value: D[K]) =>
      setState((s) => ({
        ...s,
        draft: { ...s.draft, [key]: value },
        changed: new Set(s.changed).add(key),
      })),
    /** Defaults that took a moment to look up. */
    setDefaults: (late: Partial<D>) =>
      setState((s) => ({
        ...s,
        draft: fillIn(s.draft, late, new Set([...s.changed, ...s.found])),
      })),
    /** Goes on with the defaults. */
    skip: () => setState((s) => ({ ...s, fill: "none" })),
    /** Still to come from the provider. */
    waits: (key: keyof D) => reading && !changed.has(key),
    /** The class of a field, which fades its text in once it's there. */
    look: (key: keyof D) => (fill === "filled" && !changed.has(key) ? "ai-arrive" : ""),
  };
}

type State<D> = {
  draft: D;
  /** The fields the person changed. */
  changed: ReadonlySet<keyof D>;
  /** The fields the provider had something for. */
  found: ReadonlySet<keyof D>;
  fill: "reading" | "filled" | "none";
};
