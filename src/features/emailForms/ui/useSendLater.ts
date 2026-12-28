import { type QueryClient, type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import type { MessageId } from "../../../platform/tauri/bindings";
import { IS_TAURI } from "../../../platform/tauri/ipc";
import { showToast, TOAST_MS } from "../../../shared/lib/toast";

/**
 * How long a task or an event waits before it's sent: as long as its toast
 * offers Undo, and a little more, so an Undo pressed as the toast goes still
 * counts.
 */
export const SEND_AFTER_MS = TOAST_MS + 500;

/** What's sent later, a task or an event: `Item` as its form has it,
 *  `Refused` one that couldn't be added. */
export type Sendable<Item extends { messageId: MessageId }, Refused> = {
  /** In "the task was already sent". */
  noun: string;
  add: (item: Item, replaces: number | null) => Promise<{ id: number }>;
  send: (id: number) => Promise<unknown>;
  undo: (id: number) => Promise<boolean>;
  unsent: () => Promise<{ waiting: number[]; refused: Refused[] }>;
  /** The lines on one email, or on every email. */
  cards: (email?: MessageId) => QueryKey;
  onRefused?: (e: unknown, qc: QueryClient) => void;
};

/** What an earlier run left is looked at once, however often the window's
 *  parts mount: the kinds that were. */
const sentLeftovers = new Set<string>();

/** One that's waiting to be sent. */
export type Waiting = {
  undo: () => void;
  /** Starts the wait again, for a new toast with its Undo. False when it
   *  has gone already, so there's nothing to offer. */
  hold: () => boolean;
};

/**
 * Adding tasks and events from emails: saved in Rust at once, and sent once
 * Undo is over (the app may only add tasks, and an event emails its guests,
 * so it couldn't take one back). Rust keeps one that wasn't added until its
 * form is sent again or closed, and `ask` opens that form. `kind`: the same
 * object each time. `ready`: the accounts have loaded, so what an earlier
 * run saved and never sent can go now.
 */
export function useSendLater<Item extends { messageId: MessageId }, Refused>(
  kind: Sendable<Item, Refused>,
  ask: (refused: Refused[]) => void,
  ready: boolean,
) {
  const qc = useQueryClient();
  const askNow = useRef(ask);
  useEffect(() => {
    askNow.current = ask;
  });
  const refresh = useCallback(
    (email?: MessageId) => void qc.invalidateQueries({ queryKey: kind.cards(email) }),
    [qc, kind],
  );
  const send = useCallback(
    async (id: number, email?: MessageId) => {
      try {
        await kind.send(id);
      } catch (e) {
        kind.onRefused?.(e, qc);
        askNow.current((await kind.unsent()).refused);
      } finally {
        refresh(email);
      }
    },
    [qc, kind, refresh],
  );

  useEffect(() => {
    if (!IS_TAURI || !ready || sentLeftovers.has(kind.noun)) return;
    sentLeftovers.add(kind.noun);
    void (async () => {
      const { waiting, refused } = await kind.unsent();
      if (refused.length > 0) askNow.current(refused);
      // oxlint-disable-next-line no-await-in-loop -- one at a time, in the order they were added
      for (const id of waiting) await send(id);
    })().catch(() => {
      // Left as they are for the next start.
    });
  }, [ready, kind, send]);

  /** Saves it (in place of the refused one its form was for) and starts its
   *  wait. */
  return useCallback(
    async (item: Item, replaces: number | null): Promise<Waiting> => {
      const { id } = await kind.add(item, replaces);
      refresh(item.messageId);
      let over = false;
      const wait = () =>
        window.setTimeout(() => {
          over = true;
          send(id, item.messageId).catch(() => {
            // Kept in Rust, which asks about it at the next start.
          });
        }, SEND_AFTER_MS);
      let timer = wait();
      return {
        undo: () => {
          window.clearTimeout(timer);
          over = true;
          kind
            .undo(id)
            .then((undone) => {
              if (!undone)
                showToast({
                  tone: "error",
                  message: `Too late to undo: the ${kind.noun} was already sent.`,
                });
            })
            .catch((e: Error) =>
              showToast({ tone: "error", message: `Couldn’t undo: ${e.message}` }),
            )
            .finally(() => refresh(item.messageId));
        },
        hold: () => {
          if (over) return false;
          window.clearTimeout(timer);
          timer = wait();
          return true;
        },
      };
    },
    [kind, refresh, send],
  );
}
