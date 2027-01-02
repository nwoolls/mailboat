import type { MailView } from "../../../platform/tauri/bindings";
import { IS_MAC, RETURN } from "../../../shared/lib/platform";
import {
  accelLabel,
  appCommands,
  conversationCommands,
  NO_CONVERSATION,
} from "../../commands/model/commands";

/**
 * Gmail's "go to" keys: `g` then a letter, within a moment. They keep the
 * accounts being viewed (one account, or all).
 */
const GO_TO: Record<string, MailView> = {
  i: { kind: "system", label: "inbox" },
  // Not Gmail's (it has no Unread view): `g then u`, as Todoist and others.
  u: { kind: "system", label: "unread" },
  s: { kind: "system", label: "starred" },
  t: { kind: "system", label: "sent" },
  d: { kind: "system", label: "draft" },
  a: { kind: "allMail" },
  e: { kind: "archive" },
};

/**
 * The Inbox's categories, next and previous: Ctrl on both systems, as
 * tabs go in a browser (Windows keeps Alt+Tab, so it isn't an accelerator
 * `accelLabel` would turn into Alt there).
 */
export const CATEGORY_KEYS = IS_MAC ? "⌃Tab / ⌃⇧Tab" : "Ctrl+Tab / Ctrl+Shift+Tab";

/** How long after `g` the second key still counts. */
export const GO_TO_MS = 1500;

export function goToView(key: string): MailView | null {
  return GO_TO[key] ?? null;
}

/** Every key, grouped, for the `?` sheet. */
export const SHORTCUTS: { group: string; keys: [string, string][] }[] = [
  {
    group: "Move around",
    keys: [
      // Previewed if a preview shows; otherwise only selected.
      ["j / k", "Next / previous conversation"],
      ["↓ / ↑", "The same"],
      ["PgDn / PgUp", "A page down / up the list"],
      ["Home / End", "First / last conversation"],
      [`${RETURN} or o`, "Preview the selected one"],
      ["Esc", "Clear picks, then hide the reader"],
      ["/", "Search"],
      [accelLabel("Cmd+K"), "Command palette"],
      ["g then i", "Go to Inbox"],
      ["g then u", "Go to Unread"],
      ["g then s", "Go to Starred"],
      ["g then t", "Go to Sent"],
      ["g then d", "Go to Drafts"],
      ["g then a", "Go to All Mail"],
      ["g then e", "Go to Archive"],
      [CATEGORY_KEYS, "Next / previous Inbox category, with categories on"],
    ],
  },
  {
    group: "Reading",
    keys: [
      // The open conversation takes the keyboard (owner, 2026-11-23).
      [`→ or ${RETURN}`, "Move into the open conversation"],
      ["↓ / ↑", "Next / previous email there, reading down a long one first"],
      ["→ / ←", "Open / close that email"],
      [`→ or ${RETURN}`, "On the reply you're writing (the last stop): back into its text"],
      ["PgDn / PgUp", "A page down / up the conversation, there"],
      ["Esc or ←", "Back to the list (← closes an open email first)"],
      ["Space", "Scroll down"],
      [accelLabel("Shift+Space"), "Scroll up"],
      ["n / p", "Next / previous email"],
      [accelLabel("Cmd+O"), "Open the conversation in a new window"],
      [accelLabel("Cmd+F"), "Find in the open conversation"],
      [`${accelLabel("Cmd+G")} / ${accelLabel("Shift+Cmd+G")}`, "Next / previous match"],
    ],
  },
  {
    group: "Conversations",
    keys: [
      ["e", "Archive / Move to Inbox"],
      ["#", "Move to Trash / Restore"],
      [IS_MAC ? "⌫" : "Delete", "Move to Trash (or Archive, in Settings)"],
      ["u", "Mark as read / unread"],
      ["s", "Star / Unstar"],
      ["= or +", "Mark as important"],
      ["-", "Mark as not important"],
      ["!", "Report spam / Not spam"],
      ["v", "Move to a label, Inbox, Spam or Trash"],
      ["l", "Labels"],
      ["m", "Mute / Unmute"],
      [accelLabel("Shift+T"), "Create a task from the email"],
      ["x", "Pick the selected conversation"],
      [IS_MAC ? "⇧↓ / ⇧↑" : "Shift+↓ / Shift+↑", "Pick a range"],
      [`z or ${accelLabel("Cmd+Z")}`, "Undo"],
    ],
  },
  {
    group: "Writing",
    keys: [
      ["c", "New message"],
      ["r", "Reply"],
      ["a", "Reply all"],
      ["f", "Forward"],
      [accelLabel("Cmd+Enter"), "Send"],
      [accelLabel("Shift+Cmd+Enter"), "Send and archive (a reply or forward)"],
      ["Esc", "Minimize the message, or leave a reply's text (the reply is outlined)"],
      [accelLabel("Cmd+K"), "Link (in the message)"],
      [accelLabel("Shift+Cmd+T"), "Templates (in the message)"],
    ],
  },
  {
    group: "Window",
    keys: [
      [accelLabel("Ctrl+Cmd+S"), "Show / hide the sidebar"],
      [accelLabel("Ctrl+Cmd+R"), "Show / hide the reader"],
      ["?", "These shortcuts"],
      [accelLabel("Cmd+,"), "Settings"],
    ],
  },
  {
    // As in Mail, from the menu bar (`features/commands`); they work while
    // typing too, so the ones that change a conversation are off then.
    // Windows has no menu bar, but the same keys (with Ctrl) work there.
    group: IS_MAC ? "Menu bar" : "With Ctrl",
    keys: [
      ...conversationCommands([], NO_CONVERSATION),
      ...appCommands({ sidebarOpen: true, readerOpen: true, hasConversation: true }),
    ]
      .filter((c) => c.accel && c.key !== accelLabel(c.accel))
      .map((c): [string, string] => [accelLabel(c.accel!), c.title]),
  },
];
