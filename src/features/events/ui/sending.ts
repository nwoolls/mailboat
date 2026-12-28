import {
  commands,
  type NewEmailEvent,
  type RefusedEmailEvent,
} from "../../../platform/tauri/bindings";
import { unwrap } from "../../../platform/tauri/ipc";
import { keys } from "../../../shared/lib/queries";
import type { Sendable } from "../../emailForms/ui/useSendLater";

/** Events, for `useSendLater`. */
export const EVENTS: Sendable<NewEmailEvent, RefusedEmailEvent> = {
  noun: "event",
  add: (event, replaces) => unwrap(commands.emailEventAdd(event, replaces)),
  send: (id) => unwrap(commands.emailEventSend(id)),
  undo: (id) => unwrap(commands.emailEventUndo(id)),
  unsent: () => unwrap(commands.emailEventsUnsent()),
  cards: (email) => (email ? keys.emailEvents(email) : ["emailEvents"]),
};
