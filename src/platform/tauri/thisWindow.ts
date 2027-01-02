import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { events, ThreadId } from "./bindings";
import { IS_TAURI } from "./ipc";

/** The name of the window this page is in: "main", or a conversation's own. */
export function windowLabel(): string {
  return IS_TAURI ? getCurrentWebviewWindow().label : "main";
}

/**
 * The conversation a window is for, from its name, or null for the main
 * window. As `mail_core::conversation_window` names them.
 */
export function conversationOf(label: string): ThreadId | null {
  const id = /^conversation-([1-9]\d*)$/.exec(label)?.[1];
  return id ? (Number(id) as ThreadId) : null;
}

type Events = typeof events;
type WindowEvent = Events["menuCommandEvent" | "emailMenuEvent" | "mainWindowCommandEvent"];

/**
 * An event Rust sends to one window: the plain `listen` hears every
 * window's, so a menu command meant for one would run in all of them.
 */
export function toThisWindow<E extends WindowEvent>(event: E): ReturnType<E> {
  return event(getCurrentWebviewWindow()) as ReturnType<E>;
}
