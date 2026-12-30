import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { commands } from "../../../platform/tauri/bindings";
import type { MessageId, ThreadId } from "../../../platform/tauri/bindings";
import { IpcError, unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import { showToast } from "../../../shared/lib/toast";
import { composingPrefs } from "./composingPrefs";
import { track } from "./useCompose";

/** Your reactions on their way, Undo's wait included: shown as if sent. */
export type LeavingReaction = { on: MessageId; emoji: string };
let leaving: readonly LeavingReaction[] = [];
const listeners = new Set<() => void>();

function setLeaving(next: readonly LeavingReaction[]) {
  leaving = next;
  for (const tell of listeners) tell();
}

export function useLeavingReactions(): readonly LeavingReaction[] {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => leaving,
  );
}

/** Stops showing the ones the conversation has by now. */
export function forgetLeaving(arrived: readonly LeavingReaction[]) {
  if (arrived.length > 0) setLeaving(leaving.filter((r) => !arrived.includes(r)));
}

/**
 * Sends an emoji reaction. It can't be taken back once it has gone out as an
 * email, so nothing goes to Google while Undo is offered, for as long as
 * Undo send is (Settings → Composing).
 */
export function useSendReaction() {
  const qc = useQueryClient();
  return useCallback(
    (threadId: ThreadId, on: MessageId, emoji: string) => {
      const reaction: LeavingReaction = { on, emoji };
      const drop = () => setLeaving(leaving.filter((r) => r !== reaction));
      setLeaving([...leaving, reaction]);
      const holdMs = composingPrefs.get().undoSendSeconds * 1000;
      let state: "waiting" | "undone" | "started" = "waiting";
      let over = () => {};
      track(new Promise<void>((done) => (over = done)));
      const send = async () => {
        state = "started";
        try {
          const shows = await unwrap(commands.messageReact(on, emoji));
          // Shown from here until the conversation has it, which can take
          // a sync: the reader then shows that one instead.
          await qc.invalidateQueries({ queryKey: keys.thread(threadId) });
          if (shows) drop();
        } catch (e) {
          drop();
          const maybe = e instanceof IpcError && e.kind === "maybe_sent";
          const why = e instanceof Error ? e.message : String(e);
          showToast(
            {
              tone: "error",
              message: maybe
                ? `Your ${emoji} may have been sent`
                : `Couldn’t send ${emoji}: ${why}`,
            },
            shownAs,
          );
        } finally {
          over();
        }
      };
      const timer = window.setTimeout(() => void send(), holdMs);
      const shownAs = showToast({
        timed: true,
        message: `Reacted with ${emoji}`,
        ms: holdMs,
        action: {
          label: "Undo",
          undo: true,
          run: () => {
            if (state !== "waiting") {
              showToast({ message: "Too late to undo: the reaction was sent" });
              return;
            }
            state = "undone";
            window.clearTimeout(timer);
            drop();
            over();
          },
        },
      });
    },
    [qc],
  );
}
