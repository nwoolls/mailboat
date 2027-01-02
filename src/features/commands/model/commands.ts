import type {
  MenuEntry,
  MenuSpec as MenuBarSpec,
  ThreadSummary,
} from "../../../platform/tauri/bindings";
import { APP_NAME } from "../../../shared/lib/brand";
import { accelLabel } from "../../../shared/lib/platform";
import { actionLabel, type ThreadAction, toggleFor } from "../../mailbox/model/threadActions";

/**
 * Every action the app offers in more than one place, with one name each:
 * the menu bar, the right-click menu, ⌘K and the toolbar's tooltips all
 * read them from here, so they can't drift apart.
 *
 * `key` is the app's own keyboard shortcut (Gmail's single keys); `accel`
 * is the menu bar's (Mail's ⌘ shortcuts, in Tauri's accelerator form).
 * Windows has no menu bar: the window matches `accel` itself there, with
 * Ctrl for ⌘ (`shared/lib/platform`).
 */
export type Command = {
  id: CommandId;
  title: string;
  enabled: boolean;
  key?: string;
  accel?: string;
  /** Left out of the menus, as it needs setting up first; ⌘K still has it if it's enabled. */
  unlisted?: boolean;
  /** For a conversation action: what it does to them. */
  action?: ThreadAction;
};

export type ToggleKind = "archive" | "trash" | "read" | "star" | "important" | "spam" | "mute";

export type ConversationCommandId =
  | "reply"
  | "replyAll"
  | "forward"
  | "createTask"
  | "createEvent"
  | "replyAi"
  | "sendAgain"
  | "summarize"
  | "translate"
  | ToggleKind
  | "move"
  | "labels"
  | "filterLike"
  | "saveAsTemplate"
  | "block"
  | "find"
  | "openWindow"
  | "original"
  | "print";

/** The ones that start a reply, which is written in its conversation. */
export type ReplyCommandId = "reply" | "replyAll" | "forward" | "replyAi";

export function isReplyCommand(id: string): id is ReplyCommandId {
  return id === "reply" || id === "replyAll" || id === "forward" || id === "replyAi";
}

export type AppCommandId =
  | "new"
  | "search"
  | "searchOptions"
  | "sync"
  | "sidebar"
  | "reader"
  | "palette"
  | "shortcuts"
  | "subscriptions"
  | "whatsNew"
  | "feedback"
  | "emailUs"
  | "import"
  | GoToId;

export type GoToId = `go:${"i" | "u" | "s" | "t" | "d" | "e" | "a"}`;

export type CommandId = ConversationCommandId | AppCommandId;

type Rows = Pick<
  ThreadSummary,
  | "unread"
  | "inInbox"
  | "starred"
  | "inTrash"
  | "inSpam"
  | "onlyDraft"
  | "inSent"
  | "muted"
  | "important"
>[];

const TOGGLES: { kind: ToggleKind; key: string; accel?: string; idle: string }[] = [
  // ⌘⌫ (Mail's Delete) is left out: in a text field it deletes the line.
  { kind: "archive", key: "e", accel: "Ctrl+Cmd+A", idle: "Archive" },
  { kind: "trash", key: "#", idle: "Move to Trash" },
  { kind: "read", key: "u", accel: "Shift+Cmd+U", idle: "Mark as read" },
  { kind: "star", key: "s", accel: "Shift+Cmd+L", idle: "Star" },
  { kind: "spam", key: "!", accel: "Shift+Cmd+J", idle: "Report spam" },
];

/**
 * What can be done to `rows` (the open or picked conversations, or a
 * right-clicked one). Names follow the rows ("Move to Inbox" once all are
 * archived). While typing in a field (`editing`), the actions that change
 * them are off, so a menu shortcut can't archive mid-sentence. The AI ones
 * are on while their provider is ready (Settings → AI).
 */
/** The rows Mute, Mark as important and Move to act on: Gmail puts no label on a draft, so a
 *  conversation that is only a draft is left out (menus, ⌘K, `m` and `v`). */
export function labelableRows<T extends Pick<ThreadSummary, "onlyDraft">>(rows: readonly T[]): T[] {
  return rows.filter((r) => !r.onlyDraft);
}

export function conversationCommands(
  rows: Rows,
  o: {
    editing: boolean;
    canFilter: boolean;
    blockEmail: string | null;
    ai: { summarize: boolean; write: boolean };
    /** A task app is connected (Settings → Integrations). */
    tasks: boolean;
  },
): Command[] {
  const one = rows.length === 1 && !rows[0]!.onlyDraft;
  const some = rows.length > 0 && !o.editing;
  const commands: Command[] = [
    { id: "reply", title: "Reply", key: "r", accel: "Cmd+R", enabled: one },
    { id: "replyAll", title: "Reply all", key: "a", accel: "Shift+Cmd+R", enabled: one },
    { id: "forward", title: "Forward", key: "f", accel: "Shift+Cmd+F", enabled: one },
    { id: "replyAi", title: "Reply with AI", enabled: one && o.ai.write },
    // Apple Mail's Message → Send Again: an email you sent, as a new
    // message (the first one in the conversation). Not for received mail.
    {
      id: "sendAgain",
      title: "Send again…",
      accel: "Shift+Cmd+D",
      enabled: one && rows[0]!.inSent,
    },
    // Before a task app is connected it opens Settings → Integrations, and
    // the menus leave it out (owner, 2026-12-27).
    {
      id: "createTask",
      title: "Create a task…",
      key: accelLabel("Shift+T"),
      enabled: one,
      unlisted: !o.tasks,
    },
    // On the calendar of the account the email is in. No key: a task has
    // one, and events are rarer (owner, 2026-12-27).
    { id: "createEvent", title: "Create an event…", enabled: one },
  ];
  const toggle = (t: (typeof TOGGLES)[number], on: Rows = rows): Command => {
    const action = on.length > 0 ? (toggleFor(t.kind, on) ?? undefined) : undefined;
    return {
      id: t.kind,
      title: action ? actionLabel(action) : t.idle,
      key: t.key,
      accel: t.accel,
      enabled: some && action !== undefined,
      action,
    };
  };
  // Gmail's keys: `=` marks and `-` unmarks, so the menu shows the one that
  // would do something. Mail has no such action, so no menu bar shortcut.
  // Not for a draft, as Mute.
  const important = toggle(
    { kind: "important", key: "=", idle: "Mark as important" },
    labelableRows(rows),
  );
  if (important.action?.kind === "important" && !important.action.important) important.key = "-";
  commands.push(
    ...TOGGLES.flatMap((t) => (t.kind === "star" ? [toggle(t), important] : [toggle(t)])),
  );
  commands.push(
    // Gmail's key. No menu bar shortcut: Mail's own Move to has none.
    { id: "move", title: "Move to…", key: "v", enabled: some && labelableRows(rows).length > 0 },
    { id: "labels", title: "Labels…", key: "l", enabled: some },
    // The app's own Mute, kept in Gmail as a label (`mail_core::mute`).
    // Gmail's key; Mail has no Mute, so no menu bar shortcut. Gmail puts
    // no label on a draft, so a conversation that is only a draft can't
    // be muted.
    toggle({ kind: "mute", key: "m", idle: "Mute" }, labelableRows(rows)),
    {
      id: "filterLike",
      title: rows.length > 1 ? "Filter messages like these…" : "Filter messages like this…",
      enabled: some && o.canFilter,
    },
    // The first email you sent in the conversation, as Send again takes
    // it, as a new template. Not for received mail.
    {
      id: "saveAsTemplate",
      title: "Save as template…",
      enabled: one && rows[0]!.inSent,
    },
    {
      id: "block",
      title: o.blockEmail ? `Block ${o.blockEmail}…` : "Block sender…",
      enabled: some && o.blockEmail !== null,
    },
    // A window of its own (`conversation_windows.rs`). Mail's File → Open
    // Message. Not for a draft, which opens in the composer.
    {
      id: "openWindow",
      title: "Open in new window",
      key: accelLabel("Cmd+O"),
      accel: "Cmd+O",
      enabled: one,
    },
    // Text in the open conversation's emails (`reader/ui/FindBar`). The key
    // finds text everywhere else, so it isn't the mail search (0.5.0).
    {
      id: "find",
      title: "Find in this conversation…",
      key: accelLabel("Cmd+F"),
      accel: "Cmd+F",
      enabled: rows.length === 1,
    },
    // Mail's View → Message → Raw Source key. Only looks, so it works
    // while typing too.
    { id: "original", title: "Show original", accel: "Alt+Cmd+U", enabled: rows.length === 1 },
    // Mail's File → Print. Only looks, like Show original. Drafts aren't
    // printed, so a conversation that is only a draft has nothing to print.
    { id: "print", title: "Print…", accel: "Cmd+P", enabled: one },
    { id: "summarize", title: "Summarize", enabled: one && o.ai.summarize },
    // Text selected in an email; says so if there's none. Only looks.
    {
      id: "translate",
      title: "Translate selection",
      accel: "Ctrl+Cmd+T",
      enabled: rows.length === 1,
    },
  );
  return commands;
}

/**
 * The views to go to, in the sidebar's order, numbered ⌘1 to ⌘7 in the
 * menu bar as Mail numbers its favourite mailboxes. Keyed by Gmail's
 * `g then …` letters (`u` and `e` are the app's: Gmail has no Unread or
 * Archive view).
 */
const GO_TO: { id: GoToId; title: string }[] = [
  { id: "go:i", title: "Go to Inbox" },
  { id: "go:u", title: "Go to Unread" },
  { id: "go:s", title: "Go to Starred" },
  { id: "go:t", title: "Go to Sent" },
  { id: "go:d", title: "Go to Drafts" },
  { id: "go:e", title: "Go to Archive" },
  { id: "go:a", title: "Go to All Mail" },
];

/** The rest: writing, searching, panels, help and going to views. */
export function appCommands(o: {
  sidebarOpen: boolean;
  readerOpen: boolean;
  hasConversation: boolean;
  /** Writing and syncing need an account: off once every one is removed. */
  hasAccounts?: boolean;
  /** A license that works here, so there's a subscription to help with. */
  licensed?: boolean;
}): Command[] {
  const hasAccounts = o.hasAccounts ?? true;
  return [
    { id: "new", title: "New message", key: "c", accel: "Cmd+N", enabled: hasAccounts },
    { id: "search", title: "Search mail", key: "/", enabled: true },
    {
      id: "searchOptions",
      title: "Search with options…",
      key: accelLabel("Cmd+/"),
      accel: "Cmd+/",
      enabled: true,
    },
    { id: "sync", title: "Sync now", accel: "Shift+Cmd+N", enabled: hasAccounts },
    {
      id: "sidebar",
      title: o.sidebarOpen ? "Hide sidebar" : "Show sidebar",
      key: accelLabel("Ctrl+Cmd+S"),
      accel: "Ctrl+Cmd+S",
      enabled: true,
    },
    {
      id: "reader",
      title: o.readerOpen && o.hasConversation ? "Hide reader" : "Show reader",
      key: accelLabel("Ctrl+Cmd+R"),
      accel: "Ctrl+Cmd+R",
      enabled: o.hasConversation,
    },
    {
      id: "palette",
      title: "Command palette",
      key: accelLabel("Cmd+K"),
      accel: "Cmd+K",
      enabled: true,
    },
    { id: "shortcuts", title: "Keyboard shortcuts", key: "?", enabled: true },
    ...GO_TO.map(({ id, title }, i) => ({
      id,
      title,
      key: `g then ${id.slice(3)}`,
      accel: `Cmd+${i + 1}`,
      enabled: true,
    })),
    // Mailing lists to leave: its own view, after the folders.
    { id: "subscriptions", title: "Go to Subscriptions", enabled: true },
    // This version's page, in a sheet (`features/updates`).
    { id: "whatsNew", title: `What’s new in ${APP_NAME}`, enabled: true },
    // Problems and ideas alike, in the browser.
    { id: "feedback", title: "Give feedback on GitHub", enabled: true },
    // For anything, a request too: people who pay shouldn't need a GitHub
    // account (docs/PAID.md → Support). Not there without a subscription.
    {
      id: "emailUs",
      title: "Email us",
      enabled: hasAccounts && (o.licensed ?? false),
      unlisted: !o.licensed,
    },
    // An Apple Mail export into Gmail (`features/import`).
    { id: "import", title: "Import Mail…", enabled: hasAccounts },
  ];
}

/** What a conversation's own window does itself: it only reads, for now. */
const IN_WINDOW = new Set<CommandId>(["find", "original", "print", "translate"]);
/** What it leaves out of what it hands over: the main window's own panels. */
const MAIN_ONLY = new Set<CommandId>(["sidebar", "reader"]);

/**
 * Every command as a conversation's own window has it, for the menu bar
 * while it's in front. Its conversation is read there, a reply to it is
 * written in the main window, and so is everything that isn't about it
 * (New message, Search). The rest is off, rather than acting unseen on
 * what the main window has selected.
 */
export function windowCommands(
  thread: Rows[number] | null,
  o: { write: boolean; hasAccounts: boolean },
): Command[] {
  const own = conversationCommands(thread ? [thread] : [], {
    ...NO_CONVERSATION,
    ai: { summarize: false, write: o.write },
  });
  const app = appCommands({
    sidebarOpen: true,
    readerOpen: true,
    hasConversation: false,
    hasAccounts: o.hasAccounts,
    // Its menu has the item only with a license.
    licensed: true,
  });
  for (const c of own) c.enabled &&= IN_WINDOW.has(c.id) || isReplyCommand(c.id);
  for (const c of app) c.enabled &&= !MAIN_ONLY.has(c.id);
  return [...own, ...app];
}

/** Whether a conversation's own window runs a command itself. */
export function runsInWindow(id: CommandId): boolean {
  return IN_WINDOW.has(id);
}

/** A menu in the menu bar: commands by ID, with separators. */
export type MenuSpec = { title: string; items: (CommandId | "-")[] };

/**
 * The menu bar, as Mail lays it out. File, View and Help join macOS's own
 * (Close Window, Enter Full Screen; Help's search box); Mailbox and Message
 * are the app's.
 */
export const MENU_BAR: MenuSpec[] = [
  { title: "File", items: ["new", "openWindow", "-", "import", "-", "print"] },
  { title: "View", items: ["sidebar", "reader", "-", "palette", "shortcuts"] },
  {
    title: "Mailbox",
    items: [
      "sync",
      "search",
      "searchOptions",
      "-",
      "go:i",
      "go:u",
      "go:s",
      "go:t",
      "go:d",
      "go:e",
      "go:a",
      "subscriptions",
    ],
  },
  {
    title: "Message",
    items: [
      "reply",
      "replyAll",
      "forward",
      "replyAi",
      "sendAgain",
      "-",
      "createTask",
      "createEvent",
      "-",
      "archive",
      "trash",
      "read",
      "star",
      "important",
      "spam",
      "move",
      "labels",
      "mute",
      "-",
      "filterLike",
      "saveAsTemplate",
      "block",
      "-",
      "find",
      "original",
      "summarize",
      "translate",
    ],
  },
  { title: "Help", items: ["whatsNew", "-", "feedback", "emailUs"] },
];

/** What the More menu holds besides `moved`, a line between the groups. */
const MORE_MENU: { always: ConversationCommandId[]; whenEnabled: ConversationCommandId[] }[] = [
  { always: [], whenEnabled: ["sendAgain", "createTask", "createEvent"] },
  { always: ["important", "mute"], whenEnabled: [] },
  {
    always: ["filterLike", "block", "openWindow", "find", "original", "print"],
    whenEnabled: ["saveAsTemplate"],
  },
];

/**
 * The toolbar's More menu, in groups: the toolbar's own buttons that didn't
 * fit (`moved`, in the order they left it), then what has no button on
 * screen. Not the replies, Reply with AI or Summarize, which the open
 * conversation shows (owner, 2026-12-28). Those that don't apply to every
 * selection (`whenEnabled`) are left out then, as in the right-click menu.
 */
export function moreMenu(
  commands: Command[],
  moved: readonly ConversationCommandId[],
): Command[][] {
  return [
    moved.flatMap((id) => commands.filter((c) => c.id === id)),
    ...MORE_MENU.map(({ always, whenEnabled }) =>
      commands.filter(
        ({ id, enabled, unlisted }) =>
          always.some((a) => a === id) ||
          (enabled && !unlisted && whenEnabled.some((w) => w === id)),
      ),
    ),
  ].filter((group) => group.length > 0);
}

/** What a list of every command (shortcuts, IDs) passes for no conversation. */
export const NO_CONVERSATION = {
  editing: false,
  canFilter: false,
  blockEmail: null,
  ai: { summarize: false, write: false },
  tasks: false,
};

const ALL_IDS = new Set<string>(
  [
    ...conversationCommands([], NO_CONVERSATION),
    ...appCommands({ sidebarOpen: true, readerOpen: true, hasConversation: true }),
  ].map((c) => c.id),
);

/** Whether an ID (from the menu bar, say) names one of the commands. */
export function isCommandId(id: string): id is CommandId {
  return ALL_IDS.has(id);
}

/** What the menu bar needs to know of a command. */
export type MenuState = { id: string; title: string; enabled: boolean; accel: string | null };

export function menuStates(commands: Command[]): MenuState[] {
  return commands
    .filter((c) => !c.unlisted)
    .map(({ id, title, enabled, accel }) => ({
      id,
      title,
      enabled,
      accel: accel ?? null,
    }));
}

/** A menu's commands, split at its separators. */
function groups(items: MenuSpec["items"]): CommandId[][] {
  const out: CommandId[][] = [[]];
  for (const item of items) {
    if (item === "-") out.push([]);
    else out.at(-1)!.push(item);
  }
  return out;
}

/** The menus for Rust to build (`menu_bar_set`), commands filled in. */
export function menuBarSpecs(layout: MenuSpec[], states: MenuState[]): MenuBarSpec[] {
  const byId = new Map(states.map((s) => [s.id, s]));
  return layout.map((menu) => ({
    title: menu.title,
    // Each group that has something in it, with a line between them.
    items: groups(menu.items)
      .map((group) =>
        group.flatMap((item): MenuEntry[] => {
          const state = byId.get(item);
          return state ? [{ kind: "item" as const, ...state }] : [];
        }),
      )
      .filter((group) => group.length > 0)
      .flatMap((group, i) =>
        i === 0 ? group : [{ kind: "separator" } as MenuEntry].concat(group),
      ),
  }));
}

/** How a menu shortcut reads on screen (`shared/lib/platform`). */
export { accelLabel };
